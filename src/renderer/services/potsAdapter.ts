import {
  createIpcError,
  isPotsIpcErrorCode,
  type PotsIpcErrorCode,
} from '../../shared/ipcChannels';
import { redactText } from '../../shared/redact';
import type {
  AppRuntimeConfig,
  AppRuntimeConfigPatch,
  Bot,
  BotDetailBundle,
  ChannelOverviewBundle,
  ClusterUpdatedEvent,
  ConversationPageDetail,
  ConversationPageQuery,
  GlobalClusterSnapshot,
  Host,
  InterBotMessage,
  PotsHostAdapter,
  PotsRuntimeKind,
  ServerAuthSessionStatus,
  SshCandidateHost,
  SshConnectionInput,
  SshTestResult,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  TokenUsageMetric,
  TopologyEdge,
  TracePageQuery,
  TracePageResult,
  WindowActivitySnapshot,
  WindowActivityState,
} from '../types/pots';

export type { PotsHostAdapter } from '../types/pots';

interface HttpRequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  readonly notifyOnUnauthorized?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isClusterEventReason(value: unknown): value is ClusterUpdatedEvent['reason'] {
  return value === 'poll' || value === 'scan' || value === 'ops' || value === 'config';
}

function parseClusterUpdatedEvent(raw: unknown): ClusterUpdatedEvent | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  if (!isClusterEventReason(raw.reason)) return null;
  return {
    updatedAt: raw.updatedAt,
    reason: raw.reason,
  };
}

function parseServerAuthSessionStatus(raw: unknown): ServerAuthSessionStatus {
  if (
    !isRecord(raw) ||
    typeof raw.authRequired !== 'boolean' ||
    typeof raw.authenticated !== 'boolean' ||
    typeof raw.readOnly !== 'boolean'
  ) {
    throw createIpcError('ERR_IPC_UNAVAILABLE', '服务端返回的鉴权会话格式无效');
  }
  return {
    authRequired: raw.authRequired,
    authenticated: raw.authenticated,
    readOnly: raw.readOnly,
  };
}

function stripLeadingErrorCode(message: string, code: PotsIpcErrorCode): string {
  const prefix = `[${code}]`;
  if (!message.startsWith(prefix)) {
    return message;
  }
  return message.slice(prefix.length).trim();
}

function fallbackErrorCodeForStatus(status: number): PotsIpcErrorCode {
  if (status === 400) return 'ERR_INVALID_INPUT';
  if (status === 401) return 'ERR_UNAUTHORIZED';
  if (status === 403) return 'ERR_READ_ONLY';
  if (status === 404) return 'ERR_NOT_FOUND';
  if (status === 409) return 'ERR_SQLITE_BUSY';
  if (status === 504) return 'ERR_OPS_TIMEOUT';
  return 'ERR_IPC_UNAVAILABLE';
}

function buildQueryString(
  params: Readonly<Record<string, string | number | undefined>>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

function deriveBrowserWindowActivity(): WindowActivitySnapshot {
  const isVisible = typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';
  const isFocused = typeof document === 'undefined' ? true : document.hasFocus();
  const state: WindowActivityState = !isVisible ? 'hidden' : isFocused ? 'active' : 'unfocused';
  return {
    state,
    isVisible,
    isMinimized: false,
    isFocused,
    updatedAt: Date.now(),
  };
}

function subscribeBrowserWindowActivity(
  listener: (snapshot: WindowActivitySnapshot) => void,
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => undefined;
  }

  let lastState: WindowActivityState | null = null;
  const emitIfChanged = () => {
    const snapshot = deriveBrowserWindowActivity();
    if (snapshot.state === lastState) return;
    lastState = snapshot.state;
    listener(snapshot);
  };

  document.addEventListener('visibilitychange', emitIfChanged);
  window.addEventListener('focus', emitIfChanged);
  window.addEventListener('blur', emitIfChanged);
  window.addEventListener('pageshow', emitIfChanged);
  window.addEventListener('pagehide', emitIfChanged);

  return () => {
    document.removeEventListener('visibilitychange', emitIfChanged);
    window.removeEventListener('focus', emitIfChanged);
    window.removeEventListener('blur', emitIfChanged);
    window.removeEventListener('pageshow', emitIfChanged);
    window.removeEventListener('pagehide', emitIfChanged);
  };
}

export function isElectronRuntime(): boolean {
  return typeof window !== 'undefined' && window.potsApi !== undefined;
}

export function getRuntimeKind(): PotsRuntimeKind {
  return isElectronRuntime() ? 'electron' : 'server';
}

function requireNativeApi(): PotsHostAdapter {
  const api = typeof window !== 'undefined' ? window.potsApi : undefined;
  if (!api) {
    throw createIpcError('ERR_IPC_UNAVAILABLE', 'Electron IPC bridge window.potsApi is unavailable');
  }
  return api;
}

