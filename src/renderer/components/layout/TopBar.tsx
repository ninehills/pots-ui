import { BarChart3, Lock, LogOut, Moon, Network, Server, Sun } from 'lucide-react';
import type {
  Bot,
  BotRuntimeStatus,
  Host,
  PrimaryViewMode,
  ThemeMode,
} from '../../types/pots';

interface TopBarProps {
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly viewMode: PrimaryViewMode;
  readonly theme: ThemeMode;
  readonly readOnly: boolean;
  readonly authRequired: boolean;
  readonly activeStatusFilter: BotRuntimeStatus | 'all';
  readonly onChangeViewMode: (mode: PrimaryViewMode) => void;
  readonly onSelectStatusFilter: (status: BotRuntimeStatus) => void;
  readonly onOpenHostManager: () => void;
  readonly onToggleTheme: () => void;
  readonly onLogout?: () => void;
}

interface HealthCounterItem {
  readonly status: BotRuntimeStatus;
  readonly label: string;
  readonly count: number;
  readonly colorVar: string;
  readonly bgVar: string;
}

export function TopBar({
  hosts,
  bots,
  viewMode,
  theme,
  readOnly,
  authRequired,
  activeStatusFilter,
  onChangeViewMode,
  onSelectStatusFilter,
  onOpenHostManager,
  onToggleTheme,
  onLogout,
}: TopBarProps) {
  const healthItems: readonly HealthCounterItem[] = [
    {
      status: 'working',
      label: '运行',
      count: bots.filter((b) => b.status === 'working').length,
      colorVar: 'var(--status-working)',
      bgVar: 'var(--status-working-bg)',
    },
    {
      status: 'waiting',
      label: '等待',
      count: bots.filter((b) => b.status === 'waiting').length,
      colorVar: 'var(--status-waiting)',
      bgVar: 'var(--status-waiting-bg)',
    },
    {
      status: 'error',
      label: '异常',
      count: bots.filter((b) => b.status === 'error').length,
      colorVar: 'var(--status-error)',
      bgVar: 'var(--status-error-bg)',
    },
    {
      status: 'offline',
      label: '离线',
      count: bots.filter((b) => b.status === 'offline').length,
      colorVar: 'var(--status-offline)',
      bgVar: 'var(--status-offline-bg)',
    },
  ];

  return (
    <header
      className="h-[52px] w-full shrink-0 flex items-center justify-between px-3.5 gap-2.5 select-none overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-subtle)',
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div
            className="w-7 h-7 rounded-md flex items-center justify-center font-mono-tech text-xs font-bold"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#FFFFFF',
            }}
          >
            P
          </div>
          <div className="flex items-center gap-1.5">
            <span
              className="font-mono-tech text-sm font-semibold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              pots-ui
            </span>
            {readOnly ? (
              <span
                data-testid="topbar-readonly-badge"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: 'var(--status-waiting-bg)',
                  border: '1px solid var(--status-waiting)',
                  color: 'var(--status-waiting)',
                }}
                title="当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1），已禁止配置修改与宿主重启操作"
              >
                <Lock size={11} aria-hidden="true" />
                只读锁定
              </span>
            ) : (
              <span
                className="hidden 2xl:inline text-[11px] font-medium px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                只读观测台
              </span>
            )}
          </div>
        </div>

        <div
          className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs tabular-nums overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <span className="font-medium shrink-0 whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
            {hosts.length} 主机 · {bots.length} Bots
          </span>
          <span className="mx-0.5 shrink-0" style={{ color: 'var(--border-default)' }}>
            |
          </span>
          {healthItems.map((item) => {
            const active = activeStatusFilter === item.status;
            return (
              <button
                key={item.status}
                type="button"
                onClick={() => onSelectStatusFilter(item.status)}
                className="inline-flex items-center gap-1 shrink-0 rounded-full px-1.5 py-0.5 cursor-pointer transition-colors hover:opacity-85 whitespace-nowrap"
                style={{
                  color: item.colorVar,
                  backgroundColor: active ? item.bgVar : 'transparent',
                  border: active ? `1px solid ${item.colorVar}` : '1px solid transparent',
                }}
                title={
                  active
                    ? `点击取消「${item.label}」状态筛选`
                    : `按「${item.label}」状态筛选拓扑节点`
                }
                aria-pressed={active}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: item.colorVar }} />
                {item.label} {item.count}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <div
          className="inline-flex items-center rounded-lg p-0.5 shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
          role="tablist"
          aria-label="主视图切换"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'topology'}
            onClick={() => onChangeViewMode('topology')}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: viewMode === 'topology' ? 'var(--bg-surface)' : 'transparent',
              color: viewMode === 'topology' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: viewMode === 'topology' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <Network size={13} />
            拓扑工作台
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'global-tokens'}
            onClick={() => onChangeViewMode('global-tokens')}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: viewMode === 'global-tokens' ? 'var(--bg-surface)' : 'transparent',
              color: viewMode === 'global-tokens' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: viewMode === 'global-tokens' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <BarChart3 size={13} />
            全局 Tokens
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenHostManager}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <Server size={13} style={{ color: 'var(--accent-primary)' }} />
          主机管理
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            color: 'var(--text-primary)',
          }}
          title={theme === 'light' ? '切换至暗色主题' : '切换至亮色主题'}
          aria-label={theme === 'light' ? '切换至暗色主题' : '切换至亮色主题'}
        >
          {theme === 'light' ? <Moon size={13} /> : <Sun size={13} />}
          <span>{theme === 'light' ? '暗色' : '亮色'}</span>
        </button>

        {authRequired && onLogout && (
          <button
            type="button"
            onClick={onLogout}
            data-testid="topbar-logout-button"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
            }}
            title="退出当前登录会话"
            aria-label="退出登录"
          >
            <LogOut size={13} aria-hidden="true" />
            <span>退出</span>
          </button>
        )}
      </div>
    </header>
  );
}
