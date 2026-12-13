import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { redactText } from '../../../shared/redact';
import type {
  StartupBootstrapStage,
  StartupGateState,
  ThemeMode,
} from '../../types/pots';

interface StartupGateOverlayProps {
  readonly state: StartupGateState;
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly onRetry: () => void;
  readonly onSubmitToken: (token: string) => Promise<void>;
}

const SLOW_BOOTSTRAP_HINT_DELAY_MS = 3_000;

function getBootstrapStageCopy(
  stage: StartupBootstrapStage,
  completedSteps: number,
  totalSteps: number,
): { readonly title: string; readonly detail: string } {
  switch (stage) {
    case 'probing-session':
      return {
        title: '正在连接 pots-ui 控制台',
        detail: '正在校验访问会话与运行环境...',
      };
    case 'loading-config':
      return {
        title: '正在初始化集群工作台',
        detail: '正在读取运行时配置与本地 $POTS_HOME 目录...',
      };
    case 'collecting-cluster':
      return {
        title: '正在同步多主机集群状态',
        detail: `正在扫描本地与 SSH 远端主机拓扑（已完成 ${completedSteps}/${totalSteps}）...`,
      };
    case 'finalizing':
      return {
        title: '正在就绪拓扑视图',
        detail: '已完成首轮采集，正在构建拓扑布局...',
      };
    default: {
      const exhaustive: never = stage;
      return exhaustive;
    }
  }
}

