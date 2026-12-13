import type { BrowserWindow, IpcMain } from 'electron';
import { POTS_IPC_CHANNELS } from '../shared/ipcChannels.js';
import {
  parseConversationPageQuery,
  parseOptionalString,
  parseRuntimeConfigPatch,
  parseSshConnectionInput,
  parseSubagentTreeFilter,
  parseTracePageQuery,
  PotsBackendService,
  requireNonEmptyString,
} from './backendService.js';

export { PotsBackendService, type PotsBackendServiceOptions } from './backendService.js';

export function registerPotsIpcHandlers(params: {
  readonly ipcMain: IpcMain;
  readonly service: PotsBackendService;
  readonly getWindows?: () => readonly BrowserWindow[];
}): { readonly dispose: () => void } {
  const { ipcMain, service } = params;

  ipcMain.handle(POTS_IPC_CHANNELS.RUNTIME_GET_CONFIG, async () => service.getRuntimeConfig());

  ipcMain.handle(POTS_IPC_CHANNELS.RUNTIME_UPDATE_CONFIG, async (_event, patch: unknown) =>
    service.updateRuntimeConfig(parseRuntimeConfigPatch(patch)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_SNAPSHOT, async () => service.getClusterSnapshot());

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_INTERBOT_MESSAGES, async () =>
    service.getAllInterBotMessages(),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_GLOBAL_TOKENS, async () =>
    service.getGlobalTokensMetric(),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CHANNEL_GET_OVERVIEW, async (_event, channelId: unknown) =>
    service.getChannelOverview(requireNonEmptyString(channelId, 'channelId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.BOT_GET_DETAIL, async (_event, botId: unknown) =>
    service.getBotDetail(requireNonEmptyString(botId, 'botId')),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_CONVERSATION_PAGE,
    async (_event, botId: unknown, query: unknown) =>
      service.getConversationPageDetail(
        requireNonEmptyString(botId, 'botId'),
        parseConversationPageQuery(query),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_TRACE_PAGE,
    async (_event, botId: unknown, query: unknown) =>
      service.getBotTracePage(
        requireNonEmptyString(botId, 'botId'),
        parseTracePageQuery(query),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_TREE,
    async (_event, botId: unknown, filter: unknown) =>
      service.getSubagentTree(
        requireNonEmptyString(botId, 'botId'),
        parseSubagentTreeFilter(filter),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_SESSION,
    async (_event, botId: unknown, childId: unknown) =>
      service.getSubagentSessionDetail(
        requireNonEmptyString(botId, 'botId'),
        requireNonEmptyString(childId, 'childId'),
      ),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.HOST_SCAN_LOCAL, async (_event, hostId: unknown) =>
    service.scanLocalPots(parseOptionalString(hostId, 'hostId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_GET_CANDIDATES, async () => service.getSshCandidates());

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_TEST_CONNECTION, async (_event, input: unknown) =>
    service.testSshConnection(parseSshConnectionInput(input)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_ADD_HOST, async (_event, input: unknown) =>
    service.addSshHost(parseSshConnectionInput(input)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_REMOVE_HOST, async (_event, hostId: unknown) =>
    service.removeSshHost(requireNonEmptyString(hostId, 'hostId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.OPS_RESTART_BOT, async (_event, botId: unknown) =>
    service.restartBot(requireNonEmptyString(botId, 'botId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.OPS_RESTART_GATEWAY, async (_event, hostId: unknown) =>
    service.restartHostGateway(requireNonEmptyString(hostId, 'hostId')),
  );

  return {
    dispose: () => {
      for (const channel of Object.values(POTS_IPC_CHANNELS)) {
        if (
          channel !== POTS_IPC_CHANNELS.EVENT_CLUSTER_UPDATED &&
          channel !== POTS_IPC_CHANNELS.EVENT_WINDOW_ACTIVITY &&
          channel !== POTS_IPC_CHANNELS.WINDOW_GET_ACTIVITY
        ) {
          ipcMain.removeHandler(channel);
        }
      }
    },
  };
}
