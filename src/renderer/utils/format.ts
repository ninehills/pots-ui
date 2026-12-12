import type {
  BotRuntimeStatus,
  ChannelPlatform,
  CostSource,
  SubagentStatus,
  SubmissionUiStatus,
  WakeDecision,
} from '../types/pots';

export function formatTokensCompact(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2)}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return String(value);
}

export function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value === 0) {
    return '$0.00';
  }
  const abs = Math.abs(value);
  if (abs < 0.0001) {
    return value < 0 ? '-<$0.0001' : '<$0.0001';
  }
  if (abs < 0.01) {
    return `$${value.toFixed(4)}`;
  }
  return `$${value.toFixed(2)}`;
}

export function formatPercent(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatTimeHms(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTimeShort(timestamp: number): string {
  const date = new Date(timestamp);
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${mo}-${dd} ${hh}:${mm}`;
}

export function formatDateTimeFull(timestamp: number): string {
  const date = new Date(timestamp);
  const yyyy = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${hh}:${mm}:${ss}`;
}

export function formatDurationMs(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 1000) {
    return `${Math.round(safeMs)}ms`;
  }
  const sec = safeMs / 1000;
  if (sec < 60) {
    return `${sec.toFixed(sec >= 10 ? 0 : 1)}s`;
  }
  const totalSec = Math.round(sec);
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin >= 60) {
    const hours = Math.floor(totalMin / 60);
    const remMin = totalMin % 60;
    return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
  }
  return remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
}

export function formatCountdown(dueAt: number, nowMs = Date.now()): string {
  const diff = dueAt - nowMs;
  if (diff <= 0) {
    return '即将触发';
  }
  return `in ${formatDurationMs(diff)}`;
}

export function formatRelativePast(timestamp: number, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - timestamp);
  if (diff < 60_000) {
    return `${Math.max(1, Math.round(diff / 1000))}s 前`;
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)}m 前`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)}h 前`;
  }
  return `${Math.floor(diff / 86_400_000)}d 前`;
}

export function formatEdgeAgeShort(lastMessageAt: number | null, nowMs = Date.now()): string {
  if (lastMessageAt === null || !Number.isFinite(lastMessageAt) || lastMessageAt <= 0) {
    return '无消息';
  }
  const diff = Math.max(0, nowMs - lastMessageAt);
  if (diff < 60_000) {
    return '<1m ago';
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)}m ago`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)}h ago`;
  }
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

export function getCostSourceMeta(costSource?: CostSource): {
  readonly label: string;
  readonly detail: string;
  readonly colorVar: string;
  readonly bgVar: string;
} | null {
  switch (costSource) {
    case 'native':
      return {
        label: '原生账单',
        detail: '直接采用日志记录的原生美元账单',
        colorVar: 'var(--status-working)',
        bgVar: 'var(--status-working-bg)',
      };
    case 'models_dev':
      return {
        label: 'Models.dev',
        detail: '基于 Models.dev 原厂目录缓存单价折算的等效成本',
        colorVar: 'var(--accent-primary)',
        bgVar: 'var(--accent-subtle)',
      };
    case 'fallback':
      return {
        label: '离线兜底',
        detail: '基于内置原厂离线兜底单价表折算的等效成本',
        colorVar: 'var(--text-secondary)',
        bgVar: 'var(--bg-surface-subtle)',
      };
    case 'local_free':
      return {
        label: '本地免费',
        detail: '本地推理引擎，无外部 API 计费',
        colorVar: 'var(--status-idle)',
        bgVar: 'var(--status-idle-bg)',
      };
    case 'unknown':
      return {
        label: '定价未知',
        detail: '未匹配到目录或兜底单价，成本暂计为 $0.00',
        colorVar: 'var(--status-waiting)',
        bgVar: 'var(--status-waiting-bg)',
      };
    case undefined:
      return null;
    default: {
      const exhaustive: never = costSource;
      return exhaustive;
    }
  }
}

