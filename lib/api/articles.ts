import { getDb } from '@/db/client';
import { articles, checklistItems, historyEntries, DbArticle, DbChecklistItem, DbHistoryEntry } from '@/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { invoke } from '@tauri-apps/api/core';
import { WorkflowStage, CategoryEntity, WorkflowLifecycleRole, SemanticClassification, CategoryOrigin, ChecklistTemplate } from '@/types/editorial';
import { resolveArticleRelationIds, scopedArticleRelationId } from '@/lib/utils/articleRelationIds';
import { isTauriRuntime } from '@/lib/adapters/tauriContext';
import {
  getStoredWorkflowStages,
  saveWorkflowStages,
  getStoredCategories,
  saveCategories,
  getStoredChecklistTemplates,
  saveChecklistTemplates,
  getStoredArticles,
  saveArticles,
  browserAssignArticleStage,
  browserAssignArticleCategory,
} from '@/lib/storage';

export interface RawChecklistTemplateItem {
  label: string;
}

export interface RawChecklistTemplate {
  id: string;
  name: string;
  items: RawChecklistTemplateItem[];
  created_at: string;
}

export interface GetChecklistTemplatesResponse {
  templates: RawChecklistTemplate[];
}

export interface RawWorkflowStage {
  id: string;
  display_name: string;
  order_index: number;
  semantic_classification: SemanticClassification | null;
  lifecycle_role: string | null;
  is_active: boolean;
  created_at: string;
}

export interface RawCategory {
  id: string;
  name: string;
  origin: string;
  is_active: boolean;
  created_at: string;
}

export interface GetWorkflowStagesResponse {
  stages: RawWorkflowStage[];
}

export interface GetCategoriesResponse {
  categories: RawCategory[];
}

export interface RawArticleData {
  article: DbArticle;
  checklists: DbChecklistItem[];
  history: DbHistoryEntry[];
}

export const fetchAllRawArticles = async (): Promise<RawArticleData[]> => {
  const db = await getDb();

  const allArticles: DbArticle[] = await db.select().from(articles);
  const allChecklists: DbChecklistItem[] = await db.select().from(checklistItems);
  const allHistory: DbHistoryEntry[] = await db.select().from(historyEntries);

  const checklistsByArticle = new Map<string, DbChecklistItem[]>();
  for (const item of allChecklists) {
    const list = checklistsByArticle.get(item.articleId);
    if (list) list.push(item);
    else checklistsByArticle.set(item.articleId, [item]);
  }

  const historyByArticle = new Map<string, DbHistoryEntry[]>();
  for (const entry of allHistory) {
    const list = historyByArticle.get(entry.articleId);
    if (list) list.push(entry);
    else historyByArticle.set(entry.articleId, [entry]);
  }

  return allArticles.map((art) => ({
    article: art,
    checklists: checklistsByArticle.get(art.id) ?? [],
    history: historyByArticle.get(art.id) ?? [],
  }));
};

