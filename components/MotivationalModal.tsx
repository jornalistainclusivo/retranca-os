'use client';

import React, { useId } from 'react';
import { Trophy, X } from 'lucide-react';
import { useModalDialog } from '@/lib/hooks/useModalDialog';

interface MotivationalModalProps {
  isOpen: boolean;
  onClose: () => void;
  publishedCount: number;
}

export const MotivationalModal: React.FC<MotivationalModalProps> = ({
  isOpen,
  onClose,
  publishedCount,
}) => {
  const titleId = useId();
  const dialogRef = useModalDialog(isOpen, onClose);

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="fixed inset-0 m-0 border-0 w-full max-w-none h-full max-h-none overflow-y-auto bg-transparent backdrop:bg-black/70 backdrop:backdrop-blur-sm hidden open:flex items-center justify-center p-4"
    >
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-3xl p-8 max-w-md w-full text-center shadow-2xl relative overflow-hidden space-y-6">
        {/* Background Decorative Accents */}
        <div aria-hidden="true" className="absolute -top-12 -right-12 w-32 h-32 bg-sky-500/20 rounded-full blur-2xl" />
        <div aria-hidden="true" className="absolute -bottom-12 -left-12 w-32 h-32 bg-amber-500/20 rounded-full blur-2xl" />

        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar celebração"
          className="absolute top-4 right-4 p-2 text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 transition-colors motion-reduce:transition-none"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Icon */}
        <div aria-hidden="true" className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-gradient-to-tr from-amber-400 to-yellow-300 text-zinc-900 shadow-xl shadow-amber-400/30 text-4xl mx-auto">
          🎉
        </div>

        {/* Main Message */}
        <div className="space-y-2">
          <h2 id={titleId} className="text-2xl font-black text-zinc-900 dark:text-zinc-100 tracking-tight">
            Excelente!
          </h2>
          <p className="text-lg font-bold text-sky-700 dark:text-sky-400">
            Mais um conteúdo publicado!
          </p>
          <p className="text-xs text-zinc-600 dark:text-zinc-300 font-medium leading-relaxed px-2">
            &quot;Seu conhecimento e dedicação em acessibilidade podem mudar a vida de milhares de pessoas.&quot;
          </p>
        </div>

        {/* Milestone Badge */}
        <div className="bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 p-3 rounded-2xl flex items-center justify-center space-x-2">
          <Trophy aria-hidden="true" className="w-5 h-5 text-amber-500 animate-bounce motion-reduce:animate-none" />
          <span className="text-xs font-bold text-amber-900 dark:text-amber-200">
            🏆 {publishedCount} {publishedCount === 1 ? 'artigo concluído' : 'artigos concluídos'}
          </span>
        </div>

        {/* CTA Button */}
        <button
          type="button"
          data-dialog-initial-focus
          onClick={onClose}
          className="w-full py-3 text-xs font-bold rounded-2xl bg-gradient-to-r from-sky-600 to-blue-700 hover:from-sky-700 hover:to-blue-800 text-white shadow-lg shadow-sky-600/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 transition-all motion-reduce:transition-none active:scale-95"
        >
          Continuar Produzindo 🚀
        </button>
      </div>
    </dialog>
  );
};
