import { useState } from 'react';
import { AlertTriangle, Check, Copy, FileCode, FileText, Lock, ShieldCheck } from 'lucide-react';
import type { BotConfigBundle } from '../../types/pots';
import { PlatformBadge } from '../common/StatusBadge';

interface ReadonlyConfigTabProps {
  readonly config: BotConfigBundle;
}

type ConfigSubFile = 'bot.json' | 'AGENTS.md' | 'responsibilities.md' | 'notes.md' | 'MEMORY.md';

export function ReadonlyConfigTab({ config }: ReadonlyConfigTabProps) {
  const [activeFile, setActiveFile] = useState<ConfigSubFile>('bot.json');
  const [jsonViewMode, setJsonViewMode] = useState<'structured' | 'raw'>('structured');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const parsed = config.parsedBotJson;
  const botMemories = config.memoryIndex.filter((m) => m.scope === 'bot');
  const sharedMemories = config.memoryIndex.filter((m) => m.scope === 'shared');

  const judgeExplanation =
    parsed.judge === 'off'
      ? '当前 judge 为 off，全部 wakeFrom 白名单事件直接唤醒主模型，不调用前置分类器读取此文件。'
      : parsed.judge === 'main'
        ? '当前 judge 为 main，主模型在每次非提及事件判定前读取此文件。'
        : `当前 judge 为 ${parsed.judge}，分类器每次判定非提及事件相关性前读取此文件。`;

  const renderMarkdownReadonly = (title: string, content: string, extraMeta?: string) => (
    <div
      className="rounded-lg overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div
        className="px-3.5 py-2 flex items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--bg-surface-subtle)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 text-xs font-mono-tech font-semibold" style={{ color: 'var(--text-primary)' }}>
          <FileText size={13} style={{ color: 'var(--accent-primary)' }} />
          {title}
          {extraMeta && (
            <span className="font-normal text-[11px]" style={{ color: 'var(--text-muted)' }}>
              · {extraMeta}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => handleCopy(title, content)}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          {copiedKey === title ? <Check size={12} style={{ color: 'var(--status-working)' }} /> : <Copy size={12} />}
          {copiedKey === title ? '已复制' : '复制全文'}
        </button>
      </div>
      <pre
        className="m-0 p-3.5 text-xs font-mono-tech whitespace-pre-wrap leading-6 overflow-x-auto"
        style={{ color: 'var(--text-primary)' }}
      >
        {content}
      </pre>
    </div>
  );

  return (
    <div className="space-y-4">
      <div
        className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
        style={{
          backgroundColor: 'var(--bg-surface-subtle)',
          border: '1px solid var(--border-default)',
        }}
      >
        <Lock size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
        <div className="min-w-0 space-y-0.5">
          <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
            只读视图：配置文件与记忆索引由 Bot 自维护，控制台不提供修改功能
          </div>
          <div className="font-mono-tech text-[11px] ellipsis-line" style={{ color: 'var(--text-secondary)' }} title={config.folderPath}>
            目录路径：{config.folderPath}
          </div>
        </div>
      </div>

      {config.definitionError && (
        <div
          className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--status-error-bg)',
            border: '1px solid var(--status-error)',
          }}
        >
          <AlertTriangle size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--status-error)' }} />
          <div className="min-w-0 space-y-1">
            <div className="font-semibold" style={{ color: 'var(--status-error)' }}>
              bot.json.error：最新 bot.json 校验未通过，Gateway 当前保持上一份有效定义运行
            </div>
            <pre
              className="m-0 rounded p-2 font-mono-tech text-[11px] whitespace-pre-wrap"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--status-error)',
              }}
            >
              {config.definitionError}
            </pre>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="只读配置文件切换">
        {(
          ['bot.json', 'AGENTS.md', 'responsibilities.md', 'notes.md', 'MEMORY.md'] as const
        ).map((file) => {
          const active = activeFile === file;
          return (
            <button
              key={file}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveFile(file)}
              className="font-mono-tech rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              {file === 'MEMORY.md' ? 'memory/MEMORY.md' : file}
            </button>
          );
        })}
      </div>

      {activeFile === 'bot.json' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div
              className="inline-flex rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setJsonViewMode('structured')}
                className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: jsonViewMode === 'structured' ? 'var(--bg-surface)' : 'transparent',
                  color: jsonViewMode === 'structured' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                结构化卡片
              </button>
              <button
                type="button"
                onClick={() => setJsonViewMode('raw')}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: jsonViewMode === 'raw' ? 'var(--bg-surface)' : 'transparent',
                  color: jsonViewMode === 'raw' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                }}
              >
                <FileCode size={12} />
                原始 JSON
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleCopy('bot.json', config.rawBotJson)}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              {copiedKey === 'bot.json' ? <Check size={12} style={{ color: 'var(--status-working)' }} /> : <Copy size={12} />}
              {copiedKey === 'bot.json' ? '已复制 JSON' : '复制脱敏 JSON'}
            </button>
          </div>

          {jsonViewMode === 'raw' ? (
            <div
              className="rounded-lg overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="overflow-x-auto p-3 font-mono-tech text-[11px] leading-5">
                {config.rawBotJson.split('\n').map((line, idx) => (
                  <div key={idx} className="flex gap-3">
                    <span className="w-6 text-right select-none shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {idx + 1}
                    </span>
                    <span className="whitespace-pre" style={{ color: 'var(--text-primary)' }}>
                      {line}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <section
                className="rounded-lg p-3.5 space-y-2"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
              >
                <h4 className="m-0 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  1. 模型与决策器
                </h4>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>name</div>
                    <div className="font-mono-tech font-medium" style={{ color: 'var(--text-primary)' }}>{parsed.name}</div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>model</div>
                    <div className="font-mono-tech font-medium ellipsis-line" style={{ color: 'var(--text-primary)' }} title={parsed.model}>
                      {parsed.model}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>thinking</div>
                    <div className="font-mono-tech" style={{ color: 'var(--text-primary)' }}>{parsed.thinking}</div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>judge</div>
                    <div className="font-mono-tech" style={{ color: 'var(--text-primary)' }}>{parsed.judge}</div>
                  </div>
                </div>
              </section>

              <section
                className="rounded-lg p-3.5 space-y-2.5"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
              >
                <h4 className="m-0 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  2. 频道绑定与 wakeFrom 白名单
                </h4>
                <div className="space-y-2">
                  {parsed.channels.map((ch) => (
                    <div
                      key={`${ch.id}-${ch.type}`}
                      className="rounded-md p-2.5 space-y-1.5 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <PlatformBadge platform={ch.type} />
                          <span className="font-mono-tech font-medium" style={{ color: 'var(--text-primary)' }}>
                            {ch.id}
                          </span>
                          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {ch.type === 'terminal'
                              ? '本地终端通道（无需密钥）'
                              : ch.secretsMasked ?? `secrets/${ch.type}-${config.botId}.env [secret]`}
                          </span>
                        </div>
                        <span
                          className="text-[11px] font-medium"
                          style={{ color: ch.connected ? 'var(--status-working)' : 'var(--status-error)' }}
                        >
                          {ch.connected ? '已连接' : '未连接'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span style={{ color: 'var(--text-secondary)' }}>wakeFrom:</span>
                        {ch.wakeFrom && ch.wakeFrom.length > 0 ? (
                          ch.wakeFrom.map((addr) => (
                            <span
                              key={addr}
                              className="font-mono-tech rounded px-1.5 py-0.5"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                border: '1px solid var(--border-default)',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {addr}
                            </span>
                          ))
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>未设限制（接收频道内全部事件）</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section
                className="rounded-lg p-3.5 space-y-2"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
              >
                <h4 className="m-0 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  3. 屏幕环境（screen / vnc）与故障代发（outage）
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono-tech">
                  <div
                    className="rounded p-2.5 space-y-1"
                    style={{ backgroundColor: 'var(--bg-surface-subtle)', border: '1px solid var(--border-subtle)' }}
                  >
                    <div className="font-sans text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      screen &amp; vnc
                    </div>
                    {parsed.screen || parsed.vnc ? (
                      <>
                        {parsed.screen &&
                          Object.entries(parsed.screen).map(([k, v]) => (
                            <div key={k} className="text-[11px]">
                              {k}={v}
                            </div>
                          ))}
                        {parsed.vnc && (
                          <div className="text-[11px]">
                            vnc.port={parsed.vnc.port} · {parsed.vnc.passwordFileMasked}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="font-sans text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        未配置独立虚拟桌面（沿用 Gateway 默认环境）
                      </div>
                    )}
                  </div>

                  <div
                    className="rounded p-2.5 space-y-1"
                    style={{ backgroundColor: 'var(--bg-surface-subtle)', border: '1px solid var(--border-subtle)' }}
                  >
                    <div className="font-sans text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      outage 故障代发提示
                    </div>
                    {parsed.outage &&
                      Object.entries(parsed.outage).map(([k, v]) => (
                        <div key={k} className="font-sans text-[11px]" style={{ color: 'var(--text-primary)' }}>
                          <code className="font-mono-tech">{k}</code>: {v}
                        </div>
                      ))}
                  </div>
                </div>
              </section>

              <section
                className="rounded-lg p-3.5 space-y-2"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
              >
                <h4 className="m-0 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  4. 运行时参数（settings）
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono-tech text-[11px]">
                  {[
                    ['debounceMs', `${parsed.settings.debounceMs}ms`],
                    ['debounceMaxMs', `${parsed.settings.debounceMaxMs}ms`],
                    ['judgeThreshold', String(parsed.settings.judgeThreshold)],
                    ['judgeContextMessages', String(parsed.settings.judgeContextMessages)],
                    ['maxChildren', String(parsed.settings.maxChildren)],
                    ['autoMemory', String(parsed.settings.autoMemory)],
                    ['memoryExtraction', String(parsed.settings.memoryExtraction)],
                    ['memoryTidy', String(parsed.settings.memoryTidy)],
                    ['compaction.background', String(parsed.settings.compaction.backgroundTokens ?? '-')],
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      className="rounded px-2.5 py-1.5"
                      style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
                    >
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{k}</div>
                      <div className="font-medium" style={{ color: 'var(--text-primary)' }}>{v}</div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {activeFile === 'AGENTS.md' && renderMarkdownReadonly('AGENTS.md', config.agentsMd)}

      {activeFile === 'responsibilities.md' && (
        <div className="space-y-3">
          <div
            className="rounded-lg px-3.5 py-2 flex items-center gap-2 text-xs"
            style={{
              backgroundColor: 'var(--accent-subtle)',
              color: 'var(--accent-primary)',
            }}
          >
            <ShieldCheck size={14} className="shrink-0" />
            <span>{judgeExplanation}</span>
          </div>
          {renderMarkdownReadonly('responsibilities.md', config.responsibilitiesMd)}
        </div>
      )}

      {activeFile === 'notes.md' &&
        renderMarkdownReadonly('notes.md', config.notesMd, `${config.notesMd.length} 字符`)}

      {activeFile === 'MEMORY.md' && (
        <div className="space-y-3">
          <section
            className="rounded-lg overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
          >
            <div
              className="px-3.5 py-2 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                borderBottom: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Bot 私有记忆索引（scope: bot · {botMemories.length} 条）
            </div>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr
                  className="text-left text-[11px]"
                  style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-subtle)' }}
                >
                  <th className="py-1.5 px-3 font-medium">标题 / 文件</th>
                  <th className="py-1.5 px-2 font-medium">摘要</th>
                  <th className="py-1.5 px-3 font-medium whitespace-nowrap">过期日</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {botMemories.map((m) => (
                  <tr key={m.fileName} style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="font-medium" style={{ color: 'var(--text-primary)' }}>{m.title}</div>
                      <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>{m.fileName}</div>
                    </td>
                    <td className="py-2 px-2" style={{ color: 'var(--text-secondary)' }}>{m.summary}</td>
                    <td className="py-2 px-3 font-mono-tech whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                      {m.expires ?? '长期'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section
            className="rounded-lg overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
          >
            <div
              className="px-3.5 py-2 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                borderBottom: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              主机共享记忆索引（~/.pots/memory/MEMORY.md · scope: shared · {sharedMemories.length} 条）
            </div>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr
                  className="text-left text-[11px]"
                  style={{ color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-subtle)' }}
                >
                  <th className="py-1.5 px-3 font-medium">标题 / 文件</th>
                  <th className="py-1.5 px-2 font-medium">摘要</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {sharedMemories.map((m) => (
                  <tr key={m.fileName} style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <div className="font-medium" style={{ color: 'var(--text-primary)' }}>{m.title}</div>
                      <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>{m.fileName}</div>
                    </td>
                    <td className="py-2 px-2" style={{ color: 'var(--text-secondary)' }}>{m.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {renderMarkdownReadonly('memory/MEMORY.md 原始预览', config.rawMemoryMd)}
        </div>
      )}
    </div>
  );
}