export class IpcPotsHostAdapter implements PotsHostAdapter {
  getRuntimeConfig(): Promise<AppRuntimeConfig> {
    return requireNativeApi().getRuntimeConfig();
  }

  updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig> {
    return requireNativeApi().updateRuntimeConfig(patch);
  }

  getClusterSnapshot(): Promise<GlobalClusterSnapshot> {
    return requireNativeApi().getClusterSnapshot();
  }

  getBotDetail(botId: string): Promise<BotDetailBundle> {
    return requireNativeApi().getBotDetail(botId);
  }

  getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail> {
    return requireNativeApi().getConversationPageDetail(botId, query);
  }

  getBotTracePage(botId: string, query?: TracePageQuery): Promise<TracePageResult> {
    return requireNativeApi().getBotTracePage(botId, query);
  }

  getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]> {
    return requireNativeApi().getSubagentTree(botId, filter);
  }

  getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail> {
    return requireNativeApi().getSubagentSessionDetail(botId, childId);
  }

  getAllInterBotMessages(): Promise<readonly InterBotMessage[]> {
    return requireNativeApi().getAllInterBotMessages();
  }

  getChannelOverview(channelId: string): Promise<ChannelOverviewBundle> {
    return requireNativeApi().getChannelOverview(channelId);
  }

  getGlobalTokensMetric(): Promise<TokenUsageMetric> {
    return requireNativeApi().getGlobalTokensMetric();
  }

  getSshCandidates(): Promise<readonly SshCandidateHost[]> {
    return requireNativeApi().getSshCandidates();
  }

  scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }> {
    return requireNativeApi().scanLocalPots(hostId);
  }

  testSshConnection(input: SshConnectionInput): Promise<SshTestResult> {
    return requireNativeApi().testSshConnection(input);
  }

  addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }> {
    return requireNativeApi().addSshHost(input);
  }

  removeSshHost(hostId: string): Promise<void> {
    return requireNativeApi().removeSshHost(hostId);
  }

  restartBot(botId: string): Promise<Bot> {
    return requireNativeApi().restartBot(botId);
  }

  restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }> {
    return requireNativeApi().restartHostGateway(hostId);
  }

  onClusterUpdated(listener: (event: ClusterUpdatedEvent) => void): () => void {
    const api = typeof window !== 'undefined' ? window.potsApi : undefined;
    return api?.onClusterUpdated ? api.onClusterUpdated(listener) : () => undefined;
  }

  getWindowActivity(): Promise<WindowActivitySnapshot> {
    const api = typeof window !== 'undefined' ? window.potsApi : undefined;
    if (api?.getWindowActivity) {
      return api.getWindowActivity();
    }
    return Promise.resolve(deriveBrowserWindowActivity());
  }

  onWindowActivityChanged(listener: (snapshot: WindowActivitySnapshot) => void): () => void {
    const api = typeof window !== 'undefined' ? window.potsApi : undefined;
    if (api?.onWindowActivityChanged) {
      return api.onWindowActivityChanged(listener);
    }
    return subscribeBrowserWindowActivity(listener);
  }
}

export class HttpPotsHostAdapter implements PotsHostAdapter {
  private readonly clusterListeners = new Set<(event: ClusterUpdatedEvent) => void>();
  private readonly unauthorizedListeners = new Set<() => void>();
  private eventSource: EventSource | null = null;
  private sseVisibilityHandler: (() => void) | null = null;
  private authProbeInFlight = false;

  onUnauthorized(listener: () => void): () => void {
    this.unauthorizedListeners.add(listener);
    return () => {
      this.unauthorizedListeners.delete(listener);
    };
  }

  private emitUnauthorized(): void {
    this.closeEventSource();
    for (const listener of this.unauthorizedListeners) {
      listener();
    }
  }

