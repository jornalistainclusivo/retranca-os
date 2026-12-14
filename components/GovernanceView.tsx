'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { GovernanceDoc } from '@/types/editorial';
import { getGovernanceDocs, createGovernanceDoc, updateGovernanceDoc, deleteGovernanceDoc } from '@/lib/api/governance';
import { toGovernanceDocProps, fromGovernanceDocProps } from '@/lib/adapters/governanceAdapter';
import { isTauriRuntime } from '@/lib/adapters/tauriContext';
import { GovernanceList } from './governance/GovernanceList';
import { GovernanceEditor } from './governance/GovernanceEditor';
import { ConfirmDialog } from './ConfirmDialog';

const GOVERNANCE_STORAGE_KEY = 'retranca_governance_docs_v1';

const getStoredGovernanceDocs = (): GovernanceDoc[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(GOVERNANCE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as GovernanceDoc[]) : [];
  } catch {
    return [];
  }
};

const saveStoredGovernanceDocs = (docs: GovernanceDoc[]): void => {
  if (typeof window === 'undefined') return;
  localStorage.setItem(GOVERNANCE_STORAGE_KEY, JSON.stringify(docs));
};

export const GovernanceView: React.FC = () => {
  const [docs, setDocs] = useState<GovernanceDoc[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'edit'>('list');
  const [currentDoc, setCurrentDoc] = useState<GovernanceDoc | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const loadDocs = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      if (isTauriRuntime()) {
        const rawDocs = await getGovernanceDocs();
        const adaptedDocs = rawDocs.map(toGovernanceDocProps);
        setDocs(adaptedDocs);
      } else {
        setDocs(getStoredGovernanceDocs());
      }
    } catch (e) {
      console.error('Error loading governance docs', e);
      setErrorMessage('Não foi possível carregar as anotações locais. Tente novamente.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDocs();
  }, [loadDocs]);

  const handleEdit = (doc: GovernanceDoc) => {
    setErrorMessage(null);
    setCurrentDoc(doc);
    setViewMode('edit');
  };

  const handleCreateNew = () => {
    setErrorMessage(null);
    setCurrentDoc({
      id: '',
      type: 'PAUTA',
      title: '',
      description: '',
      content: '',
      lastUpdated: new Date().toISOString()
    });
    setViewMode('edit');
  };

  const handleDelete = (id: string) => {
    setPendingDeleteId(id);
  };

  const confirmDelete = async () => {
    if (!pendingDeleteId) return;
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    setErrorMessage(null);
    try {
      if (isTauriRuntime()) {
        await deleteGovernanceDoc(id);
        await loadDocs();
      } else {
        const updated = getStoredGovernanceDocs().filter(d => d.id !== id);
        saveStoredGovernanceDocs(updated);
        setDocs(updated);
      }
    } catch (e) {
      console.error('Error deleting doc', e);
      setErrorMessage('Não foi possível excluir o documento. Tente novamente.');
    }
  };

  const handleSave = async (doc: GovernanceDoc) => {
    setErrorMessage(null);
    try {
      if (isTauriRuntime()) {
        const rawDoc = fromGovernanceDocProps(doc);
        if (!doc.id) {
          rawDoc.id = `gov_${crypto.randomUUID()}`;
          await createGovernanceDoc(rawDoc);
        } else {
          await updateGovernanceDoc(doc.id, rawDoc);
        }
        await loadDocs();
      } else {
        const existing = getStoredGovernanceDocs();
        const savedDoc: GovernanceDoc = doc.id
          ? { ...doc, lastUpdated: new Date().toISOString() }
          : { ...doc, id: `gov_${crypto.randomUUID()}`, lastUpdated: new Date().toISOString() };
        const updated = doc.id
          ? existing.map(d => (d.id === doc.id ? savedDoc : d))
          : [savedDoc, ...existing];
        saveStoredGovernanceDocs(updated);
        setDocs(updated);
      }
      setViewMode('list');
      setCurrentDoc(null);
    } catch (e) {
      console.error('Error saving doc', e);
      setErrorMessage('Não foi possível salvar o documento. Seu texto continua aberto; tente novamente.');
    }
  };

  const handleCancel = () => {
    setErrorMessage(null);
    setViewMode('list');
    setCurrentDoc(null);
  };

  if (isLoading) {
    return (
      <div role="status" className="flex justify-center items-center h-full min-h-[400px]">
        <span className="sr-only">Carregando bloco de notas...</span>
        <div aria-hidden="true" className="animate-spin motion-reduce:animate-none rounded-full h-8 w-8 border-b-2 border-slate-900 dark:border-slate-100"></div>
      </div>
    );
  }

  return (
    <div className="h-full space-y-3">
      {errorMessage && (
        <p role="alert" className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-800 dark:text-red-200">
          {errorMessage}
        </p>
      )}
      {viewMode === 'list' ? (
        <GovernanceList 
          docs={docs} 
          onEdit={handleEdit} 
          onDelete={handleDelete} 
          onCreateNew={handleCreateNew} 
        />
      ) : (
        currentDoc && (
          <GovernanceEditor 
            doc={currentDoc} 
            onSave={handleSave} 
            onCancel={handleCancel} 
          />
        )
      )}
      <ConfirmDialog
        isOpen={pendingDeleteId !== null}
        title="Excluir documento"
        message="Tem certeza que deseja excluir permanentemente este documento?"
        confirmLabel="Excluir"
        destructive
        onConfirm={() => { void confirmDelete(); }}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
};