export function StartupGateOverlay({
  state,
  theme,
  onToggleTheme,
  onRetry,
  onSubmitToken,
}: StartupGateOverlayProps) {
  const headingId = useId();
  const tokenInputId = useId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const tokenInputRef = useRef<HTMLInputElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);

  const [tokenValue, setTokenValue] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [showSlowHint, setShowSlowHint] = useState(false);

  const bootstrappingStartedAt = state.kind === 'bootstrapping' ? state.startedAt : null;

  useEffect(() => {
    if (bootstrappingStartedAt === null) {
      setShowSlowHint(false);
      return;
    }
    const elapsed = Date.now() - bootstrappingStartedAt;
    if (elapsed >= SLOW_BOOTSTRAP_HINT_DELAY_MS) {
      setShowSlowHint(true);
      return;
    }
    setShowSlowHint(false);
    const timer = window.setTimeout(() => {
      setShowSlowHint(true);
    }, SLOW_BOOTSTRAP_HINT_DELAY_MS - elapsed);
    return () => {
      window.clearTimeout(timer);
    };
  }, [bootstrappingStartedAt]);

  useEffect(() => {
    if (state.kind === 'authenticating') {
      tokenInputRef.current?.focus();
      return;
    }
    setTokenValue('');
    setShowToken(false);
    if (state.kind === 'bootstrapping') {
      cardRef.current?.focus();
      return;
    }
    if (state.kind === 'error') {
      retryButtonRef.current?.focus();
    }
  }, [state.kind]);

  if (state.kind === 'ready') {
    return null;
  }

  const handleAuthSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.kind !== 'authenticating' || state.submitting) return;
    const trimmed = tokenValue.trim();
    if (!trimmed) {
      tokenInputRef.current?.focus();
      return;
    }
    void onSubmitToken(trimmed);
  };

  const renderBody = () => {
    switch (state.kind) {
      case 'authenticating':
        return (
          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-subtle)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <KeyRound size={15} aria-hidden="true" />
                </div>
                <h1
                  id={headingId}
                  className="m-0 text-sm font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  输入访问令牌解锁控制台
                </h1>
              </div>
              <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
                当前服务端已启用 <code className="font-mono-tech">POTS_UI_AUTH_TOKEN</code> 访问保护
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={tokenInputId}
                className="block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                访问令牌
              </label>
              <div className="relative flex items-center">
                <input
                  ref={tokenInputRef}
                  id={tokenInputId}
                  name="token"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  required
                  disabled={state.submitting}
                  value={tokenValue}
                  onChange={(e) => setTokenValue(e.target.value)}
                  placeholder="请输入服务端访问令牌"
                  data-testid="startup-auth-token-input"
                  className="w-full rounded-lg pl-3 pr-9 py-2 font-mono-tech text-xs outline-none transition-colors disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    border: state.authError
                      ? '1px solid var(--status-error)'
                      : '1px solid var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  disabled={state.submitting}
                  onClick={() => setShowToken((prev) => !prev)}
                  className="absolute right-2 rounded p-1 cursor-pointer disabled:opacity-50"
                  style={{ color: 'var(--text-muted)' }}
                  aria-label={showToken ? '隐藏访问令牌' : '显示访问令牌'}
                  aria-pressed={showToken}
                >
                  {showToken ? (
                    <EyeOff size={14} aria-hidden="true" />
                  ) : (
                    <Eye size={14} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {state.authError && (
              <div
                role="alert"
                data-testid="startup-auth-error"
                className="rounded-lg px-3 py-2 flex items-start gap-2 text-xs leading-5"
                style={{
                  backgroundColor: 'var(--status-error-bg)',
                  border: '1px solid var(--status-error)',
                  color: 'var(--status-error)',
                }}
              >
                <AlertCircle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
                <span className="break-words">{redactText(state.authError)}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={state.submitting || tokenValue.trim().length === 0}
              data-testid="startup-auth-submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#FFFFFF',
              }}
            >
              {state.submitting && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
              {state.submitting ? '正在验证...' : '验证并进入'}
            </button>
          </form>
        );

      case 'bootstrapping': {
        const stageCopy = getBootstrapStageCopy(
          state.stage,
          state.completedSteps,
          state.totalSteps,
        );
        return (
          <div className="space-y-4">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h1
                  id={headingId}
                  className="m-0 text-sm font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {stageCopy.title}
                </h1>
                <span
                  data-testid="startup-gate-step-counter"
                  className="font-mono-tech text-[11px] shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {state.completedSteps} / {state.totalSteps}
                </span>
              </div>
              <div
                role="status"
                aria-live="polite"
                data-testid="startup-gate-stage-detail"
                className="text-xs leading-5"
                style={{ color: 'var(--text-secondary)' }}
              >
                {stageCopy.detail}
              </div>
            </div>

            <div className="space-y-2">
              <progress
                className="pots-startup-progress"
                aria-labelledby={headingId}
                data-testid="startup-gate-progress"
              />
              {showSlowHint && (
                <p
                  data-testid="startup-slow-hint"
                  className="m-0 text-[11px] leading-4"
                  style={{ color: 'var(--text-muted)' }}
                >
                  包含 SSH 远端主机采集时首轮同步约需 3–15 秒，请稍候。
                </p>
              )}
            </div>
          </div>
        );
      }

      case 'error':
        return (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5">
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: 'var(--status-error-bg)',
                  color: 'var(--status-error)',
                }}
              >
                <AlertCircle size={16} aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1
                    id={headingId}
                    className="m-0 text-sm font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {state.timedOut ? '首轮同步超时' : '控制台连接失败'}
                  </h1>
                  {state.code && (
                    <span
                      data-testid="startup-error-code"
                      className="font-mono-tech text-[10px] font-semibold px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: 'var(--status-error-bg)',
                        border: '1px solid var(--status-error)',
                        color: 'var(--status-error)',
                      }}
                    >
                      {state.code}
                    </span>
                  )}
                </div>
                <p
                  data-testid="startup-error-summary"
                  className="m-0 text-xs leading-5"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {redactText(state.summary)}
                </p>
              </div>
            </div>

            {state.detail && (
              <div
                data-testid="startup-error-detail"
                className="rounded-lg px-3 py-2 font-mono-tech text-[11px] leading-5 max-h-28 overflow-y-auto break-words"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {redactText(state.detail)}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-0.5">
              <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                第 {state.attempt} 次连接尝试
              </span>
              <button
                ref={retryButtonRef}
                type="button"
                onClick={onRetry}
                data-testid="startup-retry-button"
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#FFFFFF',
                }}
              >
                <RefreshCw size={13} aria-hidden="true" />
                重试连接
              </button>
            </div>
          </div>
        );

      default: {
        const exhaustive: never = state;
        return exhaustive;
      }
    }
  };

  return (
    <div
      data-testid="startup-gate-overlay"
      data-startup-gate={state.kind}
      className="pots-startup-gate-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
    >
      <div className="pots-startup-drag-region" aria-hidden="true" />
      <div
        ref={cardRef}
        tabIndex={-1}
        role={state.kind === 'error' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={headingId}
        aria-busy={state.kind === 'bootstrapping' ? true : undefined}
        className="pots-startup-gate-card w-[420px] max-w-[calc(100vw-32px)] rounded-xl p-5 space-y-4 outline-none"
        style={{
          backgroundColor: 'var(--bg-surface-elevated)',
          border: '1px solid var(--border-default)',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        <div
          className="flex items-center justify-between gap-2 pb-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-6 h-6 rounded-md flex items-center justify-center font-mono-tech text-xs font-bold shrink-0"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#FFFFFF',
              }}
            >
              P
            </div>
            <span
              className="font-mono-tech text-sm font-semibold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              pots-ui
            </span>
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            data-testid="startup-gate-theme-toggle"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title={theme === 'light' ? '切换至暗色主题' : '切换至亮色主题'}
            aria-label={theme === 'light' ? '切换至暗色主题' : '切换至亮色主题'}
          >
            {theme === 'light' ? (
              <Moon size={12} aria-hidden="true" />
            ) : (
              <Sun size={12} aria-hidden="true" />
            )}
            <span>{theme === 'light' ? '暗色' : '亮色'}</span>
          </button>
        </div>

        {renderBody()}
      </div>
    </div>
  );
}
