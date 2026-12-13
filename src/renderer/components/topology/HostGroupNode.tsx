import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Loader2, RefreshCw, RotateCcw, Server } from 'lucide-react';
import type { Host } from '../../types/pots';
import { resolveHostCollectionPresentation } from '../../utils/hostCollection';

export interface HostGroupNodeData extends Record<string, unknown> {
  readonly host: Host;
  readonly botCount: number;
  readonly dimmed: boolean;
  readonly readOnly: boolean;
  readonly scanning: boolean;
  readonly restartingGateway: boolean;
  readonly onScanHost: (hostId: string) => void;
  readonly onRestartGateway: (hostId: string) => void;
}

export type HostGroupFlowNode = Node<HostGroupNodeData, 'hostGroup'>;

export const HostGroupNode = memo(function HostGroupNode({ data }: NodeProps<HostGroupFlowNode>) {
  const {
    host,
    botCount,
    dimmed,
    readOnly,
    scanning,
    restartingGateway,
    onScanHost,
    onRestartGateway,
  } = data;
  const isLocal = host.connectionMode === 'local';
  const addressPart = isLocal
    ? host.potsHome
    : `${host.sshConfig?.user ?? 'ops'}@${host.sshConfig?.host ?? host.hostname}:${host.sshConfig?.port ?? 22}`;
  const latencyPart = isLocal ? null : `${host.sshConfig?.latencyMs ?? 0}ms`;
  const connectionSummary = latencyPart ? `${addressPart} · ${latencyPart}` : addressPart;

  const collection = resolveHostCollectionPresentation(host);
  const gatewayStoppedText = 'Gateway 未运行';
  const gatewayRunningText = `Gateway 运行中 · PID ${host.gateway.pid ?? '-'} · v${host.gateway.version}`;

  let statusDotColor: string;
  let statusTextColor: string;
  let statusLabel: string;
  let statusTitle: string | undefined;

  if (restartingGateway) {
    statusDotColor = 'var(--status-restarting)';
    statusTextColor = 'var(--status-restarting)';
    statusLabel = 'Gateway 重启中...';
  } else if (collection.isError) {
    statusDotColor = 'var(--status-error)';
    statusTextColor = 'var(--status-error)';
    statusLabel = `采集失败 · ${collection.summary}`;
    statusTitle = collection.tooltip;
  } else if (collection.isDegraded) {
    statusDotColor = 'var(--status-waiting)';
    statusTextColor = host.gateway.running ? 'var(--status-working)' : 'var(--status-offline)';
    statusLabel = host.gateway.running ? gatewayRunningText : gatewayStoppedText;
    statusTitle = collection.tooltip;
  } else if (host.gateway.running) {
    statusDotColor = 'var(--status-working)';
    statusTextColor = 'var(--status-working)';
    statusLabel = gatewayRunningText;
  } else {
    statusDotColor = 'var(--status-offline)';
    statusTextColor = 'var(--status-offline)';
    statusLabel = gatewayStoppedText;
  }

  const restartDisabled = restartingGateway || collection.isError || readOnly;
  const restartTitle = readOnly
    ? '当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1）'
    : collection.isError
      ? `主机采集失败（${collection.summary}），暂不可重启 Gateway，请先点击「扫描」重试`
      : `重启 ${host.alias} 主机 Gateway`;

  return (
    <div
      data-host-collection-status={collection.status}
      className="w-full h-full rounded-xl transition-opacity duration-150 select-none flex flex-col"
      style={{
        backgroundColor: 'var(--bg-surface-subtle)',
        border: collection.isError
          ? isLocal
            ? '1.5px solid var(--status-error)'
            : '1.5px dashed var(--status-error)'
          : isLocal
            ? '1.5px solid var(--border-default)'
            : '1.5px dashed var(--border-default)',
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
          <Server
            size={14}
            className="shrink-0"
            style={{ color: collection.isError ? 'var(--status-error)' : 'var(--accent-primary)' }}
          />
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
            <div className="flex items-center gap-1.5 text-[10px] font-mono-tech leading-tight mt-0.5 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: statusDotColor }} />
              <span className="ellipsis-line min-w-0" style={{ color: statusTextColor }} title={statusTitle}>
                {statusLabel}
              </span>
              {collection.isDegraded && (
                <span
                  className="rounded px-1 py-[1px] text-[9px] font-medium leading-tight shrink-0"
                  style={{
                    backgroundColor: 'var(--status-waiting-bg)',
                    border: '1px solid var(--status-waiting)',
                    color: 'var(--status-waiting)',
                  }}
                  title={collection.tooltip}
                >
                  同步异常（缓存）
                </span>
              )}
              <span className="shrink-0" style={{ color: collection.isError ? 'var(--status-error)' : 'var(--text-muted)' }}>
                {collection.isError ? '· 状态未知' : `· ${botCount} Bots`}
              </span>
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
            disabled={restartDisabled}
            onClick={(e) => {
              e.stopPropagation();
              if (readOnly) return;
              onRestartGateway(host.id);
            }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            title={restartTitle}
          >
            {restartingGateway ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
            重启 Gateway
          </button>
        </div>
      </div>
    </div>
  );
});
