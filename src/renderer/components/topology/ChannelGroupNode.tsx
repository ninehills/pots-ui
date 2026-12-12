import { memo } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { Mail, MessageCircle, MessageSquare, Radio, Send } from 'lucide-react';
import type { ChannelPlatform, ChannelPlatformGroup } from '../../types/pots';

export interface ChannelGroupNodeData extends Record<string, unknown> {
  readonly group: ChannelPlatformGroup;
  readonly dimmed: boolean;
}

export type ChannelGroupFlowNode = Node<ChannelGroupNodeData, 'channelGroup'>;

function renderPlatformIcon(platform: ChannelPlatform) {
  switch (platform) {
    case 'discord':
      return <MessageSquare size={13} />;
    case 'slack':
      return <Radio size={13} />;
    case 'feishu':
      return <Send size={13} />;
    case 'telegram':
      return <Send size={13} />;
    case 'wechat':
      return <MessageCircle size={13} />;
    case 'email':
      return <Mail size={13} />;
    default:
      return <MessageSquare size={13} />;
  }
}

export const ChannelGroupNode = memo(function ChannelGroupNode({
  data,
}: NodeProps<ChannelGroupFlowNode>) {
  const { group, dimmed } = data;

  return (
    <div
      className="w-full h-full rounded-[10px] select-none transition-opacity duration-150"
      style={{
        backgroundColor: 'var(--bg-surface-subtle)',
        border: '1px solid var(--border-subtle)',
        opacity: dimmed ? 0.22 : 1,
      }}
    >
      <div
        className="h-[26px] px-2.5 flex items-center justify-between gap-2 rounded-t-[9px]"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="shrink-0 flex items-center" style={{ color: 'var(--accent-primary)' }}>
            {renderPlatformIcon(group.platform)}
          </span>
          <span
            className="text-[11px] font-semibold ellipsis-line"
            style={{ color: 'var(--text-primary)' }}
          >
            {group.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className="text-[10px] ellipsis-line max-w-[116px]"
            style={{ color: 'var(--text-muted)' }}
            title={group.subtitle}
          >
            {group.subtitle}
          </span>
          <span
            className="w-[6px] h-[6px] rounded-full shrink-0"
            style={{
              backgroundColor: group.healthy ? 'var(--status-working)' : 'var(--status-error)',
            }}
            title={group.healthy ? `${group.label} 全部端点正常` : `${group.label} 存在异常或离线端点`}
          />
        </div>
      </div>
    </div>
  );
});
