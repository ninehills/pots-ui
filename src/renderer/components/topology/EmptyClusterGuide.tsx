import { FolderSearch, Loader2, RefreshCw, Server, Terminal } from 'lucide-react';
import type { LocalHomeProbeSummary } from '../../types/pots';

interface EmptyClusterGuideProps {
  readonly probedHomes: readonly LocalHomeProbeSummary[];
  readonly scanning: boolean;
  readonly onRescanLocal: () => void;
  readonly onOpenHostManager: () => void;
}

export function EmptyClusterGuide({
  probedHomes,
  scanning,
  onRescanLocal,
  onOpenHostManager,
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
              当前未发现已接入的 Pots Bot 实例
            </h1>
            <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
              控制台已以只读模式扫描配置的本机 <code className="font-mono-tech">$POTS_HOME</code>{' '}
              目录，暂未检测到有效的 <code className="font-mono-tech">bots/*/bot.json</code>{' '}
              定义文件，且尚未配置 SSH 远端主机。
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
            已探测路径状态
          </div>
          <div className="space-y-1.5 font-mono-tech text-[11px]">
            {displayPaths.map((p) => {
              const matched = probedHomes.find((h) => h.displayPath === p);
              return (
                <div
                  key={p}
                  className="flex items-center justify-between gap-2"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <span className="ellipsis-line">{p}</span>
                  <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {matched?.exists
                      ? `目录存在 · ${matched.botCount} 个有效 Bot · Gateway ${matched.gatewayRunning ? '运行中' : '未运行'}`
                      : '目录不存在或无 bots/*/bot.json'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenHostManager}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#FFFFFF',
            }}
          >
            <Server size={14} />
            配置 $POTS_HOME / 添加 SSH 主机
          </button>

          <button
            type="button"
            disabled={scanning}
            onClick={onRescanLocal}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {scanning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            重新扫描本机
          </button>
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
            本机标准目录约定与初始化指引
          </div>
          <p className="m-0 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
            标准实例定义位于 <code className="font-mono-tech">~/.pots/bots/&lt;bot-id&gt;/bot.json</code>
            。若本机尚未初始化 <code className="font-mono-tech">pi-durable-bot</code>
            ，可在终端运行以下命令并点击「重新扫描本机」：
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
      </div>
    </div>
  );
}
