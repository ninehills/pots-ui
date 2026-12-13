import type { WindowActivitySnapshot, WindowActivityState } from '../shared/types/pots.js';

export interface WindowActivityInput {
  readonly isDestroyed: boolean;
  readonly isVisible: boolean;
  readonly isMinimized: boolean;
  readonly isFocused: boolean;
  readonly appHidden: boolean;
}

export function computeWindowActivity(
  input: WindowActivityInput,
  now: number = Date.now(),
): WindowActivitySnapshot {
  const hidden =
    input.isDestroyed || input.appHidden || !input.isVisible || input.isMinimized;
  const state: WindowActivityState = hidden
    ? 'hidden'
    : input.isFocused
      ? 'active'
      : 'unfocused';

  return {
    state,
    isVisible: !input.isDestroyed && !input.appHidden && input.isVisible,
    isMinimized: !input.isDestroyed && input.isMinimized,
    isFocused: state === 'active',
    updatedAt: now,
  };
}

export function hasWindowActivityChanged(
  prev: WindowActivitySnapshot | undefined,
  next: WindowActivitySnapshot,
): boolean {
  if (!prev) {
    return true;
  }
  return (
    prev.state !== next.state ||
    prev.isVisible !== next.isVisible ||
    prev.isMinimized !== next.isMinimized ||
    prev.isFocused !== next.isFocused
  );
}

export class WindowActivityDeduplicator {
  private lastSnapshot: WindowActivitySnapshot | undefined;

  update(input: WindowActivityInput, now: number = Date.now()): WindowActivitySnapshot | undefined {
    const next = computeWindowActivity(input, now);
    if (!hasWindowActivityChanged(this.lastSnapshot, next)) {
      return undefined;
    }
    this.lastSnapshot = next;
    return next;
  }

  getLast(): WindowActivitySnapshot | undefined {
    return this.lastSnapshot;
  }

  reset(): void {
    this.lastSnapshot = undefined;
  }
}
