'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Sparkles, X, Send, Copy, Check, Lightbulb, Search, Eye, FileText, Paperclip, FileImage, StopCircle, AlertTriangle } from 'lucide-react';
import { AiTextMarkdown } from '@/components/AiTextMarkdown';
import { restoreAiCancelFocus, useModalDialog } from '@/lib/hooks/useModalDialog';
import { AiJobSession } from '@/lib/adapters/aiJobSession';
import type { AiAction, GenerationState, AiOrchestrationRequest } from '@/types/ai';
import { useAiRuntime } from '@/lib/contexts/AiRuntimeContext';
import {
  onStreamToken,
  onStreamDone,
  onStreamCanceled,
  onStreamError,
  onStreamNotice,
} from '@/lib/adapters/localAiAdapter';
import { SidecarProvider, OllamaProvider } from '@/lib/adapters/aiProviderRouter';
import type { ProviderType } from '@/types/ai';

interface AiAssistantModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplyIdea?: (title: string, summary: string) => void;
  provider?: ProviderType;
}

const MAX_AI_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const AiAssistantModal: React.FC<AiAssistantModalProps> = ({
  isOpen,
  onClose,
  onApplyIdea,
  provider = 'NONE',
}) => {
  const dialogRef = useModalDialog(isOpen, onClose);
  const fieldId = React.useId();
  const [prompt, setPrompt] = useState('');
  const [action, setAction] = useState<AiAction>('generate_outline');
  const [genState, setGenState] = useState<GenerationState>('IDLE');
  const [fileName, setFileName] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [visualDescription, setVisualDescription] = useState('');
  const [contextNotices, setContextNotices] = useState<{ notice_code: string, message: string, omitted?: string[] }[]>([]);
  const [copied, setCopied] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { selectedModel } = useAiRuntime();

  // Streaming result stored in a ref to avoid re-renders per token,
  // and flushed to state on a 60fps animation frame for the typewriter effect.
  const streamBufferRef = useRef('');
  const [displayResult, setDisplayResult] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const aiJobActiveRef = useRef(false);
  const sessionRef = useRef<AiJobSession | null>(null);
  const cancelHadFocusRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  // Flush buffer to display on animation frame
  const flushBuffer = useCallback(function flush() {
    if (streamBufferRef.current) {
      setDisplayResult(streamBufferRef.current);
    }
    rafRef.current = requestAnimationFrame(flush);
  }, []);

  // Helper para garantir limpeza segura de listeners
  const cleanupListeners = useCallback(() => {
    restoreAiCancelFocus(dialogRef.current, cancelHadFocusRef.current);
    cancelHadFocusRef.current = false;
    sessionRef.current?.finish();
    sessionRef.current = null;
    jobIdRef.current = null;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }, [dialogRef]);

  // Cleanup listeners and animation frame on unmount or modal close
  useEffect(() => {
    if (!isOpen) return;
    return () => {
      sessionRef.current?.dispose();
      cleanupListeners();
      aiJobActiveRef.current = false;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [isOpen, cleanupListeners]);

  useEffect(() => {
    if (!isOpen) {
      setGenState('IDLE');
      setValidationError(null);
    }
  }, [isOpen]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setValidationError(null);
    if (file.size > MAX_AI_ATTACHMENT_BYTES) {
      setValidationError('O arquivo excede o limite de 5 MiB. Escolha um arquivo menor.');
      setFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setFileName(file.name);

    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const base64String = result.split(',')[1] ?? null;
        setImageBase64(base64String);
        setImageMimeType(file.type);
      };
      reader.onerror = () => {
        setValidationError('Não foi possível ler o arquivo de imagem selecionado.');
        setFileName(null);
      };
      reader.readAsDataURL(file);
    } else if (file.type === 'text/plain' || file.name.endsWith('.md') || file.name.endsWith('.csv') || file.type === 'application/json') {
      try {
        const text = await file.text();
        setPrompt((prev) => prev + (prev ? '\n\n' : '') + text);
        setImageBase64(null);
        setImageMimeType(null);
      } catch {
        setValidationError('Não foi possível ler o arquivo de texto selecionado.');
        setFileName(null);
      }
    } else {
      setValidationError('Formato de arquivo não suportado. Envie imagens, TXT, MD, CSV ou JSON.');
      setFileName(null);
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (aiJobActiveRef.current) return;
    if (genState === 'QUEUED' || genState === 'LOADING_MODEL' || genState === 'GENERATING' || genState === 'CANCELLING') return;

    setValidationError(null);
    if (!prompt.trim() && action !== 'generate_alt_text') return;

    if (action === 'generate_seo' && !keyword.trim()) {
      setValidationError('Otimização SEO requer uma palavra-chave explícita.');
      return;
    }

    if (action === 'generate_alt_text' && !visualDescription.trim()) {
      setValidationError('Alt Text WCAG requer uma descrição visual detalhada (os provedores locais atuais operam apenas com texto).');
      return;
    }

    aiJobActiveRef.current = true;
    cleanupListeners();
    const jobId = `job_${crypto.randomUUID()}`;
    const session = new AiJobSession(jobId, provider === 'OLLAMA' ? OllamaProvider : SidecarProvider);
    sessionRef.current = session;
    jobIdRef.current = jobId;
    streamBufferRef.current = '';
    setDisplayResult(null);
    setContextNotices([]);
    setCancelError(null);
    setGenState('QUEUED');

    try {
      if (provider !== 'OLLAMA' && provider !== 'SIDECAR') {
        throw new Error('Provedor não suportado ou não configurado.');
      }
        await session.listen(() => onStreamNotice((ev) => {
          if (ev.job_id !== jobIdRef.current) return;
          if (ev.notice_code === 'CONTEXT_REDUCED' || ev.notice_code === 'EDITORIAL_WARNING') {
            setContextNotices(prev => {
              // do not overwrite, check for distinct notice
              if (prev.some(n => n.notice_code === ev.notice_code)) return prev;
              return [...prev, { notice_code: ev.notice_code, message: ev.message, omitted: ev.omitted_fields || [] }];
            });
          } else {
            console.warn(`[AI Context Notice] ${ev.notice_code}: ${ev.message}`);
          }
        }));

        await session.listen(() => onStreamToken((ev) => {
          if (ev.job_id !== jobIdRef.current || session.cancellationRequested) return;
          streamBufferRef.current += ev.token;
          setGenState('GENERATING');
        }));

        await session.listen(() => onStreamDone((ev) => {
          if (ev.job_id !== jobIdRef.current) return;
          setGenState('COMPLETED');
          if (rafRef.current) cancelAnimationFrame(rafRef.current);
          setDisplayResult(streamBufferRef.current);
          aiJobActiveRef.current = false;
          cleanupListeners();
        }));

        await session.listen(() => onStreamCanceled((ev) => {
          if (ev.job_id !== jobIdRef.current) return;
          setGenState('CANCELLED');
          setDisplayResult(streamBufferRef.current || null);
          if (rafRef.current) cancelAnimationFrame(rafRef.current);
          aiJobActiveRef.current = false;
          cleanupListeners();
        }));

        await session.listen(() => onStreamError((ev) => {
          if (ev.job_id !== jobIdRef.current) return;
          streamBufferRef.current += `\n\nErro: ${ev.message}`;
          setDisplayResult(streamBufferRef.current);
          setGenState('ERROR');
          if (rafRef.current) cancelAnimationFrame(rafRef.current);
          aiJobActiveRef.current = false;
          cleanupListeners();
        }));

      if (jobIdRef.current !== jobId || session.cancellationRequested) return;

      // Start the animation-frame flush loop
      rafRef.current = requestAnimationFrame(flushBuffer);

      // Start the actual inference via Tauri IPC
      setGenState('LOADING_MODEL');
      
      const request: AiOrchestrationRequest = {
        job_id: jobId,
        action,
        provider,
        model: selectedModel || undefined,
        context: {
          articleId: `session-${Date.now()}`,
          editorialStatus: 'ideia',
          categoryTag: 'Blog',
          metadata: {
            title: fileName || 'Documento',
            summary: prompt,
            keyword: action === 'generate_seo' ? keyword.trim() : undefined,
          },
          links: {},
          checklistsState: { total: 0, completed: 0, pendingItems: [] },
          content: prompt.trim() ? { source: 'pasted', text: prompt.trim() } : undefined,
          media: (action === 'generate_alt_text' && visualDescription.trim())
            ? [{ type: 'visual_description', data: visualDescription.trim() }]
            : undefined,
        }
      };
      
      await session.start(request);
    } catch (err: unknown) {
      if (jobIdRef.current !== jobId) return;
      const message = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
      setDisplayResult(`Erro ao iniciar inferência local: ${message}`);
      setGenState('ERROR');
      aiJobActiveRef.current = false;
      cleanupListeners();
    }
  };

  const handleCancel = async () => {
    const session = sessionRef.current;
    if (!session || genState === 'CANCELLING') return;
    cancelHadFocusRef.current = !!dialogRef.current?.querySelector('[data-ai-cancel]')?.contains(document.activeElement);
    setGenState('CANCELLING');
    setCancelError(null);
    try {
      await session.cancel();
      if (sessionRef.current === session) {
        setGenState('CANCELLED');
        setDisplayResult(streamBufferRef.current || null);
        aiJobActiveRef.current = false;
        cleanupListeners();
      }
    } catch (error) {
      if (sessionRef.current !== session) return;
      setCancelError(`Falha ao cancelar a geração: ${error instanceof Error ? error.message : String(error)}. Tente novamente.`);
      setGenState('GENERATING');
    }
  };

  const handleCopy = () => {
    if (!displayResult || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(displayResult)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {
        setValidationError('Não foi possível copiar para a área de transferência.');
      });
  };

  const isLoading = genState === 'QUEUED' || genState === 'LOADING_MODEL' || genState === 'GENERATING' || genState === 'CANCELLING';

  return (
    <dialog ref={dialogRef} aria-labelledby={`${fieldId}-dialog-title`} className="fixed inset-0 m-0 border-0 w-full max-w-none h-full max-h-none overflow-y-auto bg-transparent backdrop:bg-slate-900/60 backdrop:backdrop-blur-xs hidden open:flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col my-auto max-h-[85vh]">

        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-800/50">
          <div className="flex items-center space-x-2.5">
            <span className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
              <Sparkles className="w-4 h-4 text-blue-600" />
            </span>
            <div>
              <h2 id={`${fieldId}-dialog-title`} tabIndex={-1} data-dialog-initial-focus className="text-base font-bold text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-500">
                Assistente IA de Redação (Local)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                Gere Alt Text WCAG 2.2, esboços em Linguagem Simples e otimizações SEO
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            type="button"
            aria-label="Fechar assistente de IA"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">

          {/* Action Types */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <button
              type="button"
              onClick={() => setAction('generate_outline')}
              className={`p-2.5 rounded-lg border text-xs font-semibold flex flex-col items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all ${
                action === 'generate_outline'
                  ? 'bg-blue-50 dark:bg-blue-950/80 border-blue-400 text-blue-800 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
              }`}
            >
              <Lightbulb className="w-4 h-4 text-blue-600" />
              <span>Esboço de Pauta</span>
            </button>

            <button
              type="button"
              onClick={() => setAction('generate_alt_text')}
              className={`p-2.5 rounded-lg border text-xs font-semibold flex flex-col items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all ${
                action === 'generate_alt_text'
                  ? 'bg-blue-50 dark:bg-blue-950/80 border-blue-400 text-blue-800 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
              }`}
            >
              <Eye className="w-4 h-4 text-blue-600" />
              <span>Alt Text WCAG</span>
            </button>

            <button
              type="button"
              onClick={() => setAction('generate_seo')}
              className={`p-2.5 rounded-lg border text-xs font-semibold flex flex-col items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all ${
                action === 'generate_seo'
                  ? 'bg-blue-50 dark:bg-blue-950/80 border-blue-400 text-blue-800 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
              }`}
            >
              <Search className="w-4 h-4 text-emerald-600" />
              <span>Otimização SEO</span>
            </button>

            <button
              type="button"
              onClick={() => setAction('plain_language')}
              className={`p-2.5 rounded-lg border text-xs font-semibold flex flex-col items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all ${
                action === 'plain_language'
                  ? 'bg-blue-50 dark:bg-blue-950/80 border-blue-400 text-blue-800 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
              }`}
            >
              <FileText className="w-4 h-4 text-teal-600" />
              <span>Linguagem Simples</span>
            </button>

            <button
              type="button"
              onClick={() => setAction('validate_inclusivity')}
              className={`p-2.5 rounded-lg border text-xs font-semibold flex flex-col items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all text-center leading-tight ${
                action === 'validate_inclusivity'
                  ? 'bg-blue-50 dark:bg-blue-950/80 border-blue-400 text-blue-800 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
              }`}
            >
              <Sparkles className="w-4 h-4 text-amber-600" />
              <span>Validador Inclusivo</span>
            </button>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-3">
            {action === 'generate_seo' && (
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-keyword`} className="block text-[10px] font-bold uppercase tracking-widest text-slate-700 dark:text-slate-300">
                  Palavra-chave (Keyword) *
                </label>
                <input
                  id={`${fieldId}-keyword`}
                  type="text"
                  required
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="Ex: acessibilidade digital"
                  className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium"
                  disabled={isLoading}
                />
              </div>
            )}

            {action === 'generate_alt_text' && (
              <div className="flex flex-col gap-1">
                <label htmlFor={`${fieldId}-visual`} className="block text-[10px] font-bold uppercase tracking-widest text-slate-700 dark:text-slate-300">
                  Descrição Visual *
                </label>
                <textarea
                  id={`${fieldId}-visual`}
                  required
                  value={visualDescription}
                  onChange={(e) => setVisualDescription(e.target.value)}
                  placeholder="Descreva detalhadamente o que há na imagem..."
                  className="w-full min-h-[60px] px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium resize-y"
                  disabled={isLoading}
                />
                <p className="text-[10px] text-amber-700 dark:text-amber-400 font-medium mt-1">
                  Nota: O anexo de imagem serve como referência local; os provedores de IA locais atuais operam apenas com texto.
                </p>
              </div>
            )}

            <label htmlFor={`${fieldId}-prompt`} className="block text-[10px] font-bold uppercase tracking-widest text-slate-700 dark:text-slate-300">
              {action === 'generate_alt_text'
                ? 'Contexto Adicional (Opcional)'
                : action === 'generate_seo'
                ? 'Informe o Tema ou Texto da Pauta'
                : (action === 'plain_language' || action === 'validate_inclusivity')
                ? 'Cole o Rascunho do Texto para Análise'
                : 'Tema ou Ideia Central da Matéria'}
            </label>

            <div className="flex flex-col gap-2 relative">
              <textarea
                id={`${fieldId}-prompt`}
                data-ai-retry
                required={!imageBase64 && action !== 'generate_alt_text'}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  action === 'generate_alt_text'
                    ? 'Ex: Gráfico de barras mostrando aumento no uso de leitores de tela em 2026 (Ou anexe uma imagem)'
                    : 'Ex: Tecnologias Assistivas no Jornalismo Regional'
                }
                className="w-full min-h-[100px] px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium resize-y"
                disabled={isLoading}
              />
              {fileName && (
                <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded-md text-xs font-medium border border-blue-200 dark:border-blue-800">
                  {imageBase64 ? <FileImage className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
                  <span className="truncate max-w-[200px]">{fileName}</span>
                  <button
                    type="button"
                    aria-label="Remover arquivo anexado"
                    onClick={() => {
                      setFileName(null);
                      setImageBase64(null);
                      setImageMimeType(null);
                    }}
                    className="p-0.5 hover:bg-blue-200 dark:hover:bg-blue-800 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
              <div className="flex items-center justify-between mt-1">
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept="image/*,.txt,.md,.csv,.json"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  aria-label="Anexar arquivo"
                  title="Anexar arquivo (Imagem, TXT, MD, CSV, JSON)"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-2">
                  {isLoading && (
                    <button
                      type="button"
                      onClick={handleCancel}
                      data-ai-cancel
                      disabled={genState === 'CANCELLING'}
                      className="px-3 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white transition-all flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                      aria-label="Cancelar geração"
                    >
                      <StopCircle className="w-3.5 h-3.5" />
                      <span>{genState === 'CANCELLING' ? 'Cancelando...' : 'Cancelar'}</span>
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="px-4 py-2 text-xs font-bold rounded-lg shadow-2xs transition-all motion-reduce:transition-none flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                    title="Gerar com IA Local"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{isLoading ? 'Processando...' : 'Gerar com IA'}</span>
                  </button>
                </div>
              </div>
            </div>
          </form>

          <p role="status" aria-live="polite" className="text-xs text-slate-600 dark:text-slate-300">
            {genState === 'CANCELLING' ? 'Cancelando geração...' : genState === 'CANCELLED' ? 'Geração cancelada.' : genState === 'COMPLETED' ? 'Geração concluída.' : ''}
          </p>
          {validationError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{validationError}</p>}
          {cancelError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{cancelError}</p>}

          {contextNotices.map((notice, i) => (
            <div 
              key={`${notice.notice_code}_${i}`}
              className="mt-3 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg mb-4"
              role="alert"
              aria-live="polite"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-500 mt-0.5 shrink-0" />
                <div>
                  <h4 className="text-xs font-bold text-amber-800 dark:text-amber-400">
                    Aviso do Assistente
                  </h4>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5 leading-relaxed">
                    {notice.message}
                  </p>
                  {notice.omitted && notice.omitted.length > 0 && (
                    <p className="text-[10px] text-amber-600 dark:text-amber-500 mt-1">
                      <span className="font-semibold">Campos omitidos:</span> {notice.omitted.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ))}

          {/* Streaming Result Output (Typewriter) */}
          {displayResult && (
            <div
              className="bg-slate-50 dark:bg-slate-800/60 p-4 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2 relative"
              aria-live={isLoading ? 'off' : 'polite'}
              aria-atomic="false"
              role="log"
              aria-label="Resultado da IA Local"
            >
              <div className="flex items-center justify-between text-xs font-bold text-blue-700 dark:text-blue-300">
                <span>
                  Resultado da IA Local
                  {genState === 'GENERATING' && <span aria-hidden="true" className="ml-1 animate-pulse motion-reduce:animate-none">●</span>}
                  {genState === 'CANCELLED' && <span className="ml-1 text-amber-500">(Cancelado)</span>}
                </span>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 flex items-center gap-1 text-[10px]"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copiado!' : 'Copiar'}</span>
                </button>
              </div>

              <div className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed font-sans prose prose-sm dark:prose-invert prose-blue max-w-none prose-p:leading-relaxed prose-headings:font-bold prose-a:text-blue-600 hover:prose-a:text-blue-500">
                <AiTextMarkdown>
                  {displayResult}
                </AiTextMarkdown>
              </div>
            </div>
          )}

        </div>

      </div>
    </dialog>
  );
};
