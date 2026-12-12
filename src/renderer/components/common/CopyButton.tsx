import { useEffect, useRef, useState } from 'react';
import { Check, Copy, XCircle } from 'lucide-react';

interface CopyButtonProps {
  readonly text: string;
  readonly label: string;
  readonly compact?: boolean;
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export function CopyButton({ text, label, compact = false }: CopyButtonProps) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (!text) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        ok = legacyCopy(text);
      }
    } catch {
      ok = legacyCopy(text);
    }

    setState(ok ? 'copied' : 'failed');
    timerRef.current = window.setTimeout(() => {
      setState('idle');
      timerRef.current = null;
    }, 1800);
  };

  const statusText = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : label;

  return (
    <span className="inline-flex items-center shrink-0">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleCopy();
        }}
        className={`inline-flex items-center gap-1 rounded font-medium cursor-pointer transition-colors hover:opacity-85 ${
          compact ? 'min-h-[24px] px-1.5 py-0.5 text-[10px]' : 'min-h-[24px] px-2 py-0.5 text-[11px]'
        }`}
        style={{
          backgroundColor:
            state === 'copied'
              ? 'var(--status-working-bg)'
              : state === 'failed'
                ? 'var(--status-error-bg)'
                : 'var(--bg-surface)',
          border:
            state === 'copied'
              ? '1px solid var(--status-working)'
              : state === 'failed'
                ? '1px solid var(--status-error)'
                : '1px solid var(--border-default)',
          color:
            state === 'copied'
              ? 'var(--status-working)'
              : state === 'failed'
                ? 'var(--status-error)'
                : 'var(--text-secondary)',
        }}
        data-copied={state === 'copied' ? '' : undefined}
        data-failed={state === 'failed' ? '' : undefined}
      >
        {state === 'copied' ? (
          <Check size={11} aria-hidden="true" />
        ) : state === 'failed' ? (
          <XCircle size={11} aria-hidden="true" />
        ) : (
          <Copy size={11} aria-hidden="true" />
        )}
        <span>{statusText}</span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {state === 'copied' ? `${label}成功` : state === 'failed' ? `${label}失败` : ''}
      </span>
    </span>
  );
}
