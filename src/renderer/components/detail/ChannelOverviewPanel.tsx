import { ArrowRight, Loader2, MessageSquare, Shield, ShieldOff, X } from 'lucide-react';
import type { Channel, ChannelOverviewBundle } from '../../types/pots';
import { formatTimeHms, getPlatformMeta, getWakeDecisionMeta } from '../../utils/format';
import { StatusPill } from '../common/StatusBadge';

interface ChannelOverviewPanelProps {
  readonly overview: ChannelOverviewBundle | null;
  readonly widthPx: number;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectChannel: (channelId: string) => void;
  readonly onOpenBotChannelMessages: (botId: string, channel: Channel) => void;
  readonly onClose: () => void;
}

export function ChannelOverviewPanel({
  overview,
  widthPx,
  onSelectBot,
  onSelectChannel,
  onOpenBotChannelMessages,
  onClose,
}: ChannelOverviewPanelProps) {
  const platformLabel = overview ? getPlatformMeta(overview.channel.platform).label : '';

  return (
    <section
      className="h-full flex flex-col shrink-0 min-w-0"
      style={{
        width: widthPx,
        backgroundColor: 'var(--bg-app)',
        borderLeft: '1px solid var(--border-default)',
      }}
      aria-label="频道端点接入概览面板"
    >
      <header
        className="px-4 py-3 flex flex-col gap-2 shrink-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h2
                className="m-0 text-sm font-semibold ellipsis-line min-w-0"
                style={{ color: 'var(--text-primary)' }}
                title={overview ? `${platformLabel} · ${overview.channel.displayName}` : '频道接入概览'}
              >
                {overview ? `${platformLabel} · ${overview.channel.displayName}` : '频道接入概览'}
              </h2>
              {overview && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium shrink-0"
                  style={{
                    backgroundColor: overview.channel.healthy ? 'var(--status-working-bg)' : 'var(--status-error-bg)',
                    color: overview.channel.healthy ? 'var(--status-working)' : 'var(--status-error)',
                  }}
                >
                  {overview.channel.healthy ? '连接正常' : '存在告警'}
                </span>
              )}
            </div>
            {overview && (
              <div
                className="mt-1 text-[11px] font-mono-tech ellipsis-line"
                style={{ color: 'var(--text-secondary)' }}
                title={`${overview.channel.workspaceOrServerName} · ${overview.channel.placeAddress} · ${overview.channel.messagesPerHour} msg/h`}
              >
                {overview.channel.workspaceOrServerName} · {overview.channel.placeAddress} ·{' '}
                {overview.channel.messagesPerHour} msg/h
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 cursor-pointer hover:opacity-80 shrink-0"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="关闭频道概览面板"
          >
            <X size={16} />
          </button>
        </div>

        {overview && overview.siblingEndpoints.length > 1 && (
          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
            <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
              同平台端点
            </span>
            {overview.siblingEndpoints.map((sibling) => {
              const active = sibling.id === overview.channel.id;
              return (
                <button
                  key={sibling.id}
                  type="button"
                  onClick={() => onSelectChannel(sibling.id)}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-mono-tech cursor-pointer transition-colors max-w-full"
                  style={{
                    backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface-subtle)',
                    border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                  title={`${sibling.displayName} (${sibling.placeAddress})`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: sibling.healthy ? 'var(--status-working)' : 'var(--status-error)',
                    }}
                  />
                  <span className="ellipsis-line">{sibling.displayName}</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-4 pb-16 space-y-4">
        {!overview ? (
          <div className="flex items-center justify-center py-12 gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={15} className="animate-spin" />
            正在汇总端点绑定与消息流...
          </div>
        ) : (
          <>
            <section
              className="rounded-lg overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
            >
              <div
                className="px-3.5 py-2 text-xs font-semibold flex items-center justify-between"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span>绑定 Bot 实例（点击切入详情或直达消息流）</span>
                <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {overview.bindings.length} 个
                </span>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {overview.bindings.map(({ bot, hostAlias, binding }) => (
                  <div
                    key={bot.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBot(bot.id)}
                      className="min-w-0 flex-1 text-left cursor-pointer hover:opacity-85 space-y-0.5"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono-tech text-xs font-semibold" style={{ color: 'var(--accent-primary)' }}>
                          {bot.name}
                        </span>
                        <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          @{hostAlias}
                        </span>
                        <StatusPill status={bot.status} compact />
                      </div>
                      <div className="font-mono-tech text-[10px] ellipsis-line" style={{ color: 'var(--text-secondary)' }}>
                        me: {binding.selfAddress ?? '-'} {binding.statusNote ? `· ${binding.statusNote}` : ''}
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenBotChannelMessages(bot.id, overview.channel)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors"
                        style={{
                          backgroundColor: 'var(--accent-subtle)',
                          border: '1px solid var(--border-default)',
                          color: 'var(--accent-primary)',
                        }}
                        aria-label={`查看 ${bot.name} 在 ${overview.channel.displayName} 的消息流`}
                      >
                        <MessageSquare size={11} />
                        消息流
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectBot(bot.id)}
                        className="rounded p-1 cursor-pointer hover:opacity-80"
                        style={{ color: 'var(--text-muted)' }}
                        aria-label={`打开 ${bot.name} 详情`}
                      >
                        <ArrowRight size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section
              className="rounded-lg overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
            >
              <div
                className="px-3.5 py-2 text-xs font-semibold flex items-center justify-between"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span>关联会话位置（gw_places）</span>
                <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {overview.places.length} 处
                </span>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {overview.places.map((place) => (
                  <div
                    key={place.address}
                    className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="font-medium ellipsis-line" style={{ color: 'var(--text-primary)' }}>
                        {place.name}
                      </div>
                      <div className="font-mono-tech text-[10px] ellipsis-line" style={{ color: 'var(--text-muted)' }}>
                        {place.address} · {place.kind}
                      </div>
                    </div>
                    <span
                      className="inline-flex items-center gap-1 text-[10px] shrink-0"
                      style={{ color: place.inWakeFromList ? 'var(--status-working)' : 'var(--text-muted)' }}
                    >
                      {place.inWakeFromList ? <Shield size={12} /> : <ShieldOff size={12} />}
                      {place.inWakeFromList ? '白名单' : '未列白名单'}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section
              className="rounded-lg overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
            >
              <div
                className="px-3.5 py-2 text-xs font-semibold flex items-center justify-between"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span>端点最新事件流（最多 20 条）</span>
                <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {overview.recentMessages.length} 条
                </span>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {overview.recentMessages.map((msg) => {
                  const wakeMeta = getWakeDecisionMeta(msg.wakeDecision);
                  return (
                    <div
                      key={msg.id}
                      className="px-3.5 py-2 space-y-1 text-xs"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 font-mono-tech text-[11px]">
                          <span style={{ color: 'var(--text-muted)' }}>{formatTimeHms(msg.timestamp)}</span>
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{msg.senderName}</span>
                          <span style={{ color: 'var(--text-muted)' }}>({msg.botId})</span>
                        </div>
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                          style={{ backgroundColor: wakeMeta.bgVar, color: wakeMeta.colorVar }}
                        >
                          {wakeMeta.label}
                        </span>
                      </div>
                      <div className="ellipsis-line" style={{ color: 'var(--text-secondary)' }} title={msg.text}>
                        {msg.text}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>
    </section>
  );
}