export const saveRawArticle = async (raw: RawArticleData): Promise<void> => {
  if (isTauriRuntime()) {
    await invoke('save_article_atomic', {
      request: {
        article: raw.article,
        checklists: raw.checklists,
        history: raw.history,
      },
    });
    return;
  }

  const db = await getDb();
  const existing = await db.select().from(articles).where(eq(articles.id, raw.article.id));

  // Resolve legacy global-ID collisions before any metadata write or checklist deletion.
  const lookupIds = (items: { id: string }[]) => items.flatMap(item => [
    item.id, scopedArticleRelationId(raw.article.id, item.id),
  ]);
  const checklistOwners: DbChecklistItem[] = raw.checklists.length
    ? await db.select().from(checklistItems).where(inArray(checklistItems.id, lookupIds(raw.checklists)))
    : [];
  const historyOwners: DbHistoryEntry[] = raw.history.length
    ? await db.select().from(historyEntries).where(inArray(historyEntries.id, lookupIds(raw.history)))
    : [];
  const savedChecklists = resolveArticleRelationIds(raw.article.id, raw.checklists, checklistOwners);
  const savedHistory = resolveArticleRelationIds(raw.article.id, raw.history, historyOwners);

  if (existing.length > 0) {
    // PROTECT AUTHORITATIVE DOMAIN FIELDS FROM STALE FRONTEND OVERWRITE
    const current = existing[0];
    const updateData = { ...raw.article };
    updateData.workflowStageId = current.workflowStageId;
    updateData.categoryId = current.categoryId;
    updateData.completedAt = current.completedAt;

    await db.update(articles).set(updateData).where(eq(articles.id, raw.article.id));
    await db.delete(checklistItems).where(eq(checklistItems.articleId, raw.article.id));

    // History is NOT deleted to prevent wiping out native transition history.
    // We only insert genuinely new history entries.
    if (savedHistory.length > 0) {
      const existingHistory = await db.select().from(historyEntries).where(eq(historyEntries.articleId, raw.article.id));
      const existingHistoryIds = new Set(existingHistory.map((h: DbHistoryEntry) => h.id));
      const newHistory = savedHistory.filter((h: DbHistoryEntry) => !existingHistoryIds.has(h.id));
      if (newHistory.length > 0) {
        await db.insert(historyEntries).values(newHistory);
      }
    }
  } else {
    await db.insert(articles).values(raw.article);
    if (savedHistory.length > 0) {
      await db.insert(historyEntries).values(savedHistory);
    }
  }

  if (savedChecklists.length > 0) {
    await db.insert(checklistItems).values(savedChecklists);
  }
};

export const deleteRawArticle = async (id: string): Promise<void> => {
  if (isTauriRuntime()) {
    await invoke('delete_article_atomic', {
      request: { id },
    });
    return;
  }

  const db = await getDb();
  await db.delete(articles).where(eq(articles.id, id));
  await db.delete(checklistItems).where(eq(checklistItems.articleId, id));
  await db.delete(historyEntries).where(eq(historyEntries.articleId, id));
};

const isTauri = isTauriRuntime;

export const fetchWorkflowStages = async (): Promise<WorkflowStage[]> => {
  if (!isTauri()) return getStoredWorkflowStages();
  try {
    const response = await invoke<GetWorkflowStagesResponse>('get_workflow_stages');
    return response.stages.map(s => ({
      id: s.id,
      displayName: s.display_name,
      orderIndex: s.order_index,
      semanticClassification: s.semantic_classification as SemanticClassification,
      lifecycleRole: s.lifecycle_role as WorkflowLifecycleRole,
      isActive: s.is_active,
      createdAt: s.created_at,
    }));
  } catch (error) {
    console.error('Error fetching workflow stages via IPC:', error);
    throw error;
  }
};

export const fetchCategories = async (): Promise<CategoryEntity[]> => {
  if (!isTauri()) return getStoredCategories();
  try {
    const response = await invoke<GetCategoriesResponse>('get_categories');
    return response.categories.map(c => ({
      id: c.id,
      name: c.name,
      origin: c.origin as CategoryOrigin,
      isActive: c.is_active,
      createdAt: c.created_at,
    }));
  } catch (error) {
    console.error('Error fetching categories via IPC:', error);
    throw error;
  }
};

export const assignArticleStage = async (articleId: string, workflowStageId: string): Promise<void> => {
  if (!isTauri()) {
    browserAssignArticleStage(articleId, workflowStageId);
    return;
  }
  await invoke('assign_article_stage', {
    request: {
      article_id: articleId,
      workflow_stage_id: workflowStageId,
    }
  });
};

export async function assignArticleCategory(articleId: string, categoryId: string): Promise<void> {
  if (!isTauri()) {
    browserAssignArticleCategory(articleId, categoryId);
    return;
  }
  await invoke('assign_article_category', {
    request: {
      article_id: articleId,
      category_id: categoryId
    }
  });
}

