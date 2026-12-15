'use client';

import React, { useId } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useModalDialog } from '@/lib/hooks/useModalDialog';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  destructive = false,
  onConfirm,
  onCancel,
}) => {
  const baseId = useId();
  const dialogRef = useModalDialog(isOpen, onCancel);

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${baseId}-title`}
      aria-describedby={`${baseId}-desc`}
      className="fixed inset-0 m-0 border-0 w-full max-w-none h-full max-h-none overflow-y-auto bg-transparent backdrop:bg-slate-900/60 backdrop:backdrop-blur-xs hidden open:flex items-center justify-center p-4"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={`p-2 rounded-lg shrink-0 ${
              destructive
                ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800'
                : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </span>
          <div className="space-y-1.5">
            <h2
              id={`${baseId}-title`}
              className="text-base font-bold text-slate-900 dark:text-slate-100"
            >
              {title}
            </h2>
            <p
              id={`${baseId}-desc`}
              className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed"
            >
              {message}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            data-dialog-initial-focus
            onClick={onCancel}
            className="min-h-10 px-4 py-2 text-sm font-semibold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 transition-colors motion-reduce:transition-none"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`min-h-10 px-4 py-2 text-sm font-bold rounded-lg text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 transition-colors motion-reduce:transition-none ${
              destructive
                ? 'bg-red-700 hover:bg-red-800 focus-visible:ring-red-600'
                : 'bg-blue-600 hover:bg-blue-700 focus-visible:ring-blue-600'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
};
