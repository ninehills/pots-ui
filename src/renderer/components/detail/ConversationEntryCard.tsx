import { useState } from 'react';
import {
  AlertTriangle,
  Brain,
  ChevronDown,
  ChevronRight,
  Wrench,
} from 'lucide-react';
import type { ConversationEntryDetail, ConversationToolCallDetail } from '../../types/pots';
import {
  formatDurationMs,
  formatTimeHms,
  formatTokensCompact,
  formatUsd,
  getSubmissionUiStatusMeta,
} from '../../utils/format';
import { CopyButton } from '../common/CopyButton';
import { CostSourceBadge } from '../common/StatusBadge';

interface ConversationEntryCardProps {
  readonly entry: ConversationEntryDetail;
  readonly thinkingExpanded: boolean;
  readonly onToggleThinking: (entryId: number) => void;
  readonly expandedToolOutputKeys: ReadonlySet<string>;
  readonly onToggleToolOutput: (key: string) => void;
}

const DEFAULT_COLLAPSE_LINES = 12;
const DEFAULT_COLLAPSE_CHARS = 800;

function getTruncatedText(text: string): {
  readonly shouldCollapse: boolean;
  readonly preview: string;
  readonly totalLines: number;
} {
  const lines = text.split('\n');
  const totalLines = lines.length;
  if (totalLines <= DEFAULT_COLLAPSE_LINES && text.length <= DEFAULT_COLLAPSE_CHARS) {
    return { shouldCollapse: false, preview: text, totalLines };
  }
  const sliced = lines.slice(0, DEFAULT_COLLAPSE_LINES).join('\n');
  const preview =
    sliced.length > DEFAULT_COLLAPSE_CHARS
      ? `${sliced.slice(0, DEFAULT_COLLAPSE_CHARS)}…`
      : sliced;
  return { shouldCollapse: true, preview, totalLines };
}

function getKindBadgeStyle(kind: string, isError: boolean): {
  readonly backgroundColor: string;
  readonly color: string;
} {
  if (isError) {
    return {
      backgroundColor: 'var(--status-error-bg)',
      color: 'var(--status-error)',
    };
  }
  if (kind === 'pi.assistant') {
    return {
      backgroundColor: 'var(--status-working-bg)',
      color: 'var(--status-working)',
    };
  }
  if (kind === 'bot.wake' || kind === 'bot.brief' || kind === 'pi.user') {
    return {
      backgroundColor: 'var(--accent-subtle)',
      color: 'var(--accent-primary)',
    };
  }
  return {
    backgroundColor: 'var(--bg-surface-subtle)',
    color: 'var(--text-secondary)',
  };
}