export const fetchChecklistTemplates = async (): Promise<ChecklistTemplate[]> => {
  if (!isTauri()) return getStoredChecklistTemplates();
  try {
    const response = await invoke<GetChecklistTemplatesResponse>('get_checklist_templates');
    return response.templates.map(t => ({
      id: t.id,
      name: t.name,
      items: t.items.map(i => ({ label: i.label })),
      createdAt: t.created_at,
    }));
  } catch (error) {
    console.error('Error fetching checklist templates via IPC:', error);
    throw error;
  }
};

function validateWorkflowSemantics(value: string | null | undefined): void {
  if (value == null || value === '') return;
  if (!['IDEA', 'RESEARCH', 'DRAFTING', 'REVIEW', 'PUBLISHED'].includes(value)) {
    throw new Error('ERR_INVALID_SEMANTIC_CLASSIFICATION');
  }
}

export const createWorkflowStage = async (displayName: string, orderIndex: number, semanticClassification?: string | null): Promise<void> => {
  if (!isTauri()) {
    validateWorkflowSemantics(semanticClassification);
    const stages = getStoredWorkflowStages();
    const trimmedName = displayName.trim();
    if (!trimmedName) throw new Error('Invalid stage name');
    if (stages.some(s => s.isActive && s.displayName.toLowerCase() === trimmedName.toLowerCase())) {
      throw new Error('Duplicate active stage name');
    }
    const activeCount = stages.filter(s => s.isActive).length;
    if (!Number.isInteger(orderIndex) || orderIndex < 0 || orderIndex > activeCount) {
      throw new Error('ERR_INVALID_WORKFLOW');
    }

    stages.forEach(s => {
      if (s.isActive && s.orderIndex >= orderIndex) {
        s.orderIndex += 1;
      }
    });

    stages.push({
      id: crypto.randomUUID(),
      displayName: trimmedName,
      orderIndex: orderIndex,
      semanticClassification: semanticClassification as SemanticClassification || null,
      lifecycleRole: null,
      isActive: true,
      createdAt: new Date().toISOString()
    });

    stages.sort((a, b) => a.orderIndex - b.orderIndex);
    let activeIdx = 0;
    stages.forEach(s => {
      if (s.isActive) {
        s.orderIndex = activeIdx++;
      }
    });

    saveWorkflowStages(stages);
    return;
  }
  await invoke('create_workflow_stage', {
    request: {
      display_name: displayName,
      order_index: orderIndex,
      semantic_classification: semanticClassification || null
    }
  });
};

export const updateWorkflowStage = async (id: string, displayName?: string, semanticClassification?: SemanticClassification | null): Promise<void> => {
  if (!isTauri()) {
    validateWorkflowSemantics(semanticClassification);
    const stages = getStoredWorkflowStages();
    const idx = stages.findIndex(s => s.id === id);
    if (idx === -1) throw new Error('ERR_INVALID_WORKFLOW');
    if (idx !== -1) {
      if (displayName !== undefined) {
        const trimmedName = displayName.trim();
        if (!trimmedName) throw new Error('Invalid stage name');
        if (stages.some(s => s.isActive && s.id !== id && s.displayName.toLowerCase() === trimmedName.toLowerCase())) {
          throw new Error('Duplicate active stage name');
        }
        stages[idx].displayName = trimmedName;
      }
      if (semanticClassification !== undefined) stages[idx].semanticClassification = semanticClassification as SemanticClassification || null;
      saveWorkflowStages(stages);
    }
    return;
  }
  await invoke('update_workflow_stage', {
    request: {
      id,
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      ...(semanticClassification !== undefined ? { semantic_classification: semanticClassification } : {})
    }
  });
};

