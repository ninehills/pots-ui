import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { extractIpcErrorCode } from '../shared/ipcChannels';
import { redactText } from '../shared/redact';
import { StartupGateOverlay } from './components/common/StartupGateOverlay';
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
import {
  getServerAuthSession,
  isElectronRuntime,
  loginServerSession,
  logoutServerSession,
  onServerUnauthorized,
  potsAdapter,
} from './services/potsAdapter';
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
  StartupGateState,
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
const STARTUP_BOOTSTRAP_TIMEOUT_MS = 20_000;
const STARTUP_TOTAL_STEPS = 5;

const EMPTY_GLOBAL_TOKEN_USAGE: TokenUsageMetric = {
  hourly24h: [],
  daily7d: [],
  daily30d: [],
  byModel: [],
};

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
  const [startupGate, setStartupGate] = useState<StartupGateState>(() => ({
    kind: 'bootstrapping',
    attempt: 1,
    startedAt: Date.now(),
    stage: isElectronRuntime() ? 'loading-config' : 'probing-session',
    completedSteps: 0,
    totalSteps: STARTUP_TOTAL_STEPS,
  }));

  const [hosts, setHosts] = useState<readonly Host[]>([]);
  const [bots, setBots] = useState<readonly Bot[]>([]);
  const [channels, setChannels] = useState<readonly Channel[]>([]);
  const [edges, setEdges] = useState<readonly TopologyEdge[]>([]);
  const [allInterBotMessages, setAllInterBotMessages] = useState<readonly InterBotMessage[]>([]);
  const [globalTokenUsage, setGlobalTokenUsage] =
    useState<TokenUsageMetric>(EMPTY_GLOBAL_TOKEN_USAGE);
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
  const lastRefreshAtRef = useRef(0);
  const bootstrapGenerationRef = useRef(0);
  const bootstrapRunningRef = useRef(false);
  const bootstrapAttemptRef = useRef(0);
  const startupGateRef = useRef<StartupGateState>(startupGate);
  startupGateRef.current = startupGate;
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

  const resetClusterMemoryState = useCallback(() => {
    setRuntimeConfig(null);
    setHosts([]);
    setBots([]);
    setChannels([]);
    setEdges([]);
    setAllInterBotMessages([]);
    setGlobalTokenUsage(EMPTY_GLOBAL_TOKEN_USAGE);
    setSshCandidates([]);
    setSelectedBotId(null);
    setSelectedChannelId(null);
    setBotDetail(null);
    setChannelOverview(null);
    setHostManagerOpen(false);
    setPendingConfirm(null);
    setDetailFullWidth(false);
    setTraceFocusIntent(null);
    setTraceReturnContext(null);
    setSubagentFocusIntent(null);
    setSubagentCameFromLive(false);
    setMessageFilterIntent(null);
    setToasts([]);
  }, []);

  const enterAuthenticatingGate = useCallback(
    (authError?: string) => {
      bootstrapGenerationRef.current += 1;
      bootstrapRunningRef.current = false;
      resetClusterMemoryState();
      setStartupGate({
        kind: 'authenticating',
        authError,
        submitting: false,
      });
    },
    [resetClusterMemoryState],
  );

  const runStartupBootstrap = useCallback(
    async (options?: { readonly skipSessionProbe?: boolean; readonly incrementAttempt?: boolean }) => {
      if (bootstrapRunningRef.current) return;
      const generation = bootstrapGenerationRef.current + 1;
      bootstrapGenerationRef.current = generation;
      bootstrapRunningRef.current = true;

      const attempt = options?.incrementAttempt
        ? bootstrapAttemptRef.current + 1
        : Math.max(1, bootstrapAttemptRef.current);
      bootstrapAttemptRef.current = attempt;
      const startedAt = Date.now();
      const shouldProbeSession = !isElectronRuntime() && !options?.skipSessionProbe;

      const isCurrent = () => bootstrapGenerationRef.current === generation;

      setStartupGate({
        kind: 'bootstrapping',
        attempt,
        startedAt,
        stage: shouldProbeSession ? 'probing-session' : 'loading-config',
        completedSteps: 0,
        totalSteps: STARTUP_TOTAL_STEPS,
      });

      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        if (!isCurrent()) return;
        timedOut = true;
        bootstrapGenerationRef.current += 1;
        bootstrapRunningRef.current = false;
        setStartupGate({
          kind: 'error',
          attempt,
          code: 'ERR_OPS_TIMEOUT',
          summary: '首轮集群状态拉取超时（>20s）',
          detail: '请检查后端服务状态或远端 SSH 网络连通性后重试',
          timedOut: true,
        });
      }, STARTUP_BOOTSTRAP_TIMEOUT_MS);

      try {
        if (shouldProbeSession) {
          const session = await getServerAuthSession();
          if (!isCurrent()) return;
          if (session.authRequired && !session.authenticated) {
            window.clearTimeout(timeoutId);
            bootstrapRunningRef.current = false;
            resetClusterMemoryState();
            setStartupGate({
              kind: 'authenticating',
              submitting: false,
            });
            return;
          }
        }

        setStartupGate({
          kind: 'bootstrapping',
          attempt,
          startedAt,
          stage: 'loading-config',
          completedSteps: 0,
          totalSteps: STARTUP_TOTAL_STEPS,
        });

        const cfg = await potsAdapter.getRuntimeConfig();
        if (!isCurrent()) return;

        let completedSteps = 1;
        setStartupGate({
          kind: 'bootstrapping',
          attempt,
          startedAt,
          stage: 'collecting-cluster',
          completedSteps,
          totalSteps: STARTUP_TOTAL_STEPS,
        });

        const markStepDone = () => {
          if (!isCurrent()) return;
          completedSteps = Math.min(STARTUP_TOTAL_STEPS, completedSteps + 1);
          setStartupGate((prev) =>
            prev.kind === 'bootstrapping' && isCurrent()
              ? { ...prev, stage: 'collecting-cluster', completedSteps }
              : prev,
          );
        };

        const nonFatalWarnings: string[] = [];

        const runOptionalStep = async <T,>(
          label: string,
          task: () => Promise<T>,
          fallback: T,
        ): Promise<T> => {
          try {
            return await task();
          } catch (err: unknown) {
            if (extractIpcErrorCode(err) === 'ERR_UNAUTHORIZED') {
              throw err;
            }
            nonFatalWarnings.push(label);
            return fallback;
          } finally {
            markStepDone();
          }
        };

        const [snapshot, interBot, globalTokens, candidates] = await Promise.all([
          potsAdapter.getClusterSnapshot().then((result) => {
            markStepDone();
            return result;
          }),
          runOptionalStep('跨 Bot 消息', () => potsAdapter.getAllInterBotMessages(), []),
          runOptionalStep(
            '全局 Tokens 统计',
            () => potsAdapter.getGlobalTokensMetric(),
            EMPTY_GLOBAL_TOKEN_USAGE,
          ),
          runOptionalStep('SSH 候选主机', () => potsAdapter.getSshCandidates(), []),
        ]);

        if (!isCurrent()) return;

        setStartupGate({
          kind: 'bootstrapping',
          attempt,
          startedAt,
          stage: 'finalizing',
          completedSteps: STARTUP_TOTAL_STEPS,
          totalSteps: STARTUP_TOTAL_STEPS,
        });

        setRuntimeConfig(cfg);
        setHosts(snapshot.hosts);
        setBots(snapshot.bots);
        setChannels(snapshot.channels);
        setEdges(snapshot.edges);
        setAllInterBotMessages(interBot);
        setGlobalTokenUsage(globalTokens);
        setSshCandidates(candidates);
        lastRefreshAtRef.current = Date.now();

        if (nonFatalWarnings.length > 0) {
          pushToast(
            'info',
            '部分附属统计加载降级',
            `${nonFatalWarnings.join('、')}首轮未返回，已先解锁主拓扑视图`,
          );
        }

        setStartupGate({
          kind: 'ready',
          readyAt: Date.now(),
        });
      } catch (err: unknown) {
        if (!isCurrent() || timedOut) return;
        const code = extractIpcErrorCode(err);
        if (code === 'ERR_UNAUTHORIZED') {
          resetClusterMemoryState();
          setStartupGate({
            kind: 'authenticating',
            authError: '访问会话未授权或已失效，请输入访问令牌',
            submitting: false,
          });
          return;
        }
        setStartupGate({
          kind: 'error',
          attempt,
          code,
          summary: '无法完成首轮集群状态同步',
          detail: redactText(formatErrorMessage(err)),
          timedOut: false,
        });
      } finally {
        window.clearTimeout(timeoutId);
        if (isCurrent()) {
          bootstrapRunningRef.current = false;
        }
      }
    },
    [pushToast, resetClusterMemoryState],
  );

  const handleRetryStartup = useCallback(() => {
    if (bootstrapRunningRef.current) return;
    void runStartupBootstrap({ incrementAttempt: true });
  }, [runStartupBootstrap]);

  const handleSubmitAuthToken = useCallback(
    async (token: string) => {
      const current = startupGateRef.current;
      if (current.kind !== 'authenticating' || current.submitting) return;
      setStartupGate({
        kind: 'authenticating',
        submitting: true,
      });
      try {
        await loginServerSession(token);
        bootstrapAttemptRef.current = 1;
        void runStartupBootstrap({ skipSessionProbe: true });
      } catch (err: unknown) {
        const code = extractIpcErrorCode(err);
        const authError =
          code === 'ERR_UNAUTHORIZED'
            ? '访问令牌无效，请检查后重新输入'
            : redactText(formatErrorMessage(err));
        setStartupGate({
          kind: 'authenticating',
          authError,
          submitting: false,
        });
      }
    },
    [runStartupBootstrap],
  );

  const handleLogout = useCallback(async () => {
    bootstrapGenerationRef.current += 1;
    bootstrapRunningRef.current = false;
    await logoutServerSession().catch(() => undefined);
    resetClusterMemoryState();
    setStartupGate({
      kind: 'authenticating',
      submitting: false,
    });
  }, [resetClusterMemoryState]);

  const refreshCluster = useCallback(
    async (silent = false, options?: RefreshClusterOptions) => {
      if (startupGateRef.current.kind !== 'ready') return;
      while (refreshInFlightRef.current) {
        if (!options?.waitForInFlight) return;
        const pending = refreshInFlightPromiseRef.current;
        if (!pending) return;
        await pending;
      }

      if (startupGateRef.current.kind !== 'ready') return;
      refreshInFlightRef.current = true;
      const run = (async () => {
        const isFullRefresh = !silent;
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
          if (startupGateRef.current.kind !== 'ready') return;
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
          lastRefreshAtRef.current = Date.now();

          const currentBotId = selectedBotIdRef.current;
          if (currentBotId && snapshot.bots.some((b) => b.id === currentBotId)) {
            try {
              const updatedDetail = await potsAdapter.getBotDetail(currentBotId);
              if (
                startupGateRef.current.kind === 'ready' &&
                selectedBotIdRef.current === currentBotId
              ) {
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
              if (
                startupGateRef.current.kind === 'ready' &&
                selectedChannelIdRef.current === currentChannelId
              ) {
                setChannelOverview(updatedOverview);
              }
            } catch {
              // Keep last valid overview on transient refresh error
            }
          }
        } catch (err: unknown) {
          if (extractIpcErrorCode(err) === 'ERR_UNAUTHORIZED') {
            enterAuthenticatingGate('访问会话已失效，请重新输入访问令牌');
            return;
          }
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
    [enterAuthenticatingGate, pushToast],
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

  const isStartupReady = startupGate.kind === 'ready';
  const isStartupLocked = !isStartupReady;
  const isReadOnly = runtimeConfig?.readOnly === true;
  const isAuthRequired = !isElectronRuntime() && runtimeConfig?.authRequired === true;

  useEffect(() => {
    void runStartupBootstrap();
    return () => {
      bootstrapGenerationRef.current += 1;
      bootstrapRunningRef.current = false;
    };
  }, [runStartupBootstrap]);

  useEffect(() => {
    return onServerUnauthorized(() => {
      if (startupGateRef.current.kind === 'authenticating') return;
      enterAuthenticatingGate('访问会话已失效，请重新输入访问令牌');
    });
  }, [enterAuthenticatingGate]);

  useEffect(() => {
    if (!isStartupReady) return;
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
  }, [isStartupReady, refreshCluster]);

  useEffect(() => {
    const prev = prevWindowActivityRef.current;
    prevWindowActivityRef.current = windowActivity;

    if (!isStartupReady) {
      return;
    }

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
  }, [isStartupReady, refreshCluster, runtimeConfig?.pollIntervalMs, windowActivity]);

  const needsGlobalTokensView =
    viewMode === 'global-tokens' || (selectedBotId !== null && activeDetailTab === 'tokens');

  useEffect(() => {
    if (!isStartupReady || !needsGlobalTokensView) return;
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
  }, [isStartupReady, needsGlobalTokensView]);

  useEffect(() => {
    if (!isStartupReady || !hostManagerOpen) return;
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
  }, [isStartupReady, hostManagerOpen]);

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
        if (!cancelled && extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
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
        if (!cancelled && extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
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
    isStartupReady &&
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
      if (isReadOnly) return;
      try {
        await runClusterMutation(() => potsAdapter.updateRuntimeConfig({ localPotsHomes: homes }));
        setFitTrigger((n) => n + 1);
        pushToast(
          'success',
          '本地 $POTS_HOME 路径已更新',
          `已重新扫描 ${homes.length} 个本地目录并同步拓扑状态`,
        );
      } catch (err: unknown) {
        if (extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
          pushToast('error', '更新本地路径失败', formatErrorMessage(err));
        }
      }
    },
    [isReadOnly, pushToast, runClusterMutation],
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
        if (extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
          pushToast('error', '扫描主机失败', formatErrorMessage(err));
        }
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
    if (!action || isReadOnly) return;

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
        if (extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
          pushToast('error', `重启 Bot 失败：${target.name}`, formatErrorMessage(err));
        }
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
        if (extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
          pushToast('error', `重启 Gateway 失败：${host.alias}`, formatErrorMessage(err));
        }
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
        if (extractIpcErrorCode(err) !== 'ERR_UNAUTHORIZED') {
          pushToast('error', `移除主机失败：${host.alias}`, formatErrorMessage(err));
        }
      }
    }
  }, [
    bots,
    handleClearSelection,
    hosts,
    isReadOnly,
    pendingConfirm,
    pushToast,
    runClusterMutation,
    selectedBot,
  ]);

  const handleAddSshHost = useCallback(
    async (input: SshConnectionInput) => {
      if (isReadOnly) return;
      const { host, addedBots } = await runClusterMutation(() => potsAdapter.addSshHost(input));
      setViewMode('topology');
      setFitTrigger((n) => n + 1);
      pushToast(
        'success',
        `已接入远端主机 ${host.alias}`,
        `同步发现 ${addedBots.length} 个 Bot (${addedBots.map((b) => b.name).join(', ')})，已更新拓扑画布`,
      );
    },
    [isReadOnly, pushToast, runClusterMutation],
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
    <div className="relative w-full h-full overflow-hidden">
      <div
        id="pots-app-shell"
        data-startup-locked={isStartupLocked ? 'true' : 'false'}
        inert={isStartupLocked || undefined}
        aria-hidden={isStartupLocked || undefined}
        className="w-full h-full flex flex-col overflow-hidden"
      >
        <TopBar
          hosts={hosts}
          bots={bots}
          viewMode={viewMode}
          theme={theme}
          readOnly={isReadOnly}
          authRequired={isAuthRequired}
          activeStatusFilter={filters.status}
          onChangeViewMode={setViewMode}
          onSelectStatusFilter={handleToggleTopBarStatus}
          onOpenHostManager={() => setHostManagerOpen(true)}
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onLogout={isAuthRequired ? () => void handleLogout() : undefined}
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
                readOnly={isReadOnly}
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
                onRequestRestartBot={(botId) => {
                  if (isReadOnly) return;
                  setPendingConfirm({ kind: 'restart-bot', botId });
                }}
                onScanHost={(hostId) => void handleScanHost(hostId)}
                onRequestRestartGateway={(hostId) => {
                  if (isReadOnly) return;
                  setPendingConfirm({ kind: 'restart-gateway', hostId });
                }}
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
                readOnly={isReadOnly}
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
                onRequestRestartBot={(botId) => {
                  if (isReadOnly) return;
                  setPendingConfirm({ kind: 'restart-bot', botId });
                }}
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
        onRequestRestartGateway={(hostId) => {
          if (isReadOnly) return;
          setPendingConfirm({ kind: 'restart-gateway', hostId });
        }}
        onRequestRemoveHost={(hostId) => {
          if (isReadOnly) return;
          setPendingConfirm({ kind: 'remove-host', hostId });
        }}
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

      <StartupGateOverlay
        state={startupGate}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        onRetry={handleRetryStartup}
        onSubmitToken={handleSubmitAuthToken}
      />
    </div>
  );
}

export default App;