function getToolStatusMeta(status: ConversationToolCallDetail['status']): {
  readonly label: string;
  readonly colorVar: string;
  readonly bgVar: string;
} {
  switch (status) {
    case 'running':
      return { label: 'running', colorVar: 'var(--accent-primary)', bgVar: 'var(--accent-subtle)' };
    case 'completed':
      return { label: 'completed', colorVar: 'var(--status-working)', bgVar: 'var(--status-working-bg)' };
    case 'failed':
      return { label: 'failed', colorVar: 'var(--status-error)', bgVar: 'var(--status-error-bg)' };
    case 'aborted':
      return { label: 'aborted', colorVar: 'var(--status-waiting)', bgVar: 'var(--status-waiting-bg)' };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function ConversationEntryCard({
  entry,
  thinkingExpanded,
  onToggleThinking,
  expandedToolOutputKeys,
  onToggleToolOutput,
}: ConversationEntryCardProps) {
  const [bodyExpanded, setBodyExpanded] = useState(false);

  const kindStyle = getKindBadgeStyle(entry.kind, entry.isError);
  const subStatusMeta = entry.submission
    ? getSubmissionUiStatusMeta(entry.submission.uiStatus)
    : null;

  const bodyText = entry.fullText || entry.summary;
  const bodyCollapse = getTruncatedText(bodyText);
  const shouldFoldBodyByDefault =
    entry.kind === 'pi.system' || entry.kind === 'pi.reset' || bodyCollapse.shouldCollapse;
  const displayBody =
    shouldFoldBodyByDefault && !bodyExpanded && bodyCollapse.shouldCollapse
      ? bodyCollapse.preview
      : bodyText;

  return (
    <article
      className="rounded-lg p-3 space-y-2.5 text-xs min-w-0"
      style={{
        backgroundColor:
          entry.kind === 'pi.reset' || entry.kind === 'pi.compaction'
            ? 'var(--bg-surface-subtle)'
            : 'var(--bg-surface)',
        border: entry.isError
          ? '1px solid var(--status-error)'
          : '1px solid var(--border-subtle)',
      }}
    >
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span
            className="font-mono-tech text-[10px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            #{entry.id}
          </span>
          <span
            className="font-mono-tech text-[10px] font-semibold px-1.5 py-0.5 rounded"
            style={{
              ...kindStyle,
              border: '1px solid var(--border-subtle)',
            }}
          >
            {entry.kind}
          </span>
          {entry.wakeMeta && (
            <span
              className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded max-w-[240px] ellipsis-line"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title={`${entry.wakeMeta.reason}${entry.wakeMeta.place ? ` · ${entry.wakeMeta.place}` : ''}`}
            >
              {entry.wakeMeta.reason}
              {entry.wakeMeta.place ? ` · ${entry.wakeMeta.place}` : ''}
            </span>
          )}
          {entry.submission && subStatusMeta && (
            <span
              className="inline-flex items-center gap-1 font-mono-tech text-[10px] px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: subStatusMeta.bgVar,
                color: subStatusMeta.colorVar,
              }}
              title={entry.submission.requestId ?? `sub #${entry.submission.id}`}
            >
              <span>sub #{entry.submission.id}</span>
              {entry.submission.requestId && (
                <span className="max-w-[120px] ellipsis-line opacity-80">
                  ({entry.submission.requestId})
                </span>
              )}
              <span className="font-semibold">{subStatusMeta.label}</span>
            </span>
          )}
          {entry.model && (
            <span
              className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded max-w-[200px] ellipsis-line"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                color: 'var(--text-secondary)',
              }}
              title={`${entry.model}${entry.thinkingLevel ? ` (${entry.thinkingLevel})` : ''}`}
            >
              {entry.model}
              {entry.thinkingLevel ? ` · ${entry.thinkingLevel}` : ''}
            </span>
          )}
        </div>

        <div
          className="flex items-center gap-2 font-mono-tech text-[10px] shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          {entry.durationMs !== undefined && <span>{formatDurationMs(entry.durationMs)}</span>}
          <span>{formatTimeHms(entry.timestamp)}</span>
        </div>
      </div>

      {entry.usage && (
        <div
          className="flex flex-wrap items-center gap-1.5 font-mono-tech text-[10px] rounded-md px-2 py-1"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <span>in {formatTokensCompact(entry.usage.uncachedInput)}</span>
          <span>·</span>
          <span style={{ color: 'var(--status-working)' }}>
            cacheRead {formatTokensCompact(entry.usage.cacheRead)}
          </span>
          <span>·</span>
          <span>cacheWrite {formatTokensCompact(entry.usage.cacheWrite)}</span>
          <span>·</span>
          <span>out {formatTokensCompact(entry.usage.output)}</span>
          <span>·</span>
          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
            total {formatTokensCompact(entry.usage.totalTokens)}
          </span>
          <span>·</span>
          <span className="font-semibold" style={{ color: 'var(--accent-primary)' }}>
            {formatUsd(entry.usage.costUsd)}
          </span>
          <CostSourceBadge costSource={entry.usage.costSource} />
        </div>
      )}

      {entry.thinkingText && (
        <div
          className="rounded-md overflow-hidden"
          style={{ border: '1px solid var(--border-subtle)' }}
        >
          <div
            className="px-2.5 py-1.5 flex items-center justify-between gap-2"
            style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
          >
            <button
              type="button"
              onClick={() => onToggleThinking(entry.id)}
              className="flex items-center gap-1.5 text-[11px] font-medium cursor-pointer min-w-0 flex-1 text-left"
              style={{ color: 'var(--text-secondary)' }}
              aria-expanded={thinkingExpanded}
            >
              {thinkingExpanded ? (
                <ChevronDown size={13} className="shrink-0" />
              ) : (
                <ChevronRight size={13} className="shrink-0" />
              )}
              <Brain size={12} className="shrink-0" style={{ color: 'var(--edge-mention-active)' }} />
              <span className="shrink-0 font-semibold">思考推理</span>
              {!thinkingExpanded && entry.thinkingSummary && (
                <span className="ellipsis-line opacity-85" style={{ color: 'var(--text-muted)' }}>
                  {entry.thinkingSummary}
                </span>
              )}
            </button>
            <CopyButton text={entry.thinkingText} label="复制思考" compact />
          </div>
          {thinkingExpanded && (
            <pre
              className="m-0 p-2.5 text-[11px] font-mono-tech whitespace-pre-wrap break-words leading-5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              {entry.thinkingText}
            </pre>
          )}
        </div>
      )}

      {bodyText && (
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
              {entry.role === 'assistant'
                ? '回复正文'
                : entry.kind === 'pi.system'
                  ? '系统提示上下文'
                  : entry.kind === 'pi.reset'
                    ? 'Turn Page 交接记录'
                    : '输入报文'}
            </span>
            <CopyButton text={bodyText} label="复制正文" compact />
          </div>
          <pre
            className="m-0 font-sans text-xs leading-5 whitespace-pre-wrap break-words"
            style={{ color: 'var(--text-primary)' }}
          >
            {displayBody}
          </pre>
          {bodyCollapse.shouldCollapse && (
            <button
              type="button"
              onClick={() => setBodyExpanded((prev) => !prev)}
              className="text-[11px] font-medium cursor-pointer hover:underline"
              style={{ color: 'var(--accent-primary)' }}
            >
              {bodyExpanded ? '收起正文' : `展开全文（共 ${bodyCollapse.totalLines} 行）`}
            </button>
          )}
        </div>
      )}

      {entry.errorText && (
        <div
          className="rounded-md p-2.5 space-y-1.5"
          style={{
            backgroundColor: 'var(--status-error-bg)',
            border: '1px solid var(--status-error)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1 text-[11px] font-semibold"
              style={{ color: 'var(--status-error)' }}
            >
              <AlertTriangle size={12} />
              执行异常信息
            </span>
            <CopyButton text={entry.errorText} label="复制报错" compact />
          </div>
          <pre
            className="m-0 font-mono-tech text-[11px] whitespace-pre-wrap break-words leading-5"
            style={{ color: 'var(--status-error)' }}
          >
            {entry.errorText}
          </pre>
        </div>
      )}

      {entry.toolCalls.length > 0 && (
        <div className="space-y-2">
          <div
            className="flex items-center gap-1.5 text-[11px] font-semibold"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Wrench size={12} style={{ color: 'var(--accent-primary)' }} />
            <span>工具调用明细（{entry.toolCalls.length} 项）</span>
          </div>

          {entry.toolCalls.map((call) => {
            const outputKey = `${entry.id}:${call.callId}`;
            const outputExpanded = expandedToolOutputKeys.has(outputKey);
            const toolStatus = getToolStatusMeta(call.status);
            const resultCollapse = getTruncatedText(call.resultText);
            const displayedResult =
              resultCollapse.shouldCollapse && !outputExpanded
                ? resultCollapse.preview
                : call.resultText;

            return (
              <div
                key={call.callId}
                className="rounded-md overflow-hidden"
                style={{
                  border: call.isError
                    ? '1px solid var(--status-error)'
                    : '1px solid var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <div
                  className="px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-1.5 flex-wrap min-w-0 font-mono-tech text-[11px]">
                    <span
                      className="font-semibold"
                      style={{
                        color: call.isError ? 'var(--status-error)' : 'var(--accent-primary)',
                      }}
                    >
                      {call.toolName}
                    </span>
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {call.callId}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor:
                          call.source === 'agy-native'
                            ? 'var(--accent-subtle)'
                            : 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        color:
                          call.source === 'agy-native'
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      {call.source === 'agy-native' ? 'agy' : 'pi'}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{
                        backgroundColor: toolStatus.bgVar,
                        color: toolStatus.colorVar,
                      }}
                    >
                      {toolStatus.label}
                    </span>
                    {call.exitCode !== undefined && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                        style={{
                          backgroundColor:
                            call.exitCode === 0
                              ? 'var(--status-working-bg)'
                              : 'var(--status-error-bg)',
                          color:
                            call.exitCode === 0
                              ? 'var(--status-working)'
                              : 'var(--status-error)',
                        }}
                      >
                        exit {call.exitCode}
                      </span>
                    )}
                  </div>
                  <span
                    className="font-mono-tech text-[10px] shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {formatDurationMs(call.durationMs)}
                  </span>
                </div>

                <div className="p-2.5 space-y-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        输入参数 JSON
                      </span>
                      <CopyButton text={call.argsJson} label="复制入参" compact />
                    </div>
                    <pre
                      className="m-0 rounded p-2 font-mono-tech text-[11px] overflow-x-auto leading-5"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {call.argsJson}
                    </pre>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        执行输出（共 {resultCollapse.totalLines} 行）
                      </span>
                      <CopyButton text={call.resultText} label="复制输出" compact />
                    </div>
                    <pre
                      className="m-0 rounded p-2 font-mono-tech text-[11px] whitespace-pre-wrap break-words overflow-x-auto leading-5"
                      style={{
                        backgroundColor: call.isError
                          ? 'var(--status-error-bg)'
                          : 'var(--bg-surface-subtle)',
                        border: call.isError
                          ? '1px solid var(--status-error)'
                          : '1px solid var(--border-subtle)',
                        color: call.isError ? 'var(--status-error)' : 'var(--text-primary)',
                      }}
                    >
                      {displayedResult || '(无输出)'}
                    </pre>
                    {resultCollapse.shouldCollapse && (
                      <button
                        type="button"
                        onClick={() => onToggleToolOutput(outputKey)}
                        className="text-[11px] font-medium cursor-pointer hover:underline"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        {outputExpanded
                          ? '收起输出'
                          : `展开全部（共 ${resultCollapse.totalLines} 行）`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}