  private closeEventSource(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  private async probeSessionAfterSseError(): Promise<void> {
    if (this.authProbeInFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.authProbeInFlight = true;
    try {
      const session = await this.getAuthSession();
      if (session.authRequired && !session.authenticated) {
        this.emitUnauthorized();
      }
    } catch {
      return;
    } finally {
      this.authProbeInFlight = false;
    }
  }

  private syncEventSource(): void {
    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (this.clusterListeners.size === 0 || isHidden || typeof EventSource === 'undefined') {
      this.closeEventSource();
      return;
    }
    if (this.eventSource && this.eventSource.readyState !== EventSource.CLOSED) {
      return;
    }
    const source = new EventSource('/api/events');
    source.addEventListener('cluster-updated', (rawEvent) => {
      if (!(rawEvent instanceof MessageEvent) || typeof rawEvent.data !== 'string') return;
      try {
        const parsed: unknown = JSON.parse(rawEvent.data);
        const event = parseClusterUpdatedEvent(parsed);
        if (!event) return;
        for (const listener of this.clusterListeners) {
          listener(event);
        }
      } catch {
        return;
      }
    });
    source.addEventListener('error', () => {
      void this.probeSessionAfterSseError();
    });
    this.eventSource = source;
  }

  private async requestJson<T>(path: string, options?: HttpRequestOptions): Promise<T> {
    const method = options?.method ?? 'GET';
    const notifyOnUnauthorized = options?.notifyOnUnauthorized ?? true;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const fetchInit: RequestInit = {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
    };

    // RFC 4.3.1: Cookie-authenticated mutation routes require application/json Content-Type.
    if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
      headers['Content-Type'] = 'application/json';
      if (method !== 'DELETE') {
        fetchInit.body = JSON.stringify(options?.body ?? {});
      }
    }

    let response: Response;
    try {
      response = await fetch(path, fetchInit);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : '无法连接到 pots-ui 服务端';
      throw createIpcError('ERR_IPC_UNAVAILABLE', redactText(detail));
    }

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    if (response.ok && isRecord(parsed) && parsed.ok === true && 'data' in parsed) {
      return parsed.data as T;
    }

    let errorCode: PotsIpcErrorCode = fallbackErrorCodeForStatus(response.status);
    let errorDetail = `服务端请求失败（HTTP ${response.status}）`;

    if (isRecord(parsed) && parsed.ok === false && isRecord(parsed.error)) {
      if (typeof parsed.error.code === 'string' && isPotsIpcErrorCode(parsed.error.code)) {
        errorCode = parsed.error.code;
      }
      if (typeof parsed.error.message === 'string' && parsed.error.message.trim().length > 0) {
        errorDetail = stripLeadingErrorCode(parsed.error.message.trim(), errorCode);
      }
    }

    if ((response.status === 401 || errorCode === 'ERR_UNAUTHORIZED') && notifyOnUnauthorized) {
      this.emitUnauthorized();
    }

    throw createIpcError(errorCode, redactText(errorDetail));
  }

  async getAuthSession(): Promise<ServerAuthSessionStatus> {
    const data = await this.requestJson<unknown>('/api/auth/session', {
      method: 'GET',
      notifyOnUnauthorized: false,
    });
    return parseServerAuthSessionStatus(data);
  }

  async login(token: string): Promise<ServerAuthSessionStatus> {
    const data = await this.requestJson<unknown>('/api/auth/login', {
      method: 'POST',
      body: { token },
      notifyOnUnauthorized: false,
    });
    return parseServerAuthSessionStatus(data);
  }

  async logout(): Promise<ServerAuthSessionStatus> {
    this.closeEventSource();
    const data = await this.requestJson<unknown>('/api/auth/logout', {
      method: 'POST',
      body: {},
      notifyOnUnauthorized: false,
    });
    return parseServerAuthSessionStatus(data);
  }

  getRuntimeConfig(): Promise<AppRuntimeConfig> {
    return this.requestJson<AppRuntimeConfig>('/api/runtime/config');
  }

  updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig> {
    return this.requestJson<AppRuntimeConfig>('/api/runtime/config', {
      method: 'PATCH',
      body: patch,
    });
  }

  getClusterSnapshot(): Promise<GlobalClusterSnapshot> {
    return this.requestJson<GlobalClusterSnapshot>('/api/cluster/snapshot');
  }

  getBotDetail(botId: string): Promise<BotDetailBundle> {
    return this.requestJson<BotDetailBundle>(`/api/bots/${encodeURIComponent(botId)}/detail`);
  }

  getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail> {
    const qs = query
      ? buildQueryString({
          conversationId: query.conversationId,
          pageIndex: query.pageIndex,
          filterKind: query.filterKind,
          searchQuery: query.searchQuery,
          limit: query.limit,
          cursor: query.cursor,
        })
      : '';
    return this.requestJson<ConversationPageDetail>(
      `/api/bots/${encodeURIComponent(botId)}/conversation-page${qs}`,
    );
  }

  getBotTracePage(botId: string, query?: TracePageQuery): Promise<TracePageResult> {
    const qs = query
      ? buildQueryString({
          page: query.page,
          pageSize: query.pageSize,
          reason: query.reason,
          status: query.status,
          searchQuery: query.searchQuery,
          focusTraceId: query.focusTraceId,
        })
      : '';
    return this.requestJson<TracePageResult>(
      `/api/bots/${encodeURIComponent(botId)}/trace-page${qs}`,
    );
  }

  getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]> {
    const qs = filter
      ? buildQueryString({
          scope: filter.scope,
          searchQuery: filter.searchQuery,
        })
      : '';
    return this.requestJson<readonly SubagentTaskNode[]>(
      `/api/bots/${encodeURIComponent(botId)}/subagent-tree${qs}`,
    );
  }

  getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail> {
    return this.requestJson<SubagentSessionDetail>(
      `/api/bots/${encodeURIComponent(botId)}/subagents/${encodeURIComponent(childId)}`,
    );
  }

  getAllInterBotMessages(): Promise<readonly InterBotMessage[]> {
    return this.requestJson<readonly InterBotMessage[]>('/api/cluster/interbot-messages');
  }

  getChannelOverview(channelId: string): Promise<ChannelOverviewBundle> {
    return this.requestJson<ChannelOverviewBundle>(
      `/api/channels/${encodeURIComponent(channelId)}/overview`,
    );
  }

  getGlobalTokensMetric(): Promise<TokenUsageMetric> {
    return this.requestJson<TokenUsageMetric>('/api/cluster/global-tokens');
  }

  getSshCandidates(): Promise<readonly SshCandidateHost[]> {
    return this.requestJson<readonly SshCandidateHost[]>('/api/ssh/candidates');
  }

  scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }> {
    return this.requestJson<{ readonly host: Host; readonly scannedBots: number }>(
      '/api/hosts/scan-local',
      {
        method: 'POST',
        body: hostId !== undefined ? { hostId } : {},
      },
    );
  }

  testSshConnection(input: SshConnectionInput): Promise<SshTestResult> {
    return this.requestJson<SshTestResult>('/api/ssh/test-connection', {
      method: 'POST',
      body: input,
    });
  }

  addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }> {
    return this.requestJson<{
      readonly host: Host;
      readonly addedBots: readonly Bot[];
      readonly addedEdges: readonly TopologyEdge[];
    }>('/api/ssh/hosts', {
      method: 'POST',
      body: input,
    });
  }

  async removeSshHost(hostId: string): Promise<void> {
    await this.requestJson<null>(`/api/ssh/hosts/${encodeURIComponent(hostId)}`, {
      method: 'DELETE',
    });
  }

  restartBot(botId: string): Promise<Bot> {
    return this.requestJson<Bot>(`/api/ops/bots/${encodeURIComponent(botId)}/restart`, {
      method: 'POST',
      body: {},
    });
  }

  restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }> {
    return this.requestJson<{
      readonly host: Host;
      readonly updatedBots: readonly Bot[];
    }>(`/api/ops/hosts/${encodeURIComponent(hostId)}/restart-gateway`, {
      method: 'POST',
      body: {},
    });
  }

  onClusterUpdated(listener: (event: ClusterUpdatedEvent) => void): () => void {
    this.clusterListeners.add(listener);
    if (!this.sseVisibilityHandler && typeof document !== 'undefined') {
      const handler = () => {
        this.syncEventSource();
      };
      this.sseVisibilityHandler = handler;
      document.addEventListener('visibilitychange', handler);
    }
    this.syncEventSource();

    return () => {
      this.clusterListeners.delete(listener);
      if (this.clusterListeners.size === 0) {
        if (this.sseVisibilityHandler && typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', this.sseVisibilityHandler);
          this.sseVisibilityHandler = null;
        }
        this.closeEventSource();
      }
    };
  }

  getWindowActivity(): Promise<WindowActivitySnapshot> {
    return Promise.resolve(deriveBrowserWindowActivity());
  }

  onWindowActivityChanged(listener: (snapshot: WindowActivitySnapshot) => void): () => void {
    return subscribeBrowserWindowActivity(listener);
  }
}

const httpPotsAdapter: HttpPotsHostAdapter | null = isElectronRuntime()
  ? null
  : new HttpPotsHostAdapter();

export const potsAdapter: PotsHostAdapter = httpPotsAdapter ?? new IpcPotsHostAdapter();

export async function getServerAuthSession(): Promise<ServerAuthSessionStatus> {
  if (!httpPotsAdapter) {
    return {
      authRequired: false,
      authenticated: true,
      readOnly: false,
    };
  }
  return httpPotsAdapter.getAuthSession();
}

export async function loginServerSession(token: string): Promise<ServerAuthSessionStatus> {
  if (!httpPotsAdapter) {
    return {
      authRequired: false,
      authenticated: true,
      readOnly: false,
    };
  }
  return httpPotsAdapter.login(token);
}

export async function logoutServerSession(): Promise<ServerAuthSessionStatus> {
  if (!httpPotsAdapter) {
    return {
      authRequired: false,
      authenticated: true,
      readOnly: false,
    };
  }
  return httpPotsAdapter.logout();
}

export function onServerUnauthorized(listener: () => void): () => void {
  if (!httpPotsAdapter) {
    return () => undefined;
  }
  return httpPotsAdapter.onUnauthorized(listener);
}
