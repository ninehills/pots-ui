import { FolderSearch, Loader2, PlayCircle, RefreshCw, Server, Terminal } from 'lucide-react';
import type { LocalHomeProbeSummary } from '../../types/pots';

interface EmptyClusterGuideProps {
  readonly probedHomes: readonly LocalHomeProbeSummary[];
  readonly scanning: boolean;
  readonly onRescanLocal: () => void;
  readonly onOpenHostManager: () => void;
  readonly onEnterDemoMode: () => void;
}

export function EmptyClusterGuide({
  probedHomes,
  scanning,
  onRescanLocal,
  onOpenHostManager,
  onEnterDemoMode,
}: EmptyClusterGuideProps) {
  const displayPaths =
    probedHomes.length > 0 ? probedHomes.map((h) => h.displayPath) : ['~/.pots'];

  return (
    <div
      className="flex-1 min-w-0 h-full flex items-center justify-center p-6 overflow-y-auto"
      style={{ backgroundColor: 'var(--bg-app)' }}
    >
      <div
        className="w-full max-w-[680px] rounded-xl p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
          boxShadow: 'var(--shadow-md)',
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--accent-subtle)',
              color: 'var(--accent-primary)',
            }}
          >
            <FolderSearch size={20} />
          </div>
          <div className="space-y-1">
            <h1 className="m-0 text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              当前未在本机发现运行中的 Pots Bot 实例
            </h1>
            <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
              控制台已以只读模式扫描本机目录，暂未检测到有效的{' '}
              <code className="font-mono-tech">bots/*/bot.json</code> 定义文件，且未配置 SSH
              远端主机。
            </p>
          </div>
        </div>

        <div
          className="rounded-lg p-3.5 space-y-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            已探测路径
          </div>
          <div className="space-y-1 font-mono-tech text-[11px]">
            {displayPaths.map((p) => {
              const matched = probedHomes.find((h) => h.displayPath === p);
              return (
                <div
                  key={p}
                  className="flex items-center justify-between gap-2"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <span>{p}</span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    {matched?.exists
                      ? `目录存在 · 0 个有效 Bot · Gateway ${matched.gatewayRunning ? '运行中' : '未运行'}`
                      : '未发现目录或 bots/*/bot.json'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div
          className="rounded-lg p-3.5 space-y-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div
            className="flex items-center gap-1.5 font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Terminal size={13} style={{ color: 'var(--accent-primary)' }} />
            本机快速初始化指引
          </div>
          <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
            若本机尚未初始化 <code className="font-mono-tech">pi-durable-bot</code>
            ，可在终端运行以下命令初始化并启动 Gateway，随后点击「重新扫描本机」：
          </p>
          <pre
            className="m-0 rounded-md px-3 py-2 font-mono-tech text-[11px] overflow-x-auto"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {`pots init\npots start`}
          </pre>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={scanning}
            onClick={onRescanLocal}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#FFFFFF',
            }}
          >
            {scanning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            重新扫描本机
          </button>

          <button
            type="button"
            onClick={onOpenHostManager}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <Server size={14} style={{ color: 'var(--accent-primary)' }} />
            配置自定义 $POTS_HOME / 添加 SSH 主机
          </button>

          <button
            type="button"
            onClick={onEnterDemoMode}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--status-waiting-bg)',
              border: '1px solid var(--status-waiting)',
              color: 'var(--status-waiting)',
            }}
          >
            <PlayCircle size={14} />
            进入多机只读演示模式 (Demo Mode)
          </button>
        </div>
      </div>
    </div>
  );
}