export function getBotStatusMeta(status: BotRuntimeStatus): {
  readonly label: string;
  readonly colorVar: string;
  readonly bgVar: string;
} {
  switch (status) {
    case 'working':
      return { label: '运行中', colorVar: 'var(--status-working)', bgVar: 'var(--status-working-bg)' };
    case 'waiting':
      return { label: '等待中', colorVar: 'var(--status-waiting)', bgVar: 'var(--status-waiting-bg)' };
    case 'idle':
      return { label: '休眠', colorVar: 'var(--status-idle)', bgVar: 'var(--status-idle-bg)' };
    case 'error':
      return { label: '异常', colorVar: 'var(--status-error)', bgVar: 'var(--status-error-bg)' };
    case 'offline':
      return { label: '离线', colorVar: 'var(--status-offline)', bgVar: 'var(--status-offline-bg)' };
    case 'restarting':
      return { label: '重启中', colorVar: 'var(--status-restarting)', bgVar: 'var(--status-restarting-bg)' };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function getPlatformMeta(platform: ChannelPlatform): {
  readonly label: string;
  readonly shortCode: string;
  readonly maxCharsHint: string;
} {
  switch (platform) {
    case 'discord':
      return { label: 'Discord', shortCode: 'DC', maxCharsHint: '单条上限 2,000 字符' };
    case 'slack':
      return { label: 'Slack', shortCode: 'SL', maxCharsHint: '单条上限 12,000 字符' };
    case 'feishu':
      return { label: 'Feishu', shortCode: 'FS', maxCharsHint: '单条上限 30 KB' };
    case 'telegram':
      return { label: 'Telegram', shortCode: 'TG', maxCharsHint: '单条上限 32,768 字符' };
    case 'wechat':
      return { label: 'WeChat', shortCode: 'WX', maxCharsHint: '单条上限 16 KB' };
    case 'email':
      return { label: 'Email', shortCode: 'EM', maxCharsHint: 'IMAP / SMTP 邮件会话' };
    case 'teams':
      return { label: 'Teams', shortCode: 'TM', maxCharsHint: '单条上限 28 KB' };
    case 'whatsapp':
      return { label: 'WhatsApp', shortCode: 'WA', maxCharsHint: '单条上限 4,096 字符' };
    case 'terminal':
      return { label: 'Terminal', shortCode: 'TT', maxCharsHint: '本地终端会话' };
    default: {
      const exhaustive: never = platform;
      return exhaustive;
    }
  }
}

export function getWakeDecisionMeta(decision: WakeDecision): {
  readonly label: string;
  readonly colorVar: string;
  readonly bgVar: string;
  readonly italic?: boolean;
} {
  switch (decision) {
    case 'mention':
      return { label: 'mention 立即唤醒', colorVar: 'var(--status-working)', bgVar: 'var(--status-working-bg)' };
    case 'dm':
      return { label: 'dm 私聊唤醒', colorVar: 'var(--status-working)', bgVar: 'var(--status-working-bg)' };
    case 'relevant':
      return { label: 'relevant Judge 唤醒', colorVar: 'var(--accent-primary)', bgVar: 'var(--accent-subtle)' };
    case 'heard':
      return { label: 'heard 无 Judge 直通', colorVar: 'var(--accent-primary)', bgVar: 'var(--accent-subtle)' };
    case 'interaction':
      return { label: 'interaction 交互唤醒', colorVar: 'var(--accent-primary)', bgVar: 'var(--accent-subtle)' };
    case 'steer':
      return { label: 'steer 运行中追单', colorVar: 'var(--status-waiting)', bgVar: 'var(--status-waiting-bg)' };
    case 'judge_no':
      return { label: 'judge_no 静默记录', colorVar: 'var(--status-idle)', bgVar: 'var(--status-idle-bg)' };
    case 'log':
      return { label: 'log 仅归档日志', colorVar: 'var(--status-idle)', bgVar: 'var(--status-idle-bg)' };
    case 'unlisted':
      return { label: 'unlisted 非白名单略去正文', colorVar: 'var(--text-muted)', bgVar: 'var(--bg-surface-subtle)', italic: true };
    case 'self':
      return { label: 'self 自身发送', colorVar: 'var(--edge-mention-active)', bgVar: 'var(--edge-mention-bg)' };
    case null:
      return { label: 'pending 待判定', colorVar: 'var(--status-waiting)', bgVar: 'var(--status-waiting-bg)' };
    default: {
      const exhaustive: never = decision;
      return exhaustive;
    }
  }
}

export function getJudgeShortLabel(judge: string): string {
  if (judge === 'off') return 'off';
  if (judge === 'main') return 'main';
  if (judge.includes('gemini-decision-1')) return 'gd-1';
  if (judge.includes('jev')) return 'jev';
  const parts = judge.split('/');
  const tail = parts[parts.length - 1] ?? judge;
  return tail.length > 10 ? tail.slice(0, 10) : tail;
}

export function getContextUsageMetrics(usedTokens: number, windowTokens: number): {
  readonly ratio: number;
  readonly percentRounded: number;
  readonly barColor: string;
} {
  const ratio = windowTokens > 0 ? Math.min(1, usedTokens / windowTokens) : 0;
  const percentRounded = Math.round(ratio * 1000) / 10;
  const barColor =
    percentRounded >= 90
      ? 'var(--status-error)'
      : percentRounded >= 75
        ? 'var(--status-waiting)'
        : 'var(--accent-primary)';
  return { ratio, percentRounded, barColor };
}

export function getSubagentStatusMeta(status: SubagentStatus): {
  readonly label: string;
  readonly colorVar: string;
  readonly bgVar: string;
  readonly active: boolean;
} {
  switch (status) {
    case 'running':
      return {
        label: '运行中',
        colorVar: 'var(--status-working)',
        bgVar: 'var(--status-working-bg)',
        active: true,
      };
    case 'waiting':
      return {
        label: '等待下级',
        colorVar: 'var(--status-waiting)',
        bgVar: 'var(--status-waiting-bg)',
        active: true,
      };
    case 'sleeping':
      return {
        label: '退避休眠',
        colorVar: 'var(--status-restarting)',
        bgVar: 'var(--status-restarting-bg)',
        active: true,
      };
    case 'completed':
      return {
        label: '已完成',
        colorVar: 'var(--status-working)',
        bgVar: 'var(--status-working-bg)',
        active: false,
      };
    case 'failed':
      return {
        label: '失败',
        colorVar: 'var(--status-error)',
        bgVar: 'var(--status-error-bg)',
        active: false,
      };
    case 'aborted':
      return {
        label: '已中止',
        colorVar: 'var(--status-waiting)',
        bgVar: 'var(--status-waiting-bg)',
        active: false,
      };
    case 'stopped':
      return {
        label: '已停止',
        colorVar: 'var(--status-idle)',
        bgVar: 'var(--status-idle-bg)',
        active: false,
      };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function getSubmissionUiStatusMeta(status: SubmissionUiStatus): {
  readonly label: string;
  readonly colorVar: string;
  readonly bgVar: string;
} {
  switch (status) {
    case 'queued':
      return { label: 'queued', colorVar: 'var(--status-waiting)', bgVar: 'var(--status-waiting-bg)' };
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

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
