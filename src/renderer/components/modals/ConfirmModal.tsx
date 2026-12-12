import { useEffect, useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';

interface ConfirmModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly snapshotLines?: readonly string[];
  readonly confirmLabel: string;
  readonly tone?: 'danger' | 'warning';
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  snapshotLines,
  confirmLabel,
  tone = 'warning',
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  const accentColor = tone === 'danger' ? 'var(--status-error)' : 'var(--status-waiting)';
  const accentBg = tone === 'danger' ? 'var(--status-error-bg)' : 'var(--status-waiting-bg)';

  return (
    <dialog
      ref={dialogRef}
      className="pots-dialog w-[460px] max-w-[calc(100vw-32px)]"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onClose={() => {
        if (open) {
          onCancel();
        }
      }}
    >
      <div className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
            style={{ backgroundColor: accentBg, color: accentColor }}
          >
            <AlertTriangle size={18} />
          </div>
          <div className="min-w-0 space-y-1.5">
            <h1 id={titleId} className="m-0 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {title}
            </h1>
            <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
              {description}
            </p>
          </div>
        </div>

        {snapshotLines && snapshotLines.length > 0 && (
          <div
            className="rounded-lg p-3 space-y-1 font-mono-tech text-[11px]"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {snapshotLines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-md px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: accentColor,
              color: '#FFFFFF',
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
