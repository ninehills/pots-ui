import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastMessage } from '../../types/pots';

interface ToastContainerProps {
  readonly toasts: readonly ToastMessage[];
  readonly layoutMode: 'topology-full' | 'panel-active';
  readonly sidebarOffsetPx: number;
  readonly onDismiss: (id: string) => void;
}

export function ToastContainer({
  toasts,
  layoutMode,
  sidebarOffsetPx,
  onDismiss,
}: ToastContainerProps) {
  if (toasts.length === 0) return null;

  const isTopologyFull = layoutMode === 'topology-full';

  return (
    <div
      className={
        isTopologyFull
          ? 'fixed z-50 flex flex-col gap-2 pointer-events-none'
          : 'fixed bottom-4 right-5 z-50 flex flex-col gap-2 w-[336px] max-w-[calc(100vw-32px)] pointer-events-none'
      }
      style={
        isTopologyFull
          ? {
              bottom: 14,
              left: `calc(${sidebarOffsetPx}px + (100vw - ${sidebarOffsetPx}px) / 2)`,
              transform: 'translateX(-50%)',
              width: 340,
              maxWidth: `calc(100vw - ${sidebarOffsetPx}px - 32px)`,
            }
          : undefined
      }
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const iconColor =
          toast.tone === 'success'
            ? 'var(--status-working)'
            : toast.tone === 'error'
              ? 'var(--status-error)'
              : 'var(--accent-primary)';

        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-lg px-3.5 py-2.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-default)',
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" style={{ color: iconColor }} />
            ) : toast.tone === 'error' ? (
              <AlertCircle size={16} className="shrink-0 mt-0.5" style={{ color: iconColor }} />
            ) : (
              <Info size={16} className="shrink-0 mt-0.5" style={{ color: iconColor }} />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium leading-4" style={{ color: 'var(--text-primary)' }}>
                {toast.title}
              </div>
              {toast.description && (
                <div className="mt-1 leading-4" style={{ color: 'var(--text-secondary)' }}>
                  {toast.description}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              className="shrink-0 rounded p-0.5 hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              aria-label="关闭通知"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
