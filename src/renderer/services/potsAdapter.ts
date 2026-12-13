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

function requireNativeApi(): PotsHostAdapter {
  const api = typeof window !== 'undefined' ? window.potsApi : undefined;
  if (!api) {
    throw new Error('[ERR_IPC_UNAVAILABLE] Electron IPC bridge window.potsApi is unavailable');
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

    return () => {
      document.removeEventListener('visibilitychange', emitIfChanged);
      window.removeEventListener('focus', emitIfChanged);
      window.removeEventListener('blur', emitIfChanged);
    };
  }
}

export const potsAdapter: PotsHostAdapter = new IpcPotsHostAdapter();
