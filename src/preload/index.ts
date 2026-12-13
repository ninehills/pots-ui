import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { POTS_IPC_CHANNELS } from '../shared/ipcChannels.js';
import type {
  AppRuntimeConfigPatch,
  ClusterUpdatedEvent,
  ConversationPageQuery,
  PotsHostAdapter,
  SshConnectionInput,
  SubagentTreeFilter,
  TracePageQuery,
  WindowActivitySnapshot,
} from '../shared/types/pots.js';

const potsApi: PotsHostAdapter = {
  getRuntimeConfig: () => ipcRenderer.invoke(POTS_IPC_CHANNELS.RUNTIME_GET_CONFIG),
  updateRuntimeConfig: (patch: AppRuntimeConfigPatch) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.RUNTIME_UPDATE_CONFIG, patch),
  getClusterSnapshot: () => ipcRenderer.invoke(POTS_IPC_CHANNELS.CLUSTER_GET_SNAPSHOT),
  getBotDetail: (botId: string) => ipcRenderer.invoke(POTS_IPC_CHANNELS.BOT_GET_DETAIL, botId),
  getConversationPageDetail: (botId: string, query?: ConversationPageQuery) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.BOT_GET_CONVERSATION_PAGE, botId, query),
  getBotTracePage: (botId: string, query?: TracePageQuery) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.BOT_GET_TRACE_PAGE, botId, query),
  getSubagentTree: (botId: string, filter?: SubagentTreeFilter) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_TREE, botId, filter),
  getSubagentSessionDetail: (botId: string, childId: string) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_SESSION, botId, childId),
  getAllInterBotMessages: () =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.CLUSTER_GET_INTERBOT_MESSAGES),
  getChannelOverview: (channelId: string) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.CHANNEL_GET_OVERVIEW, channelId),
  getGlobalTokensMetric: () => ipcRenderer.invoke(POTS_IPC_CHANNELS.CLUSTER_GET_GLOBAL_TOKENS),
  getSshCandidates: () => ipcRenderer.invoke(POTS_IPC_CHANNELS.SSH_GET_CANDIDATES),
  scanLocalPots: (hostId?: string) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.HOST_SCAN_LOCAL, hostId),
  testSshConnection: (input: SshConnectionInput) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.SSH_TEST_CONNECTION, input),
  addSshHost: (input: SshConnectionInput) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.SSH_ADD_HOST, input),
  removeSshHost: (hostId: string) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.SSH_REMOVE_HOST, hostId),
  restartBot: (botId: string) => ipcRenderer.invoke(POTS_IPC_CHANNELS.OPS_RESTART_BOT, botId),
  restartHostGateway: (hostId: string) =>
    ipcRenderer.invoke(POTS_IPC_CHANNELS.OPS_RESTART_GATEWAY, hostId),
  onClusterUpdated: (listener: (event: ClusterUpdatedEvent) => void) => {
    const wrapped = (_ipcEvent: IpcRendererEvent, payload: ClusterUpdatedEvent): void => {
      listener(payload);
    };
    ipcRenderer.on(POTS_IPC_CHANNELS.EVENT_CLUSTER_UPDATED, wrapped);
    return () => {
      ipcRenderer.removeListener(POTS_IPC_CHANNELS.EVENT_CLUSTER_UPDATED, wrapped);
    };
  },
  getWindowActivity: () => ipcRenderer.invoke(POTS_IPC_CHANNELS.WINDOW_GET_ACTIVITY),
  onWindowActivityChanged: (listener: (snapshot: WindowActivitySnapshot) => void) => {
    const wrapped = (_ipcEvent: IpcRendererEvent, payload: WindowActivitySnapshot): void => {
      listener(payload);
    };
    ipcRenderer.on(POTS_IPC_CHANNELS.EVENT_WINDOW_ACTIVITY, wrapped);
    return () => {
      ipcRenderer.removeListener(POTS_IPC_CHANNELS.EVENT_WINDOW_ACTIVITY, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('potsApi', potsApi);
