import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitBranch,
  MessageSquare,
  Search,
  Shield,
  ShieldOff,
  X,
} from 'lucide-react';
import type {
  Bot,
  ChannelMessage,
  ChannelPlaceItem,
  InterBotMessage,
  MessageFilterIntent,
} from '../../types/pots';
import { formatTimeHms, getPlatformMeta, getWakeDecisionMeta } from '../../utils/format';
import { PlatformBadge } from '../common/StatusBadge';

interface MessagesAndEventsTabProps {
  readonly bot: Bot;
  readonly interBotMessages: readonly InterBotMessage[];
  readonly allInterBotMessages: readonly InterBotMessage[];
  readonly channelPlaces: readonly ChannelPlaceItem[];
  readonly channelMessages: readonly ChannelMessage[];
  readonly filterIntent: MessageFilterIntent | null;
  readonly compactLayout: boolean;
  readonly onConsumeFilterIntent: (seq: number) => void;
  readonly onJumpToTrace: (
    traceId: string,
    sourceSubTab: 'interbot' | 'channel',
    ownerBotId?: string,
  ) => void;
}

export function MessagesAndEventsTab({
  bot,
  interBotMessages,
  allInterBotMessages,
  channelPlaces,
  channelMessages,
  filterIntent,
  compactLayout,
  onConsumeFilterIntent,
  onJumpToTrace,
}: MessagesAndEventsTabProps) {
  const [subTab, setSubTab] = useState<'interbot' | 'channel'>(filterIntent?.subTab ?? 'interbot');

  const [activePeerFilter, setActivePeerFilter] = useState<string | null>(
    filterIntent?.subTab === 'interbot' ? (filterIntent.peerBotId ?? null) : null,
  );
  const [fromFilter, setFromFilter] = useState<string>('all');
  const [toFilter, setToFilter] = useState<string>('all');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState<string>('');
  const [showGlobalStream, setShowGlobalStream] = useState<boolean>(false);

  const [selectedPlaceAddr, setSelectedPlaceAddr] = useState<string>('all');
  const [streamKind, setStreamKind] = useState<'messages' | 'events' | 'outbox'>('events');
  const [expandedRawIds, setExpandedRawIds] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!filterIntent) return;
    setSubTab(filterIntent.subTab);
    if (filterIntent.subTab === 'interbot') {
      setActivePeerFilter(filterIntent.peerBotId ?? null);
      setFromFilter('all');
      setToFilter('all');
      setChannelFilter('all');
      setTagFilter('all');
      setKeyword('');
    } else if (filterIntent.subTab === 'channel') {
      setActivePeerFilter(null);
      if (filterIntent.placeAddress) {
        const exactPlace = channelPlaces.find((p) => p.address === filterIntent.placeAddress);
        if (exactPlace) {
          setSelectedPlaceAddr(exactPlace.address);
        } else if (filterIntent.channelPlatform) {
          const fallback = channelPlaces.find((p) => p.platform === filterIntent.channelPlatform);
          setSelectedPlaceAddr(fallback?.address ?? 'all');
        } else {
          setSelectedPlaceAddr('all');
        }
      } else if (filterIntent.channelPlatform) {
        const matchedPlace = channelPlaces.find((p) => p.platform === filterIntent.channelPlatform);
        setSelectedPlaceAddr(matchedPlace?.address ?? 'all');
      } else {
        setSelectedPlaceAddr('all');
      }
    }
    onConsumeFilterIntent(filterIntent.intentSeq);
  }, [filterIntent, channelPlaces, onConsumeFilterIntent]);

  const interBotPool = useMemo(() => {
    if (showGlobalStream) {
      return [...allInterBotMessages].sort((a, b) => a.timestamp - b.timestamp);
    }
    const merged = new Map<string, InterBotMessage>();
    for (const m of interBotMessages) merged.set(m.id, m);
    for (const m of allInterBotMessages) {
      if (m.fromBotId === bot.id || m.toBotId === bot.id) {
        merged.set(m.id, m);
      }
    }
    return Array.from(merged.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [interBotMessages, allInterBotMessages, bot.id, showGlobalStream]);

  const scopedInterBotPool = useMemo(() => {
    if (!activePeerFilter) return interBotPool;
    return interBotPool.filter(
      (m) => m.fromBotId === activePeerFilter || m.toBotId === activePeerFilter,
    );
  }, [interBotPool, activePeerFilter]);

  const workflowGroups = useMemo(() => {
    const map = new Map<string, { readonly id: string; readonly title: string; readonly items: InterBotMessage[] }>();
    for (const msg of scopedInterBotPool) {
      const existing = map.get(msg.workflowId);
      if (existing) {
        existing.items.push(msg);
      } else {
        map.set(msg.workflowId, { id: msg.workflowId, title: msg.workflowTitle, items: [msg] });
      }
    }
    return Array.from(map.values());
  }, [scopedInterBotPool]);

  const senderOptions = useMemo(() => Array.from(new Set(scopedInterBotPool.map((m) => m.fromBotId))), [scopedInterBotPool]);
  const targetOptions = useMemo(() => Array.from(new Set(scopedInterBotPool.map((m) => m.toBotId))), [scopedInterBotPool]);

  const filteredInterBot = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return scopedInterBotPool.filter((m) => {
      if (fromFilter !== 'all' && m.fromBotId !== fromFilter) return false;
      if (toFilter !== 'all' && m.toBotId !== toFilter) return false;
      if (channelFilter !== 'all' && m.viaChannel !== channelFilter) return false;
      if (tagFilter !== 'all' && m.dispatchTag !== tagFilter) return false;
      if (
        kw &&
        !m.contentPreview.toLowerCase().includes(kw) &&
        !m.fromBotId.toLowerCase().includes(kw) &&
        !m.toBotId.toLowerCase().includes(kw) &&
        !m.placeDisplayName.toLowerCase().includes(kw)
      ) {
        return false;
      }
      return true;
    });
  }, [scopedInterBotPool, fromFilter, toFilter, channelFilter, tagFilter, keyword]);

  const filteredChannelMessages = useMemo(() => {
    return channelMessages.filter((msg) => {
      if (selectedPlaceAddr !== 'all' && msg.placeAddress !== selectedPlaceAddr && msg.threadAddress !== selectedPlaceAddr) {
        return false;
      }
      if (streamKind === 'messages') {
        return msg.eventKind === 'message' || msg.eventKind === 'outbox_notice';
      }
      if (streamKind === 'outbox') {
        return msg.fromMe || msg.eventKind === 'outbox_notice';
      }
      return true;
    });
  }, [channelMessages, selectedPlaceAddr, streamKind]);

  const toggleRaw = (id: string) => {
    setExpandedRawIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div
          className="inline-flex rounded-lg p-0.5"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => setSubTab('interbot')}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: subTab === 'interbot' ? 'var(--bg-surface)' : 'transparent',
              color: subTab === 'interbot' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: subTab === 'interbot' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <GitBranch size={13} />
            Bot 间协作消息 ({interBotPool.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('channel')}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: subTab === 'channel' ? 'var(--bg-surface)' : 'transparent',
              color: subTab === 'channel' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: subTab === 'channel' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <MessageSquare size={13} />
            外部频道与原始事件 ({channelMessages.length})
          </button>
        </div>

        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          只读事件审计
        </span>
      </div>

      {subTab === 'interbot' && (
        <div className="space-y-4">
          {activePeerFilter && (
            <div
              className="rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
              style={{
                backgroundColor: 'var(--accent-subtle)',
                border: '1px solid var(--accent-primary)',
                color: 'var(--accent-primary)',
              }}
            >
              <span className="font-mono-tech font-medium ellipsis-line">
                当前聚焦协作链路：{activePeerFilter} ↔ {bot.id}
              </span>
              <button
                type="button"
                onClick={() => setActivePeerFilter(null)}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer shrink-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                <X size={11} />
                清除链路过滤
              </button>
            </div>
          )}

          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                跨 Bot 协作任务时间线
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={showGlobalStream}
                  onChange={(e) => setShowGlobalStream(e.target.checked)}
                />
                查看全局跨 Bot 协作流
              </label>
            </div>
            {workflowGroups.length === 0 ? (
              <div
                className="rounded-lg p-4 text-xs flex flex-wrap items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                <span>{bot.name} 近期暂无与其他 Bot 的跨节点协作消息记录。</span>
                <button
                  type="button"
                  onClick={() => setShowGlobalStream(true)}
                  className="rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-subtle)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  查看全局协作流 ({allInterBotMessages.length})
                </button>
              </div>
            ) : workflowGroups.map((group) => (
              <div
                key={group.id}
                className="rounded-lg p-3 space-y-2.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {group.title}
                  </span>
                  <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {group.items.length} 步接力
                  </span>
                </div>
                <div className="space-y-2 pl-2 border-l-2" style={{ borderColor: 'var(--edge-mention-active)' }}>
                  {group.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-md px-2.5 py-2 text-xs space-y-1"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 font-mono-tech flex-wrap">
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {item.fromBotId}
                          </span>
                          <ArrowRight size={12} style={{ color: 'var(--edge-mention-active)' }} />
                          <span className="font-semibold" style={{ color: 'var(--accent-primary)' }}>
                            {item.toBotId}
                          </span>
                          {item.dispatchTag && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor:
                                  item.dispatchTag === 'DONE' || item.dispatchTag === 'PASS'
                                    ? 'var(--status-working-bg)'
                                    : item.dispatchTag === 'FAIL' || item.dispatchTag === 'BLOCKED'
                                      ? 'var(--status-error-bg)'
                                      : 'var(--accent-subtle)',
                                color:
                                  item.dispatchTag === 'DONE' || item.dispatchTag === 'PASS'
                                    ? 'var(--status-working)'
                                    : item.dispatchTag === 'FAIL' || item.dispatchTag === 'BLOCKED'
                                      ? 'var(--status-error)'
                                      : 'var(--accent-primary)',
                              }}
                            >
                              [{item.dispatchTag}]
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          <span>{item.placeDisplayName}</span>
                          <span>{formatTimeHms(item.timestamp)}</span>
                          {item.traceId && (
                            <button
                              type="button"
                              onClick={() =>
                                onJumpToTrace(
                                  item.traceId!,
                                  'interbot',
                                  item.traceOwnerBotId ?? item.toBotId,
                                )
                              }
                              className="inline-flex items-center gap-0.5 cursor-pointer"
                              style={{ color: 'var(--accent-primary)' }}
                            >
                              Trace
                              <ExternalLink size={10} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }}>{item.contentPreview}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>

          <section
            className="rounded-lg overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
          >
            <div
              className="p-2.5 flex flex-wrap items-center gap-2"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              <select
                aria-label="筛选发送方 Bot"
                value={fromFilter}
                onChange={(e) => setFromFilter(e.target.value)}
                className="rounded px-2 py-1 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="all">发送方: 全部</option>
                {senderOptions.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>

              <select
                aria-label="筛选接收方 Bot"
                value={toFilter}
                onChange={(e) => setToFilter(e.target.value)}
                className="rounded px-2 py-1 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="all">接收方: 全部</option>
                {targetOptions.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>

              <select
                aria-label="筛选承载频道"
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="rounded px-2 py-1 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="all">频道: 全部</option>
                <option value="discord">Discord</option>
                <option value="slack">Slack</option>
                <option value="pots-cli">pots-cli</option>
              </select>

              <select
                aria-label="筛选状态标签"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="rounded px-2 py-1 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="all">标签: 全部</option>
                <option value="DISPATCH">DISPATCH</option>
                <option value="DONE">DONE</option>
                <option value="PASS">PASS</option>
                <option value="FAIL">FAIL</option>
                <option value="BLOCKED">BLOCKED</option>
                <option value="WAKE">WAKE</option>
              </select>

              <div
                className="flex items-center gap-1.5 rounded px-2 py-1 flex-1 min-w-[140px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <Search size={12} style={{ color: 'var(--text-muted)' }} />
                <input
                  type="search"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索跨 Bot 消息正文..."
                  aria-label="搜索跨 Bot 消息正文"
                  className="w-full bg-transparent text-xs outline-none"
                  style={{ color: 'var(--text-primary)' }}
                />
              </div>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {filteredInterBot.length === 0 ? (
                <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
                  当前筛选条件下无跨 Bot 消息。
                </div>
              ) : (
                filteredInterBot.map((msg) => {
                  const wakeMeta = getWakeDecisionMeta(msg.wakeDecision);
                  return (
                    <div
                      key={msg.id}
                      className="px-3.5 py-2.5 text-xs space-y-1"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 font-mono-tech">
                          <span style={{ color: 'var(--text-muted)' }}>{formatTimeHms(msg.timestamp)}</span>
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {msg.fromBotId} → {msg.toBotId}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px]"
                            style={{ backgroundColor: wakeMeta.bgVar, color: wakeMeta.colorVar }}
                          >
                            {wakeMeta.label}
                          </span>
                        </div>
                        {msg.traceId && (
                          <button
                            type="button"
                            onClick={() =>
                              onJumpToTrace(
                                msg.traceId!,
                                'interbot',
                                msg.traceOwnerBotId ?? msg.toBotId,
                              )
                            }
                            className="font-mono-tech text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            {msg.traceId}
                            <ExternalLink size={11} />
                          </button>
                        )}
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }}>{msg.contentPreview}</div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}

      {subTab === 'channel' && (
        <div className="space-y-3">
          <div className={compactLayout ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-2'}>
            {bot.channels.map((binding) => {
              const pMeta = getPlatformMeta(binding.type);
              return (
                <div
                  key={`${binding.id}-${binding.type}`}
                  className="rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor: binding.connected ? 'var(--status-working)' : 'var(--status-error)',
                          }}
                        />
                        <PlatformBadge platform={binding.type} />
                        <span className="font-mono-tech font-medium ellipsis-line" style={{ color: 'var(--text-primary)' }}>
                          {binding.id}
                        </span>
                      </div>
                      <span
                        className="font-mono-tech text-[10px] shrink-0 whitespace-nowrap"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {pMeta.maxCharsHint}
                      </span>
                    </div>
                    <div
                      className="font-mono-tech text-[10px] ellipsis-line"
                      style={{ color: 'var(--text-secondary)' }}
                      title={binding.selfAddress ?? '-'}
                    >
                      me: {binding.selfAddress ?? '-'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className={compactLayout ? 'space-y-3' : 'grid grid-cols-12 gap-3'}>
            <aside
              className={compactLayout ? 'rounded-lg overflow-hidden' : 'col-span-4 rounded-lg overflow-hidden'}
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="px-3 py-2 text-xs font-semibold flex items-center justify-between"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <span>会话位置（gw_places）</span>
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {channelPlaces.length}
                </span>
              </div>
              {compactLayout ? (
                <div className="p-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedPlaceAddr('all')}
                    className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors"
                    style={{
                      backgroundColor: selectedPlaceAddr === 'all' ? 'var(--accent-subtle)' : 'var(--bg-surface-subtle)',
                      border: selectedPlaceAddr === 'all' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                      color: selectedPlaceAddr === 'all' ? 'var(--accent-primary)' : 'var(--text-primary)',
                    }}
                  >
                    全部会话位置
                  </button>
                  {channelPlaces.map((place) => {
                    const active = selectedPlaceAddr === place.address;
                    return (
                      <div key={place.address} className="contents">
                        <button
                          type="button"
                          onClick={() => setSelectedPlaceAddr(place.address)}
                          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs cursor-pointer transition-colors max-w-full"
                          style={{
                            backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface-subtle)',
                            border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                            color: active ? 'var(--accent-primary)' : 'var(--text-primary)',
                          }}
                          title={`${getPlatformMeta(place.platform).label} · ${place.name} (${place.address})`}
                        >
                          <span
                            className="font-mono-tech text-[9px] font-semibold px-1 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {getPlatformMeta(place.platform).shortCode}
                          </span>
                          <span className="ellipsis-line font-medium">{place.name}</span>
                          <span
                            className="shrink-0"
                            title={place.inWakeFromList ? '位于 wakeFrom 白名单内' : '非白名单位置（unlisted）'}
                          >
                            {place.inWakeFromList ? (
                              <Shield size={11} style={{ color: 'var(--status-working)' }} />
                            ) : (
                              <ShieldOff size={11} style={{ color: 'var(--text-muted)' }} />
                            )}
                          </span>
                        </button>
                        {place.threads.map((th) => {
                          const thActive = selectedPlaceAddr === th.address;
                          return (
                            <button
                              key={th.address}
                              type="button"
                              onClick={() => setSelectedPlaceAddr(th.address)}
                              className="rounded-md px-2 py-1 text-[11px] cursor-pointer ellipsis-line max-w-full transition-colors"
                              style={{
                                backgroundColor: thActive ? 'var(--accent-subtle)' : 'transparent',
                                border: thActive ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                                color: thActive ? 'var(--accent-primary)' : 'var(--text-secondary)',
                              }}
                              title={th.name}
                            >
                              ↳ {th.name}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => setSelectedPlaceAddr('all')}
                    className="w-full rounded px-2 py-1.5 text-left text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: selectedPlaceAddr === 'all' ? 'var(--accent-subtle)' : 'transparent',
                      color: selectedPlaceAddr === 'all' ? 'var(--accent-primary)' : 'var(--text-primary)',
                    }}
                  >
                    全部会话位置
                  </button>
                  {channelPlaces.map((place) => {
                    const active = selectedPlaceAddr === place.address;
                    return (
                      <div key={place.address} className="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => setSelectedPlaceAddr(place.address)}
                          className="w-full rounded px-2 py-1.5 text-left text-xs cursor-pointer flex items-center justify-between gap-1.5"
                          style={{
                            backgroundColor: active ? 'var(--accent-subtle)' : 'transparent',
                            color: active ? 'var(--accent-primary)' : 'var(--text-primary)',
                          }}
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <span
                              className="font-mono-tech text-[9px] font-semibold px-1 rounded shrink-0"
                              style={{
                                backgroundColor: 'var(--bg-surface-subtle)',
                                border: '1px solid var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {getPlatformMeta(place.platform).shortCode}
                            </span>
                            <span className="ellipsis-line font-medium" title={place.address}>
                              {place.name}
                            </span>
                          </span>
                          <span
                            className="shrink-0"
                            title={place.inWakeFromList ? '位于 wakeFrom 白名单内' : '非白名单位置（unlisted）'}
                          >
                            {place.inWakeFromList ? (
                              <Shield size={12} style={{ color: 'var(--status-working)' }} />
                            ) : (
                              <ShieldOff size={12} style={{ color: 'var(--text-muted)' }} />
                            )}
                          </span>
                        </button>
                        {place.threads.map((th) => (
                          <button
                            key={th.address}
                            type="button"
                            onClick={() => setSelectedPlaceAddr(th.address)}
                            className="w-full rounded pl-5 pr-2 py-1 text-left text-[11px] cursor-pointer ellipsis-line"
                            style={{
                              backgroundColor: selectedPlaceAddr === th.address ? 'var(--accent-subtle)' : 'transparent',
                              color: selectedPlaceAddr === th.address ? 'var(--accent-primary)' : 'var(--text-secondary)',
                            }}
                            title={th.name}
                          >
                            ↳ {th.name}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </aside>

            <div
              className={compactLayout ? 'rounded-lg overflow-hidden flex flex-col' : 'col-span-8 rounded-lg overflow-hidden flex flex-col'}
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <div
                  className="inline-flex items-center rounded-md p-0.5 overflow-x-auto no-scrollbar max-w-full"
                  style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
                >
                  {(
                    [
                      ['events', '全量网关事件 (gw_events)'],
                      ['messages', '消息视图 (gw_messages)'],
                      ['outbox', '发件箱 (gw_outbox)'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setStreamKind(key)}
                      className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
                      style={{
                        backgroundColor: streamKind === key ? 'var(--accent-subtle)' : 'transparent',
                        color: streamKind === key ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="font-mono-tech text-[11px] whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                  {filteredChannelMessages.length} 条记录
                </span>
              </div>

              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {filteredChannelMessages.map((msg) => {
                  const wakeMeta = getWakeDecisionMeta(msg.wakeDecision);
                  const rawOpen = expandedRawIds.has(msg.id);
                  return (
                    <div
                      key={msg.id}
                      className="p-3 space-y-1.5 text-xs"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {formatTimeHms(msg.timestamp)}
                          </span>
                          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            {msg.senderName}
                          </span>
                          <span
                            className="font-mono-tech text-[10px] px-1 rounded"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {msg.senderIsBot ? 'Bot' : 'Human'}
                          </span>
                          <span
                            className="font-mono-tech text-[10px] px-1 rounded"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {msg.eventKind}
                          </span>
                        </div>

                        <span
                          className={
                            wakeMeta.italic
                              ? 'rounded-full px-2 py-0.5 text-[10px] font-medium italic'
                              : 'rounded-full px-2 py-0.5 text-[10px] font-medium'
                          }
                          style={{ backgroundColor: wakeMeta.bgVar, color: wakeMeta.colorVar }}
                        >
                          {wakeMeta.label}
                        </span>
                      </div>

                      <div
                        className={msg.wakeDecision === 'unlisted' ? 'italic' : undefined}
                        style={{ color: msg.wakeDecision === 'unlisted' ? 'var(--text-muted)' : 'var(--text-primary)' }}
                      >
                        {msg.text}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="font-mono-tech text-[10px] ellipsis-line" style={{ color: 'var(--text-muted)' }}>
                          {msg.senderAddress} · {msg.placeAddress}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleRaw(msg.id)}
                          className="inline-flex items-center gap-1 font-mono-tech text-[10px] cursor-pointer shrink-0"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          {rawOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          raw JSON
                        </button>
                      </div>

                      {rawOpen && (
                        <pre
                          className="m-0 rounded p-2 font-mono-tech text-[10px] overflow-x-auto leading-4"
                          style={{
                            backgroundColor: 'var(--bg-surface-subtle)',
                            border: '1px solid var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {msg.rawJsonPreview}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
