export type { ClusterUpdatedEvent, PotsHostAdapter } from './types/pots.js';

export const POTS_IPC_CHANNELS = {
  RUNTIME_GET_CONFIG: 'pots:runtime:get-config',
  RUNTIME_UPDATE_CONFIG: 'pots:runtime:update-config',
  CLUSTER_GET_SNAPSHOT: 'pots:cluster:get-snapshot',
  CLUSTER_GET_INTERBOT_MESSAGES: 'pots:cluster:get-interbot-messages',
  CLUSTER_GET_GLOBAL_TOKENS: 'pots:cluster:get-global-tokens',
  CHANNEL_GET_OVERVIEW: 'pots:channel:get-overview',
  BOT_GET_DETAIL: 'pots:bot:get-detail',
  BOT_GET_CONVERSATION_PAGE: 'pots:bot:get-conversation-page',
  BOT_GET_TRACE_PAGE: 'pots:bot:get-trace-page',
  BOT_GET_SUBAGENT_TREE: 'pots:bot:get-subagent-tree',
  BOT_GET_SUBAGENT_SESSION: 'pots:bot:get-subagent-session',
  HOST_SCAN_LOCAL: 'pots:host:scan-local',
  SSH_GET_CANDIDATES: 'pots:ssh:get-candidates',
  SSH_TEST_CONNECTION: 'pots:ssh:test-connection',
  SSH_ADD_HOST: 'pots:ssh:add-host',
  SSH_REMOVE_HOST: 'pots:ssh:remove-host',
  OPS_RESTART_BOT: 'pots:ops:restart-bot',
  OPS_RESTART_GATEWAY: 'pots:ops:restart-gateway',
  WINDOW_GET_ACTIVITY: 'pots:window:get-activity',
  EVENT_CLUSTER_UPDATED: 'pots:event:cluster-updated',
  EVENT_WINDOW_ACTIVITY: 'pots:event:window-activity',
} as const;

export type PotsIpcChannel = (typeof POTS_IPC_CHANNELS)[keyof typeof POTS_IPC_CHANNELS];

export type PotsIpcErrorCode =
  | 'ERR_NOT_FOUND'
  | 'ERR_INVALID_INPUT'
  | 'ERR_IPC_UNAVAILABLE'
  | 'ERR_UNAUTHORIZED'
  | 'ERR_READ_ONLY'
  | 'ERR_SQLITE_BUSY'
  | 'ERR_SQLITE_CORRUPT'
  | 'ERR_SSH_AUTH'
  | 'ERR_SSH_TIMEOUT'
  | 'ERR_SSH_REMOTE_NODE'
  | 'ERR_SSH_EXEC'
  | 'ERR_POTS_HOME_MISSING'
  | 'ERR_GATEWAY_NOT_RUNNING'
  | 'ERR_OPS_TIMEOUT'
  | 'ERR_PROTECTED_PRODUCTION_HOME';

const IPC_ERROR_CODE_SET: ReadonlySet<string> = new Set<PotsIpcErrorCode>([
  'ERR_NOT_FOUND',
  'ERR_INVALID_INPUT',
  'ERR_IPC_UNAVAILABLE',
  'ERR_UNAUTHORIZED',
  'ERR_READ_ONLY',
  'ERR_SQLITE_BUSY',
  'ERR_SQLITE_CORRUPT',
  'ERR_SSH_AUTH',
  'ERR_SSH_TIMEOUT',
  'ERR_SSH_REMOTE_NODE',
  'ERR_SSH_EXEC',
  'ERR_POTS_HOME_MISSING',
  'ERR_GATEWAY_NOT_RUNNING',
  'ERR_OPS_TIMEOUT',
  'ERR_PROTECTED_PRODUCTION_HOME',
]);

const IPC_ERROR_PREFIX_PATTERN = /\[(ERR_[A-Z_]+)\]/;

export class PotsIpcError extends Error {
  readonly code: PotsIpcErrorCode;

  constructor(code: PotsIpcErrorCode, message: string) {
    super(formatIpcErrorMessage(code, message));
    this.name = 'PotsIpcError';
    this.code = code;
  }
}

export function formatIpcErrorMessage(code: PotsIpcErrorCode, message: string): string {
  return `[${code}] ${message}`;
}

export function createIpcError(code: PotsIpcErrorCode, message: string): PotsIpcError {
  return new PotsIpcError(code, message);
}

export function isPotsIpcErrorCode(value: string): value is PotsIpcErrorCode {
  return IPC_ERROR_CODE_SET.has(value);
}

export function extractIpcErrorCode(error: unknown): PotsIpcErrorCode | undefined {
  if (error instanceof PotsIpcError) {
    return error.code;
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = IPC_ERROR_PREFIX_PATTERN.exec(message);
  if (!match) {
    return undefined;
  }
  const candidate = match[1];
  return isPotsIpcErrorCode(candidate) ? candidate : undefined;
}