export const reorderWorkflowStages = async (stageOrders: {id: string, orderIndex: number}[]): Promise<void> => {
  if (!isTauri()) {
    const stages = getStoredWorkflowStages();

    const activeStages = stages.filter(s => s.isActive);
    if (stageOrders.length !== activeStages.length) throw new Error('Invalid workflow');

    const providedIds = new Set(stageOrders.map(o => o.id));
    const providedOrders = new Set(stageOrders.map(o => o.orderIndex));

    if (providedIds.size !== activeStages.length || providedOrders.size !== activeStages.length) throw new Error('Invalid workflow');

    const isValid = stageOrders.every(o =>
      activeStages.some(s => s.id === o.id) &&
      o.orderIndex >= 0 && o.orderIndex < activeStages.length
    );
    if (!isValid) throw new Error('Invalid workflow');

    stageOrders.forEach(o => {
      const stage = stages.find(s => s.id === o.id);
      if (stage) stage.orderIndex = o.orderIndex;
    });
    // Ensure contiguous ordering
    stages.sort((a, b) => a.orderIndex - b.orderIndex);
    let activeIdx = 0;
    stages.forEach(s => {
      if (s.isActive) {
        s.orderIndex = activeIdx++;
      }
    });
    saveWorkflowStages(stages);
    return;
  }
  await invoke('reorder_workflow_stages', {
    request: { stage_orders: stageOrders.map(s => ({ id: s.id, order_index: s.orderIndex })) }
  });
};

export const removeWorkflowStage = async (id: string, targetStageId: string): Promise<void> => {
  if (!isTauri()) {
    const stages = getStoredWorkflowStages();
    const idx = stages.findIndex(s => s.id === id);
    if (idx === -1 || !stages[idx].isActive) return;

    if (stages.filter(s => s.isActive).length <= 1) {
      throw new Error('ERR_LAST_STAGE_REMOVAL');
    }

    if (id === targetStageId) throw new Error('ERR_INVALID_WORKFLOW');
    const targetIdx = stages.findIndex(s => s.id === targetStageId);
    if (targetIdx === -1 || !stages[targetIdx].isActive) throw new Error('ERR_INVALID_WORKFLOW');

    if (stages[idx].lifecycleRole === 'PUBLICATION') {
      stages[targetIdx].lifecycleRole = 'PUBLICATION';
      stages[idx].lifecycleRole = null;
    }

    stages[idx].isActive = false;
    stages[idx].displayName = `__deleted__${stages[idx].id}`;

    const activePubs = stages.filter(s => s.isActive && s.lifecycleRole === 'PUBLICATION').length;
    if (activePubs !== 1) throw new Error('ERR_INVALID_WORKFLOW');

    // Re-compact order
    let activeIdx = 0;
    stages.sort((a, b) => a.orderIndex - b.orderIndex).forEach(s => {
        if (s.isActive) s.orderIndex = activeIdx++;
      });

      saveWorkflowStages(stages);

      const articles = getStoredArticles();
      let changed = false;
      articles.forEach(a => {
        if (a.workflowStageId === id) {
          a.workflowStageId = targetStageId;
          changed = true;
        }
      });
      if (changed) saveArticles(articles);
    return;
  }
  await invoke('remove_workflow_stage', {
    request: {
      id,
      reassign_to_stage_id: targetStageId
    }
  });
};

export const createCategory = async (name: string): Promise<void> => {
  if (!isTauri()) {
    const cats = getStoredCategories();
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error('Invalid category name');
    if (cats.some(c => c.isActive && c.name.toLowerCase() === trimmedName.toLowerCase())) {
      throw new Error('Duplicate category name');
    }
    cats.push({
      id: crypto.randomUUID(),
      name: trimmedName,
      origin: 'custom',
      isActive: true,
      createdAt: new Date().toISOString()
    });
    saveCategories(cats);
    return;
  }
  await invoke('create_category', {
    request: { name }
  });
};

export const renameCategory = async (id: string, name: string): Promise<void> => {
  if (!isTauri()) {
    const cats = getStoredCategories();
    const idx = cats.findIndex(c => c.id === id && c.isActive);
    if (idx === -1) throw new Error('ERR_INVALID_CATEGORY');
    if (idx !== -1) {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Invalid category name');
      if (cats.some(c => c.isActive && c.id !== id && c.name.toLowerCase() === trimmedName.toLowerCase())) {
        throw new Error('Duplicate category name');
      }
      cats[idx].name = trimmedName;
      saveCategories(cats);
    }
    return;
  }
  await invoke('rename_category', {
    request: { id, name }
  });
};

