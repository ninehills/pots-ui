import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToastContainer } from './components/common/ToastContainer';
import { BotDetailWorkspace } from './components/detail/BotDetailWorkspace';
import { ChannelOverviewPanel } from './components/detail/ChannelOverviewPanel';
import { TokensAnalyticsTab } from './components/detail/TokensAnalyticsTab';
import { LeftSidebar } from './components/layout/LeftSidebar';
import { TopBar } from './components/layout/TopBar';
import { ConfirmModal } from './components/modals/ConfirmModal';
import { HostManagerModal } from './components/modals/HostManagerModal';
import { EmptyClusterGuide } from './components/topology/EmptyClusterGuide';
import { TopologyCanvas } from './components/topology/TopologyCanvas';
import { useWindowActivity } from './hooks/useWindowActivity';
import { potsAdapter } from './services/potsAdapter';
import type {
  AppRuntimeConfig,
  Bot,
  BotDetailBundle,
  BotRuntimeStatus,
  Channel,
  ChannelOverviewBundle,
  DetailTabKey,
  Host,
  InterBotMessage,
  MessageFilterIntent,
  PrimaryViewMode,
  SshCandidateHost,
  SshConnectionInput,
  SubagentFocusIntent,
  ThemeMode,
  ToastMessage,
  TokenUsageMetric,
  TopologyEdge,
  TopologyFilters,
  TraceFocusIntent,
  TraceReturnContext,
  WindowActivityState,
} from './types/pots';
import { formatErrorMessage, getBotStatusMeta } from './utils/format';
import { buildHostScanToast } from './utils/hostCollection';

interface RefreshClusterOptions {
  readonly includeGlobalTokens?: boolean;
  readonly includeRuntimeConfig?: boolean;
  readonly includeSshCandidates?: boolean;
  readonly waitForInFlight?: boolean;
}

const FOREGROUND_RESUME_MIN_GAP_MS = 1_500;
const LOCAL_MUTATION_EVENT_ECHO_WINDOW_MS = 500;

type PendingConfirmAction =
  | { readonly kind: 'restart-bot'; readonly botId: string }
  | { readonly kind: 'restart-gateway'; readonly hostId: string }
  | { readonly kind: 'remove-host'; readonly hostId: string }
  | null;

const INITIAL_FILTERS: TopologyFilters = {
  hostId: 'all',
  channelPlatform: 'all',
  status: 'all',
  showChannelEdges: true,
  showInterBotEdges: true,
  hideZeroTrafficEdges: false,
};

function readInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem('pots-ui-theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [viewMode, setViewMode] = useState<PrimaryViewMode>('topology');
  const [viewportWidth, setViewportWidth] = useState<number>(() => window.innerWidth);

  const [runtimeConfig, setRuntimeConfig] = useState<AppRuntimeConfig | null>(null);
  const [initialLoaded, setInitialLoaded] = useState(false);

  const [hosts, setHosts] = useState<readonly Host[]>([]);
  const [bots, setBots] = useState<readonly Bot[]>([]);
  const [channels, setChannels] = useState<readonly Channel[]>([]);
  const [edges, setEdges] = useState<readonly TopologyEdge[]>([]);
  const [allInterBotMessages, setAllInterBotMessages] = useState<readonly InterBotMessage[]>([]);
  const [globalTokenUsage, setGlobalTokenUsage] = useState<TokenUsageMetric>({
    hourly24h: [],
    daily7d: [],
    daily30d: [],
    byModel: [],
  });
  const [sshCandidates, setSshCandidates] = useState<readonly SshCandidateHost[]>([]);

  const intentSeqRef = useRef(0);
  const nextIntentSeq = useCallback(() => {
    intentSeqRef.current += 1;
    return intentSeqRef.current;
  }, []);

  const [filters, setFilters] = useState<TopologyFilters>(INITIAL_FILTERS);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTabKey>('live');
  const [detailFullWidth, setDetailFullWidth] = useState(false);
  const [traceFocusIntent, setTraceFocusIntent] = useState<TraceFocusIntent | null>(null);
  const [traceReturnContext, setTraceReturnContext] = useState<TraceReturnContext | null>(null);
  const [subagentFocusIntent, setSubagentFocusIntent] = useState<SubagentFocusIntent | null>(null);
  const [subagentCameFromLive, setSubagentCameFromLive] = useState(false);
  const [messageFilterIntent, setMessageFilterIntent] = useState<MessageFilterIntent | null>(null);

  const [botDetail, setBotDetail] = useState<BotDetailBundle | null>(null);
  const [channelOverview, setChannelOverview] = useState<ChannelOverviewBundle | null>(null);

  const [sidebarManualCollapsed, setSidebarManualCollapsed] = useState<boolean | null>(null);
  const [hostManagerOpen, setHostManagerOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmAction>(null);
  const [scanningHostIds, setScanningHostIds] = useState<ReadonlySet<string>>(new Set());
  const [restartingGatewayHostIds, setRestartingGatewayHostIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [fitTrigger, setFitTrigger] = useState(0);
  const [toasts, setToasts] = useState<readonly ToastMessage[]>([]);

  const refreshInFlightRef = useRef(false);
  const refreshInFlightPromiseRef = useRef<Promise<void> | null>(null);
  const localMutationInFlightCountRef = useRef(0);
  const lastLocalMutationCompletedAtRef = useRef(0);
  const initialLoadedRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const windowActivity = useWindowActivity();
  const windowActivityRef = useRef<WindowActivityState>(windowActivity);
  windowActivityRef.current = windowActivity;
  const prevWindowActivityRef = useRef<WindowActivityState>(windowActivity);
  const viewModeRef = useRef<PrimaryViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const activeDetailTabRef = useRef<DetailTabKey>(activeDetailTab);
  activeDetailTabRef.current = activeDetailTab;
  const hostManagerOpenRef = useRef<boolean>(hostManagerOpen);
  hostManagerOpenRef.current = hostManagerOpen;
  const selectedBotIdRef = useRef<string | null>(null);
  selectedBotIdRef.current = selectedBotId;
  const selectedChannelIdRef = useRef<string | null>(null);
  selectedChannelIdRef.current = selectedChannelId;

  const pushToast = useCallback(
    (tone: ToastMessage['tone'], title: string, description?: string) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, tone, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const refreshCluster = useCallback(
    async (silent = false, options?: RefreshClusterOptions) => {
      while (refreshInFlightRef.current) {
        if (!options?.waitForInFlight) return;
        const pending = refreshInFlightPromiseRef.current;
        if (!pending) return;
        await pending;
      }

      refreshInFlightRef.current = true;
      const run = (async () => {
        const isFullRefresh = !silent || !initialLoadedRef.current;
        const includeRuntimeConfig = options?.includeRuntimeConfig ?? isFullRefresh;
        const needsTokensForActiveView =
          viewModeRef.current === 'global-tokens' ||
          (selectedBotIdRef.current !== null && activeDetailTabRef.current === 'tokens');
        const includeGlobalTokens =
          options?.includeGlobalTokens ?? (isFullRefresh || needsTokensForActiveView);
        const includeSshCandidates =
          options?.includeSshCandidates ?? (isFullRefresh || hostManagerOpenRef.current);

        try {
          const [cfg, snapshot, globalTokens, interBot, candidates] = await Promise.all([
            includeRuntimeConfig ? potsAdapter.getRuntimeConfig() : Promise.resolve(null),
            potsAdapter.getClusterSnapshot(),
            includeGlobalTokens ? potsAdapter.getGlobalTokensMetric() : Promise.resolve(null),
            potsAdapter.getAllInterBotMessages(),
            includeSshCandidates ? potsAdapter.getSshCandidates() : Promise.resolve(null),
          ]);
          if (cfg !== null) {
            setRuntimeConfig(cfg);
          }
          setHosts(snapshot.hosts);
          setBots(snapshot.bots);
          setChannels(snapshot.channels);
          setEdges(snapshot.edges);
          if (globalTokens !== null) {
            setGlobalTokenUsage(globalTokens);
          }
          setAllInterBotMessages(interBot);
          if (candidates !== null) {
            setSshCandidates(candidates);
          }
          initialLoadedRef.current = true;
          setInitialLoaded(true);
          lastRefreshAtRef.current = Date.now();

          const currentBotId = selectedBotIdRef.current;
          if (currentBotId && snapshot.bots.some((b) => b.id === currentBotId)) {
            try {
              const updatedDetail = await potsAdapter.getBotDetail(currentBotId);
              if (selectedBotIdRef.current === currentBotId) {
                setBotDetail(updatedDetail);
              }
            } catch {
              // Keep last valid detail on transient refresh error
            }
          }

          const currentChannelId = selectedChannelIdRef.current;
          if (currentChannelId && snapshot.channels.some((c) => c.id === currentChannelId)) {
            try {
              const updatedOverview = await potsAdapter.getChannelOverview(currentChannelId);
              if (selectedChannelIdRef.current === currentChannelId) {
                setChannelOverview(updatedOverview);
              }
            } catch {
              // Keep last valid overview on transient refresh error
            }
          }
        } catch (err: unknown) {
          if (!silent) {
            pushToast('error', '集群数据刷新失败', formatErrorMessage(err));
          }
        } finally {
          refreshInFlightRef.current = false;
          refreshInFlightPromiseRef.current = null;
        }
      })();

      refreshInFlightPromiseRef.current = run;
      await run;
    },
    [pushToast],
  );

  // Suppress redundant full refreshes echoed by main-process EVENT_CLUSTER_UPDATED
  // during and immediately after a renderer-initiated mutation.
  const runClusterMutation = useCallback(
    async <T,>(
      mutation: () => Promise<T>,
      options?: { readonly refreshOnError?: boolean },
    ): Promise<T> => {
      localMutationInFlightCountRef.current += 1;
      try {
        const result = await mutation();
        await refreshCluster(false, { waitForInFlight: true });
        lastLocalMutationCompletedAtRef.current = Date.now();
        return result;
      } catch (err: unknown) {
        if (options?.refreshOnError) {
          await refreshCluster(true, { waitForInFlight: true });
          lastLocalMutationCompletedAtRef.current = Date.now();
        }
        throw err;
      } finally {
        localMutationInFlightCountRef.current = Math.max(
          0,
          localMutationInFlightCountRef.current - 1,
        );
      }
    },
    [refreshCluster],
  );

  useEffect(() => {
    void refreshCluster(false, {
      includeRuntimeConfig: true,
      includeGlobalTokens: true,
      includeSshCandidates: true,
    });
  }, [refreshCluster]);

  useEffect(() => {
    const unsubscribe = potsAdapter.onClusterUpdated?.(() => {
      if (windowActivityRef.current === 'hidden') return;
      if (refreshInFlightRef.current || localMutationInFlightCountRef.current > 0) return;
      if (Date.now() - lastLocalMutationCompletedAtRef.current < LOCAL_MUTATION_EVENT_ECHO_WINDOW_MS) {
        return;
      }
      void refreshCluster(true);
    });
    return () => {
      unsubscribe?.();
    };
  }, [refreshCluster]);

  useEffect(() => {
    const prev = prevWindowActivityRef.current;
    prevWindowActivityRef.current = windowActivity;

    if (
      windowActivity === 'active' &&
      (prev === 'hidden' || prev === 'unfocused') &&
      Date.now() - lastRefreshAtRef.current >= FOREGROUND_RESUME_MIN_GAP_MS
    ) {
      void refreshCluster(true);
    }

    if (windowActivity === 'hidden') {
      return;
    }

    const baseIntervalMs = Math.max(2_000, runtimeConfig?.pollIntervalMs ?? 5_000);
    const intervalMs =
      windowActivity === 'active' ? baseIntervalMs : Math.max(30_000, baseIntervalMs * 6);

    const timer = window.setInterval(() => {
      void refreshCluster(true);
    }, intervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [refreshCluster, runtimeConfig?.pollIntervalMs, windowActivity]);

  const needsGlobalTokensView =
    viewMode === 'global-tokens' || (selectedBotId !== null && activeDetailTab === 'tokens');

  useEffect(() => {
    if (!initialLoaded || !needsGlobalTokensView) return;
    let cancelled = false;
    void potsAdapter
      .getGlobalTokensMetric()
      .then((metric) => {
        if (!cancelled) {
          setGlobalTokenUsage(metric);
        }
      })
      .catch(() => {
        // Keep previous metric on transient view-switch fetch failure
      });
    return () => {
      cancelled = true;
    };
  }, [initialLoaded, needsGlobalTokensView]);

  useEffect(() => {
    if (!initialLoaded || !hostManagerOpen) return;
    let cancelled = false;
    void potsAdapter
      .getSshCandidates()
      .then((candidates) => {
        if (!cancelled) {
          setSshCandidates(candidates);
        }
      })
      .catch(() => {
        // Keep previous candidates on transient modal-open fetch failure
      });
    return () => {
      cancelled = true;
    };
  }, [initialLoaded, hostManagerOpen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', theme);
    }
    try {
      localStorage.setItem('pots-ui-theme', theme);
    } catch {
      // Storage may be unavailable in restricted sandboxes
    }
  }, [theme]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!selectedBotId) {
      setBotDetail(null);
      return;
    }
    let cancelled = false;
    void potsAdapter
      .getBotDetail(selectedBotId)
      .then((bundle) => {
        if (!cancelled) setBotDetail(bundle);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          pushToast('error', '读取 Bot 详情失败', formatErrorMessage(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBotId, pushToast]);

  useEffect(() => {
    if (!selectedChannelId) {
      setChannelOverview(null);
      return;
    }
    let cancelled = false;
    void potsAdapter
      .getChannelOverview(selectedChannelId)
      .then((overview) => {
        if (!cancelled) setChannelOverview(overview);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          pushToast('error', '读取频道概览失败', formatErrorMessage(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedChannelId, pushToast]);

  const hasRightPanel = Boolean(selectedBotId || selectedChannelId);
  const isCompactDesktop = viewportWidth < 1400;

  const sidebarCollapsed = useMemo(() => {
    if (sidebarManualCollapsed !== null) return sidebarManualCollapsed;
    if (isCompactDesktop && hasRightPanel) return true;
    return false;
  }, [sidebarManualCollapsed, isCompactDesktop, hasRightPanel]);

  const sidebarWidthPx = isCompactDesktop ? 220 : hasRightPanel ? 200 : 240;
  const effectiveSidebarWidthPx = sidebarCollapsed ? 48 : sidebarWidthPx;
  const detailWidthPx = isCompactDesktop ? 560 : 640;
  const toastLayoutMode =
    viewMode === 'topology' && !hasRightPanel ? 'topology-full' : 'panel-active';

  const selectedBot = useMemo(
    () => (selectedBotId ? bots.find((b) => b.id === selectedBotId) ?? null : null),
    [bots, selectedBotId],
  );

  const selectedBotHost = useMemo(
    () => (selectedBot ? hosts.find((h) => h.id === selectedBot.hostId) ?? null : null),
    [hosts, selectedBot],
  );

  const hasConfiguredSshHost = useMemo(
    () => hosts.some((h) => h.connectionMode === 'ssh'),
    [hosts],
  );

  const showEmptyGuide =
    initialLoaded &&
    bots.length === 0 &&
    !hasConfiguredSshHost;

  const handleConsumeTraceFocusIntent = useCallback((seq: number) => {
    setTraceFocusIntent((prev) => (prev && prev.intentSeq === seq ? null : prev));
  }, []);

  const handleConsumeSubagentFocusIntent = useCallback((seq: number) => {
    setSubagentFocusIntent((prev) => (prev && prev.intentSeq === seq ? null : prev));
  }, []);

  const handleConsumeMessageFilterIntent = useCallback((seq: number) => {
    setMessageFilterIntent((prev) => (prev && prev.intentSeq === seq ? null : prev));
  }, []);

  const handleChangeDetailTab = useCallback((nextTab: DetailTabKey) => {
    setActiveDetailTab(nextTab);
    if (nextTab !== 'history') {
      setTraceReturnContext(null);
      setTraceFocusIntent(null);
      setSubagentFocusIntent(null);
      setSubagentCameFromLive(false);
    }
  }, []);

  const handleSelectBot = useCallback((botId: string) => {
    setViewMode('topology');
    setSelectedChannelId(null);
    setSelectedBotId(botId);
    setTraceFocusIntent(null);
    setTraceReturnContext(null);
    setSubagentFocusIntent(null);
    setSubagentCameFromLive(false);
    setMessageFilterIntent(null);
    setSidebarManualCollapsed(null);
    setFitTrigger((n) => n + 1);
  }, []);

  const handleSelectChannel = useCallback((channelId: string) => {
    setViewMode('topology');
    setSelectedBotId(null);
    setDetailFullWidth(false);
    setSelectedChannelId(channelId);
    setTraceFocusIntent(null);
    setTraceReturnContext(null);
    setSubagentFocusIntent(null);
    setSubagentCameFromLive(false);
    setMessageFilterIntent(null);
    setSidebarManualCollapsed(null);
    setFitTrigger((n) => n + 1);
  }, []);

  const handleOpenBotChannelMessages = useCallback(
    (botId: string, channel: Channel) => {
      setViewMode('topology');
      setSelectedChannelId(null);
      setSelectedBotId(botId);
      setActiveDetailTab('messages');
      setTraceFocusIntent(null);
      setTraceReturnContext(null);
      setSubagentFocusIntent(null);
      setSubagentCameFromLive(false);
      setMessageFilterIntent({
        intentSeq: nextIntentSeq(),
        subTab: 'channel',
        channelPlatform: channel.platform,
        channelEndpointId: channel.id,
        placeAddress: channel.placeAddress,
      });
      setSidebarManualCollapsed(null);
      setFitTrigger((n) => n + 1);
    },
    [nextIntentSeq],
  );

  const handleSelectEdge = useCallback(
    (edge: TopologyEdge) => {
      setViewMode('topology');
      setSelectedChannelId(null);
      setSelectedBotId(edge.targetId);
      setActiveDetailTab('messages');
      setTraceFocusIntent(null);
      setTraceReturnContext(null);
      setSubagentFocusIntent(null);
      setSubagentCameFromLive(false);
      if (edge.kind === 'bot-to-bot') {
        setMessageFilterIntent({
          intentSeq: nextIntentSeq(),
          subTab: 'interbot',
          peerBotId: edge.sourceId,
        });
      } else {
        const endpoint = channels.find((c) => c.id === edge.sourceId);
        setMessageFilterIntent({
          intentSeq: nextIntentSeq(),
          subTab: 'channel',
          channelPlatform: edge.channelPlatform ?? endpoint?.platform,
          channelEndpointId: endpoint?.id,
          placeAddress: endpoint?.placeAddress,
        });
      }
      setSidebarManualCollapsed(null);
      setFitTrigger((n) => n + 1);
    },
    [channels, nextIntentSeq],
  );

  const handleClearSelection = useCallback(() => {
    setSelectedBotId(null);
    setSelectedChannelId(null);
    setDetailFullWidth(false);
    setTraceFocusIntent(null);
    setTraceReturnContext(null);
    setSubagentFocusIntent(null);
    setSubagentCameFromLive(false);
    setMessageFilterIntent(null);
    setFitTrigger((n) => n + 1);
  }, []);

  const handleUpdateLocalPotsHomes = useCallback(
    async (homes: readonly string[]) => {
      try {
        await runClusterMutation(() => potsAdapter.updateRuntimeConfig({ localPotsHomes: homes }));
        setFitTrigger((n) => n + 1);
        pushToast(
          'success',
          '本地 $POTS_HOME 路径已更新',
          `已重新扫描 ${homes.length} 个本地目录并同步拓扑状态`,
        );
      } catch (err: unknown) {
        pushToast('error', '更新本地路径失败', formatErrorMessage(err));
      }
    },
    [pushToast, runClusterMutation],
  );

  const handleChangeFilters = useCallback(
    (next: TopologyFilters) => {
      const dimensionChanged =
        next.hostId !== filters.hostId ||
        next.channelPlatform !== filters.channelPlatform ||
        next.status !== filters.status;
      setFilters(next);
      if (dimensionChanged) {
        if (selectedBotId || selectedChannelId) {
          setSelectedBotId(null);
          setSelectedChannelId(null);
          setDetailFullWidth(false);
          setTraceFocusIntent(null);
          setTraceReturnContext(null);
          setSubagentFocusIntent(null);
          setSubagentCameFromLive(false);
          setMessageFilterIntent(null);
        }
        setFitTrigger((n) => n + 1);
      }
    },
    [filters.channelPlatform, filters.hostId, filters.status, selectedBotId, selectedChannelId],
  );

  const handleChangeStatusFilter = useCallback(
    (status: BotRuntimeStatus | 'all') => {
      handleChangeFilters({ ...filters, status });
    },
    [filters, handleChangeFilters],
  );

  const handleToggleTopBarStatus = useCallback(
    (status: BotRuntimeStatus) => {
      const nextStatus: BotRuntimeStatus | 'all' = filters.status === status ? 'all' : status;
      setViewMode('topology');
      handleChangeFilters({ ...filters, status: nextStatus });
    },
    [filters, handleChangeFilters],
  );

  const handleJumpToTrace = useCallback(
    (
      traceId: string,
      sourceContext?: {
        readonly sourceTab: 'live' | 'messages';
        readonly sourceSubTab?: 'interbot' | 'channel';
        readonly ownerBotId?: string;
      },
    ) => {
      if (selectedBot) {
        setTraceReturnContext({
          sourceBotId: selectedBot.id,
          sourceBotName: selectedBot.name,
          sourceTab:
            sourceContext?.sourceTab ?? (activeDetailTab === 'messages' ? 'messages' : 'live'),
          sourceSubTab: sourceContext?.sourceSubTab,
        });
      }
      const resolvedOwnerBotId =
        sourceContext?.ownerBotId ??
        allInterBotMessages.find((msg) => msg.traceId === traceId)?.traceOwnerBotId;
      if (
        resolvedOwnerBotId &&
        bots.some((b) => b.id === resolvedOwnerBotId) &&
        resolvedOwnerBotId !== selectedBotId
      ) {
        setSelectedChannelId(null);
        setSelectedBotId(resolvedOwnerBotId);
        setFitTrigger((n) => n + 1);
      }
      setActiveDetailTab('history');
      setTraceFocusIntent({ intentSeq: nextIntentSeq(), traceId });
    },
    [activeDetailTab, allInterBotMessages, bots, nextIntentSeq, selectedBot, selectedBotId],
  );

  const handleInspectSubagent = useCallback(
    (childId: string) => {
      setSubagentCameFromLive(true);
      setActiveDetailTab('history');
      setSubagentFocusIntent({
        intentSeq: nextIntentSeq(),
        childId,
        sourceTab: 'live',
      });
    },
    [nextIntentSeq],
  );

  const handleReturnFromSubagentToLive = useCallback(() => {
    setSubagentCameFromLive(false);
    setSubagentFocusIntent(null);
    setActiveDetailTab('live');
  }, []);

  const handleReturnFromTrace = useCallback(() => {
    if (!traceReturnContext) return;
    const { sourceBotId, sourceTab, sourceSubTab } = traceReturnContext;
    setTraceReturnContext(null);
    setTraceFocusIntent(null);
    setSelectedChannelId(null);
    setSelectedBotId(sourceBotId);
    setActiveDetailTab(sourceTab);
    if (sourceTab === 'messages' && sourceSubTab) {
      setMessageFilterIntent({ intentSeq: nextIntentSeq(), subTab: sourceSubTab });
    }
    setFitTrigger((n) => n + 1);
  }, [nextIntentSeq, traceReturnContext]);

  const handleScanHost = useCallback(
    async (hostId?: string) => {
      const scanKey = hostId ?? 'local';
      if (scanningHostIds.has(scanKey)) return;
      setScanningHostIds((prev) => new Set(prev).add(scanKey));
      try {
        const result = await runClusterMutation(() => potsAdapter.scanLocalPots(hostId));
        const toast = buildHostScanToast(result.host, result.scannedBots);
        pushToast(toast.tone, toast.title, toast.description);
      } catch (err: unknown) {
        pushToast('error', '扫描主机失败', formatErrorMessage(err));
      } finally {
        setScanningHostIds((prev) => {
          const next = new Set(prev);
          next.delete(scanKey);
          return next;
        });
      }
    },
    [pushToast, runClusterMutation, scanningHostIds],
  );

  const handleConfirmAction = useCallback(async () => {
    const action = pendingConfirm;
    setPendingConfirm(null);
    if (!action) return;

    if (action.kind === 'restart-bot') {
      const target = bots.find((b) => b.id === action.botId);
      if (!target) return;
      setBots((prev) =>
        prev.map((b) => (b.id === action.botId ? { ...b, status: 'restarting' } : b)),
      );
      try {
        const updated = await runClusterMutation(() => potsAdapter.restartBot(action.botId), {
          refreshOnError: true,
        });
        pushToast(
          'success',
          `${updated.name} 已完成重启`,
          updated.hasDefinitionError
            ? 'control.sock 响应正常，Gateway 仍沿用上一份有效定义运行'
            : 'control.sock 响应正常，已恢复在线状态',
        );
      } catch (err: unknown) {
        pushToast('error', `重启 Bot 失败：${target.name}`, formatErrorMessage(err));
      }
      return;
    }

    if (action.kind === 'restart-gateway') {
      const host = hosts.find((h) => h.id === action.hostId);
      if (!host) return;
      setRestartingGatewayHostIds((prev) => new Set(prev).add(action.hostId));
      setBots((prev) =>
        prev.map((b) => (b.hostId === action.hostId ? { ...b, status: 'restarting' } : b)),
      );
      try {
        const { host: updatedHost, updatedBots } = await runClusterMutation(
          () => potsAdapter.restartHostGateway(action.hostId),
          { refreshOnError: true },
        );
        pushToast(
          'success',
          `${updatedHost.alias} Gateway 重启完成`,
          `新 PID ${updatedHost.gateway.pid ?? '-'}，下属 ${updatedBots.length} 个 Bot 已恢复响应`,
        );
      } catch (err: unknown) {
        pushToast('error', `重启 Gateway 失败：${host.alias}`, formatErrorMessage(err));
      } finally {
        setRestartingGatewayHostIds((prev) => {
          const next = new Set(prev);
          next.delete(action.hostId);
          return next;
        });
      }
      return;
    }

    if (action.kind === 'remove-host') {
      const host = hosts.find((h) => h.id === action.hostId);
      if (!host) return;
      try {
        if (selectedBot && selectedBot.hostId === action.hostId) {
          handleClearSelection();
        }
        await runClusterMutation(() => potsAdapter.removeSshHost(action.hostId));
        setFitTrigger((n) => n + 1);
        pushToast('info', `已移除远端主机 ${host.alias}`, '相关 Bot 节点与拓扑连线已同步卸载');
      } catch (err: unknown) {
        pushToast('error', `移除主机失败：${host.alias}`, formatErrorMessage(err));
      }
    }
  }, [bots, handleClearSelection, hosts, pendingConfirm, pushToast, runClusterMutation, selectedBot]);

  const handleAddSshHost = useCallback(
    async (input: SshConnectionInput) => {
      const { host, addedBots } = await runClusterMutation(() => potsAdapter.addSshHost(input));
      setViewMode('topology');
      setFitTrigger((n) => n + 1);
      pushToast(
        'success',
        `已接入远端主机 ${host.alias}`,
        `同步发现 ${addedBots.length} 个 Bot (${addedBots.map((b) => b.name).join(', ')})，已更新拓扑画布`,
      );
    },
    [pushToast, runClusterMutation],
  );

  const confirmModalSpec = useMemo(() => {
    if (!pendingConfirm) return null;
    if (pendingConfirm.kind === 'restart-bot') {
      const bot = bots.find((b) => b.id === pendingConfirm.botId);
      const host = hosts.find((h) => h.id === bot?.hostId);
      if (!bot) return null;
      const statusLabel = getBotStatusMeta(bot.status).label;
      return {
        title: `确认重启 Bot：${host?.alias ?? bot.hostId} / ${bot.id}`,
        description:
          '重启将关闭当前 Bot 的渠道连接与运行中工具进程，随后由主机 Gateway 重新拉起并按 bot.sqlite 中的 pi-durable 日志恢复未竟状态。',
        snapshotLines: [
          `当前状态: ${statusLabel}${bot.statusReason ? `（${bot.statusReason}）` : ''}`,
          `活跃子 Agent 数: ${bot.activeChildrenCount}`,
          `待触发定时器数: ${bot.pendingTimersCount}`,
          `模型: ${bot.model} (Page #${bot.context.pageIndex})`,
        ],
        confirmLabel: '确认重启',
        tone: 'warning' as const,
      };
    }

    if (pendingConfirm.kind === 'restart-gateway') {
      const host = hosts.find((h) => h.id === pendingConfirm.hostId);
      if (!host) return null;
      const count = bots.filter((b) => b.hostId === host.id).length;
      return {
        title: `确认重启主机 Gateway：${host.alias}`,
        description: `将在 ${host.alias} 重启 Pots Gateway，该主机下全部 ${count} 个 Bot 将短暂断开并由 Gateway 自动重连。`,
        snapshotLines: [
          `当前 PID: ${host.gateway.pid ?? '-'} · Pots v${host.gateway.version}`,
          `服务管理器: ${host.gateway.serviceKind}`,
          `目录: ${host.potsHome}`,
        ],
        confirmLabel: '确认重启 Gateway',
        tone: 'warning' as const,
      };
    }

    const host = hosts.find((h) => h.id === pendingConfirm.hostId);
    if (!host) return null;
    const count = bots.filter((b) => b.hostId === host.id).length;
    return {
      title: `确认移除 SSH 远端主机：${host.alias}`,
      description:
        '移除仅取消本地控制台对该远端主机的只读观测连接，不会停止远端服务器上的 Gateway 或 Bot 进程。',
      snapshotLines: [
        `SSH 连接: ${host.sshConfig?.user}@${host.sshConfig?.host}:${host.sshConfig?.port}`,
        `将从拓扑卸载: ${count} 个 Bot 节点及其连线`,
      ],
      confirmLabel: '确认移除',
      tone: 'danger' as const,
    };
  }, [bots, hosts, pendingConfirm]);

  return (
    <div className="w-full h-full flex flex-col overflow-hidden">
      <TopBar
        hosts={hosts}
        bots={bots}
        viewMode={viewMode}
        theme={theme}
        activeStatusFilter={filters.status}
        onChangeViewMode={setViewMode}
        onSelectStatusFilter={handleToggleTopBarStatus}
        onOpenHostManager={() => setHostManagerOpen(true)}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      />

      <main className="flex-1 min-h-0 flex overflow-hidden">
        <LeftSidebar
          hosts={hosts}
          bots={bots}
          selectedBotId={selectedBotId}
          viewMode={viewMode}
          statusFilter={filters.status}
          collapsed={sidebarCollapsed}
          widthPx={sidebarWidthPx}
          onToggleCollapse={() => setSidebarManualCollapsed(!sidebarCollapsed)}
          onSelectBot={handleSelectBot}
          onChangeStatusFilter={handleChangeStatusFilter}
        />

        {viewMode === 'global-tokens' ? (
          <div
            className="flex-1 min-w-0 h-full overflow-y-auto p-5 pb-16"
            style={{ backgroundColor: 'var(--bg-app)' }}
          >
            <div className="max-w-[1280px] mx-auto space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h1 className="m-0 text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                    全局集群 Tokens 消耗与 Prompt Cache 效率看板
                  </h1>
                  <p className="m-0 mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                    汇总 {hosts.length} 台主机、{bots.length} 个 Bot 的输入/缓存/输出分项与模型成本分布
                  </p>
                </div>
              </div>
              <TokensAnalyticsTab
                scope="global"
                globalMetric={globalTokenUsage}
                hosts={hosts}
                bots={bots}
                allowScopeSwitch={false}
                compactLayout={false}
                onSelectBotFromGlobal={(botId) => {
                  setDetailFullWidth(false);
                  setActiveDetailTab('tokens');
                  handleSelectBot(botId);
                }}
              />
            </div>
          </div>
        ) : showEmptyGuide ? (
          <EmptyClusterGuide
            probedHomes={runtimeConfig?.effectiveLocalHomes ?? []}
            scanning={scanningHostIds.size > 0}
            onRescanLocal={() => void handleScanHost()}
            onOpenHostManager={() => setHostManagerOpen(true)}
          />
        ) : (
          <div className="flex-1 min-w-0 h-full flex overflow-hidden">
            {!(selectedBot && detailFullWidth) && (
              <TopologyCanvas
                hosts={hosts}
                bots={bots}
                channels={channels}
                edges={edges}
                theme={theme}
                windowActivity={windowActivity}
                hasRightPanel={hasRightPanel}
                selectedBotId={selectedBotId}
                selectedChannelId={selectedChannelId}
                filters={filters}
                scanningHostIds={scanningHostIds}
                restartingGatewayHostIds={restartingGatewayHostIds}
                fitTrigger={fitTrigger}
                onChangeFilters={handleChangeFilters}
                onSelectBot={handleSelectBot}
                onSelectChannel={handleSelectChannel}
                onSelectEdge={handleSelectEdge}
                onClearSelection={handleClearSelection}
                onRequestRestartBot={(botId) => setPendingConfirm({ kind: 'restart-bot', botId })}
                onScanHost={(hostId) => void handleScanHost(hostId)}
                onRequestRestartGateway={(hostId) =>
                  setPendingConfirm({ kind: 'restart-gateway', hostId })
                }
              />
            )}

            {selectedBot && selectedBotHost && (
              <BotDetailWorkspace
                bot={selectedBot}
                host={selectedBotHost}
                detail={botDetail}
                allHosts={hosts}
                allBots={bots}
                allInterBotMessages={allInterBotMessages}
                globalTokenUsage={globalTokenUsage}
                windowActivity={windowActivity}
                activeTab={activeDetailTab}
                fullWidth={detailFullWidth}
                widthPx={detailWidthPx}
                traceFocusIntent={traceFocusIntent}
                traceReturnContext={traceReturnContext}
                subagentFocusIntent={subagentFocusIntent}
                subagentCameFromLive={subagentCameFromLive}
                messageFilterIntent={messageFilterIntent}
                onChangeTab={handleChangeDetailTab}
                onToggleFullWidth={() => {
                  setDetailFullWidth((v) => !v);
                  setFitTrigger((n) => n + 1);
                }}
                onClose={handleClearSelection}
                onRequestRestartBot={(botId) => setPendingConfirm({ kind: 'restart-bot', botId })}
                onJumpToTrace={handleJumpToTrace}
                onInspectSubagent={handleInspectSubagent}
                onReturnFromTrace={handleReturnFromTrace}
                onReturnFromSubagentToLive={handleReturnFromSubagentToLive}
                onConsumeTraceFocusIntent={handleConsumeTraceFocusIntent}
                onConsumeSubagentFocusIntent={handleConsumeSubagentFocusIntent}
                onConsumeMessageFilterIntent={handleConsumeMessageFilterIntent}
                onSelectBot={handleSelectBot}
              />
            )}

            {selectedChannelId && !selectedBot && (
              <ChannelOverviewPanel
                overview={channelOverview}
                widthPx={detailWidthPx}
                onSelectBot={handleSelectBot}
                onSelectChannel={handleSelectChannel}
                onOpenBotChannelMessages={handleOpenBotChannelMessages}
                onClose={handleClearSelection}
              />
            )}
          </div>
        )}
      </main>

      <HostManagerModal
        open={hostManagerOpen}
        hosts={hosts}
        bots={bots}
        sshCandidates={sshCandidates}
        runtimeConfig={runtimeConfig}
        scanningHostIds={scanningHostIds}
        restartingGatewayHostIds={restartingGatewayHostIds}
        onClose={() => setHostManagerOpen(false)}
        onUpdateLocalPotsHomes={handleUpdateLocalPotsHomes}
        onScanHost={(hostId) => void handleScanHost(hostId)}
        onRequestRestartGateway={(hostId) => setPendingConfirm({ kind: 'restart-gateway', hostId })}
        onRequestRemoveHost={(hostId) => setPendingConfirm({ kind: 'remove-host', hostId })}
        onTestSshConnection={(input) => potsAdapter.testSshConnection(input)}
        onAddSshHost={handleAddSshHost}
      />

      <ConfirmModal
        open={Boolean(confirmModalSpec)}
        title={confirmModalSpec?.title ?? ''}
        description={confirmModalSpec?.description ?? ''}
        snapshotLines={confirmModalSpec?.snapshotLines}
        confirmLabel={confirmModalSpec?.confirmLabel ?? '确认'}
        tone={confirmModalSpec?.tone}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => setPendingConfirm(null)}
      />

      <ToastContainer
        toasts={toasts}
        layoutMode={toastLayoutMode}
        sidebarOffsetPx={effectiveSidebarWidthPx}
        onDismiss={dismissToast}
      />
    </div>
  );
}

export default App;
