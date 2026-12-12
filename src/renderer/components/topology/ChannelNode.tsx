import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { Channel } from '../../types/pots';

export interface ChannelNodeData extends Record<string, unknown> {
  readonly channel: Channel;
  readonly selected: boolean;
  readonly previewHighlighted: boolean;
  readonly dimmed: boolean;
}

export type ChannelFlowNode = Node<ChannelNodeData, 'channel'>;

export const ChannelNode = memo(function ChannelNode({ data }: NodeProps<ChannelFlowNode>) {
  const { channel, selected, previewHighlighted, dimmed } = data;
  const useMonoTitle =
    channel.endpointKind === 'mailbox' || channel.displayName.startsWith('#');

  return (
    <div
      className="w-[220px] h-[40px] rounded-[7px] px-2.5 py-1 flex flex-col justify-between transition-all duration-150 select-none"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: selected
          ? '2px solid var(--accent-primary)'
          : previewHighlighted
            ? '1px solid var(--accent-primary)'
            : '1px solid var(--border-default)',
        boxShadow: selected
          ? '0 0 0 3px var(--accent-subtle)'
          : previewHighlighted
            ? '0 0 0 2px var(--accent-subtle)'
            : 'var(--shadow-sm)',
        opacity: dimmed ? 0.2 : 1,
      }}
      title={
        channel.statusDetail
          ? `${channel.displayName} (${channel.placeAddress}) · ${channel.statusDetail}`
          : `${channel.displayName} (${channel.placeAddress})`
      }
    >
      <div className="h-[18px] flex items-center justify-between gap-1.5 min-w-0">
        <span
          className={
            useMonoTitle
              ? 'font-mono-tech text-[11.5px] font-semibold leading-none ellipsis-line min-w-0'
              : 'text-xs font-semibold leading-none ellipsis-line min-w-0'
          }
          style={{ color: 'var(--text-primary)' }}
          title={channel.displayName}
        >
          {channel.displayName}
        </span>
        <span
          className="w-[7px] h-[7px] rounded-full shrink-0"
          style={{
            backgroundColor: channel.healthy ? 'var(--status-working)' : 'var(--status-error)',
          }}
          title={channel.healthy ? '端点连接正常' : '存在异常或离线绑定'}
        />
      </div>

      <div className="h-[14px] flex items-center justify-between gap-1.5 min-w-0 leading-none">
        <span
          className="text-[10px] ellipsis-line min-w-0"
          style={{ color: 'var(--text-secondary)' }}
          title={channel.workspaceOrServerName}
        >
          {channel.workspaceOrServerName}
        </span>
        <span
          className="font-mono-tech text-[10px] shrink-0 whitespace-nowrap"
          style={{ color: 'var(--text-muted)' }}
        >
          {channel.connectedBotIds.length} Bot · {channel.messagesPerHour}/h
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        id="right"
        style={{ width: 6, height: 6, background: 'var(--border-strong)', border: 'none' }}
      />
    </div>
  );
});
