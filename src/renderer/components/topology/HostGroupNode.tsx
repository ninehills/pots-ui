import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Loader2, RefreshCw, RotateCcw, Server } from 'lucide-react';
import type { Host } from '../../types/pots';

export interface HostGroupNodeData extends Record<string, unknown> {
  readonly host: Host;
  readonly botCount: number;
  readonly dimmed: boolean;
  readonly scanning: boolean;
  readonly restartingGateway: boolean;
  readonly onScanHost: (hostId: string) => void;
  readonly onRestartGateway: (hostId: string) => void;
}

export type HostGroupFlowNode = Node<HostGroupNodeData, 'hostGroup'>;

export const HostGroupNode = memo(function HostGroupNode({ data }: NodeProps<HostGroupFlowNode>) {
  const { host, botCount, dimmed, scanning, restartingGateway, onScanHost, onRestartGateway } = data;
  const isLocal = host.connectionMode === 'local';
  const addressPart = isLocal
    ? host.potsHome
    : `${host.sshConfig?.user ?? 'ops'}@${host.sshConfig?.host ?? host.hostname}:${host.sshConfig?.port ?? 22}`;
  const latencyPart = isLocal ? null : `${host.sshConfig?.latencyMs ?? 0}ms`;
  const connectionSummary = latencyPart ? `${addressPart} · ${latencyPart}` : addressPart;

  const gatewayColor = restartingGateway
    ? 'var(--status-restarting)'
    : host.reachability === 'online'
      ? 'var(--status-working)'
      : host.reachability === 'degraded'
        ? 'var(--status-waiting)'
        : 'var(--status-offline)';

  return (
    <div
      className="w-full h-full rounded-xl transition-opacity duration-150 select-none flex flex-col"
      style={{
        backgroundColor: 'var(--bg-surface-subtle)',
        border: isLocal ? '1.5px solid var(--border-default)' : '1.5px dashed var(--border-default)',
        opacity: dimmed ? 0.25 : 1,
      }}
    >
      <div
        className="host-group-interactive h-[48px] px-3.5 flex items-center justify-between gap-2 rounded-t-xl shrink-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Server size={14} className="shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-mono-tech text-xs font-semibold shrink-0" style={{ color: 'var(--text-primary)' }}>
                {host.alias}
              </span>
              <span
                className="text-[10px] font-medium px-1.5 py-0.5 rounded leading-none shrink-0"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {isLocal ? '本机' : 'SSH'}
              </span>
              <span
                className="font-mono-tech text-[10px] ellipsis-line min-w-0"
                style={{ color: 'var(--text-muted)' }}
                title={connectionSummary}
              >
                {addressPart}
              </span>
              {latencyPart && (
                <span
                  className="font-mono-tech text-[10px] shrink-0"
                  style={{ color: 'var(--text-secondary)' }}
                  title={`SSH 延迟 ${latencyPart}`}
                >
                  · {latencyPart}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-mono-tech leading-tight mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: gatewayColor }} />
              <span style={{ color: gatewayColor }}>
                {restartingGateway
                  ? 'Gateway 重启中...'
                  : host.gateway.running
                    ? `Gateway 运行中 · PID ${host.gateway.pid ?? '-'} · v${host.gateway.version}`
                    : 'Gateway 未运行'}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>· {botCount} Bots</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={scanning || restartingGateway}
            onClick={(e) => {
              e.stopPropagation();
              onScanHost(host.id);
            }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title={`重新扫描 ${host.alias} (${host.potsHome})`}
          >
            {scanning ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
            扫描
          </button>
          <button
            type="button"
            disabled={restartingGateway}
            onClick={(e) => {
              e.stopPropagation();
              onRestartGateway(host.id);
            }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title={`重启 ${host.alias} 主机 Gateway`}
          >
            {restartingGateway ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
            重启 Gateway
          </button>
        </div>
      </div>
    </div>
  );
});