export const removeCategory = async (id: string, targetCategoryId?: string): Promise<void> => {
  if (!isTauri()) {
    const cats = getStoredCategories();
    const idx = cats.findIndex(c => c.id === id);
    if (idx === -1 || !cats[idx].isActive) return;

    if (cats.filter(c => c.isActive).length <= 1) {
      throw new Error('ERR_INVALID_CATEGORY');
    }

    const articles = getStoredArticles();
    const inUse = articles.some(a => a.categoryId === id);

    if (targetCategoryId) {
      if (id === targetCategoryId) throw new Error('ERR_INVALID_CATEGORY');
      const targetIdx = cats.findIndex(c => c.id === targetCategoryId);
      if (targetIdx === -1 || !cats[targetIdx].isActive) throw new Error('ERR_INVALID_CATEGORY');
    } else if (inUse) {
      throw new Error('ERR_INVALID_CATEGORY');
    }

    cats[idx].isActive = false;
      cats[idx].name = `__deleted__${cats[idx].id}`;
      saveCategories(cats);

      if (targetCategoryId) {
        let changed = false;
        articles.forEach(a => {
          if (a.categoryId === id) {
            a.categoryId = targetCategoryId;
            changed = true;
          }
        });
        if (changed) saveArticles(articles);
      }
    return;
  }
  await invoke('remove_category', {
    request: {
      id,
      reassign_to_category_id: targetCategoryId || null
    }
  });
};

export const createChecklistTemplate = async (name: string, items: {label: string}[]): Promise<void> => {
  if (!isTauri()) {
    const tmpls = getStoredChecklistTemplates();
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error('Invalid template name');
    if (items.some(i => !i.label.trim())) throw new Error('Invalid template item');
    if (tmpls.some(t => t.name.toLowerCase() === trimmedName.toLowerCase())) {
      throw new Error('Duplicate template name');
    }
    tmpls.push({
      id: crypto.randomUUID(),
      name: trimmedName,
      items: items.map(i => ({ label: i.label })),
      createdAt: new Date().toISOString()
    });
    saveChecklistTemplates(tmpls);
    return;
  }
  await invoke('create_checklist_template', {
    request: { name, items }
  });
};

export const updateChecklistTemplate = async (id: string, name: string, items: {label: string}[]): Promise<void> => {
  if (!isTauri()) {
    const tmpls = getStoredChecklistTemplates();
    const idx = tmpls.findIndex(t => t.id === id);
    if (idx !== -1) {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Invalid template name');
      if (items.some(i => !i.label.trim())) throw new Error('Invalid template item');
      if (tmpls.some(t => t.id !== id && t.name.toLowerCase() === trimmedName.toLowerCase())) {
        throw new Error('Duplicate template name');
      }
      tmpls[idx].name = trimmedName;
      tmpls[idx].items = items.map(i => ({ label: i.label }));
      saveChecklistTemplates(tmpls);
    }
    return;
  }
  await invoke('update_checklist_template', {
    request: { id, name, items }
  });
};

export const deleteChecklistTemplate = async (id: string): Promise<void> => {
  if (!isTauri()) {
    let tmpls = getStoredChecklistTemplates();
    tmpls = tmpls.filter(t => t.id !== id);
    saveChecklistTemplates(tmpls);
    return;
  }
  await invoke('delete_checklist_template', {
    request: { id }
  });
};

export const applyChecklistTemplate = async (articleId: string, templateId: string): Promise<void> => {
  if (!isTauri()) {
    const tmpls = getStoredChecklistTemplates();
    const template = tmpls.find(t => t.id === templateId);
    if (!template) return;

    const articles = getStoredArticles();
    const article = articles.find(a => a.id === articleId);
    if (!article) return;

    template.items.forEach((item) => {
      article.checklists.push({
        id: crypto.randomUUID(),
        label: item.label,
        completed: false,
        category: 'editorial'
      });
    });
    saveArticles(articles);
    return;
  }
  await invoke('apply_checklist_template', {
    request: {
      article_id: articleId,
      template_id: templateId
    }
  });
};
