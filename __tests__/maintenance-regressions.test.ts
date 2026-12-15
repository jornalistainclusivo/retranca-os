import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KanbanBoard } from '@/components/KanbanBoard';
import { CalendarView } from '@/components/CalendarView';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { MotivationalModal } from '@/components/MotivationalModal';
import { GovernanceEditor } from '@/components/governance/GovernanceEditor';
import { Article, CategoryEntity, WorkflowStage } from '@/types/editorial';

const stages: WorkflowStage[] = [
  { id: 'idea', displayName: 'Ideia', orderIndex: 0, semanticClassification: 'IDEA', lifecycleRole: null, isActive: true },
  { id: 'pub', displayName: 'Publicado', orderIndex: 1, semanticClassification: 'PUBLISHED', lifecycleRole: 'PUBLICATION', isActive: true },
];

const categories: CategoryEntity[] = [
  { id: 'cat', name: 'Acessibilidade', origin: 'standard', isActive: true },
];

const sampleArticle: Article = {
  id: 'art-reg-1',
  title: 'Pauta com [colchetes] e (parênteses) + regex*',
  status: 'ideia',
  categoryTag: 'Acessibilidade',
  tags: [],
  publishDate: '2026-12-14',
  summary: '',
  objective: '',
  keyword: '',
  persona: '',
  cta: '',
  internalLinks: '',
  externalLinks: '',
  estimatedTime: '',
  spentTime: '',
  notes: '',
  checklists: [],
  history: [],
  createdAt: '2026-12-14T00:00:00Z',
  updatedAt: '2026-12-14T00:00:00Z',
  workflowStageId: 'idea',
  categoryId: 'cat',
};

describe('Maintenance regression tests', () => {
  it('escapes regex metacharacters in KanbanBoard searchTerm without crashing', () => {
    for (const term of ['[colchetes', '(parênteses', 'regex*', '\\invalid', 'a+b?']) {
      const html = renderToStaticMarkup(
        React.createElement(KanbanBoard, {
          articles: [sampleArticle],
          workflowStages: stages,
          categories,
          searchTerm: term,
          onSelectArticle: vi.fn(),
          onUpdateArticleStage: vi.fn(),
          onToggleChecklist: vi.fn(),
        }),
      );
      expect(html).toContain('Pauta com');
    }
  });

  it('opens CalendarView on the current month with a dynamic Hoje button', () => {
    const html = renderToStaticMarkup(
      React.createElement(CalendarView, {
        articles: [],
        workflowStages: stages,
        onSelectArticle: vi.fn(),
      }),
    );
    expect(html).toContain('>Hoje</button>');
    expect(html).not.toContain('Agosto 2026');
  });

  it('renders ConfirmDialog with native dialog semantics and initial focus on cancel', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        isOpen: true,
        title: 'Excluir pauta',
        message: 'Esta ação não pode ser desfeita.',
        confirmLabel: 'Excluir',
        destructive: true,
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
      }),
    );
    expect(html).toContain('<dialog');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-describedby=');
    expect(html).toContain('data-dialog-initial-focus');
    expect(html).toContain('Excluir pauta');
  });

  it('renders MotivationalModal with native dialog semantics and reduced-motion classes', () => {
    const html = renderToStaticMarkup(
      React.createElement(MotivationalModal, {
        isOpen: true,
        onClose: vi.fn(),
        publishedCount: 3,
      }),
    );
    expect(html).toContain('<dialog');
    expect(html).toContain('aria-label="Fechar celebração"');
    expect(html).toContain('motion-reduce:animate-none');
    expect(html).toContain('3 artigos concluídos');
  });

  it('hardens GovernanceEditor preview markdown against external image beacons', () => {
    const html = renderToStaticMarkup(
      React.createElement(GovernanceEditor, {
        doc: {
          id: 'g1',
          type: 'PAUTA',
          title: 'Nota Editorial',
          description: 'Descrição',
          content: '![tracker](https://evil.invalid/pixel.png)',
          lastUpdated: '2026-12-14T00:00:00Z',
        },
        onSave: vi.fn(),
        onCancel: vi.fn(),
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('aria-label="Voltar sem salvar"');
  });
});
