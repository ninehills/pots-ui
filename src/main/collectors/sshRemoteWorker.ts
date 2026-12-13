import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIpcError, extractIpcErrorCode } from '../../shared/ipcChannels.js';
import type { ModelPriceEntry } from '../../shared/modelPricing.js';
import { redactSensitivePayload, redactText } from '../../shared/redact.js';
import type {
  Bot,
  BotDetailBundle,
  ConversationPageDetail,
  ConversationPageQuery,
  Host,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  TokenUsageMetric,
  TracePageQuery,
  TracePageResult,
} from '../../shared/types/pots.js';
import { LocalHostOpsManager } from '../ops/hostOps.js';
import { assertValidFolderId, expandLocalHome, safeRealpath } from '../safetyGuard.js';
import {
  collectLocalBotDetail,
  collectLocalBotTokensMetric,
  collectLocalBotTracePage,
  collectLocalConversationPage,
  collectLocalHostSnapshot,
  collectLocalSubagentSession,
  collectLocalSubagentTree,
  detectPackageVersionFromBin,
  inspectGatewayProcess,
  listBotFolderIds,
  probeControlSocketGet,
  resolveControlSocketPath,
  type LiveControlStatus,
  type LocalBotDescriptor,
} from './localCollector.js';
import {
  mergeTokenUsageMetrics,
  type RawChannelEventFact,
  type RawPlaceTrafficFact,
  type RawWakeSourceFact,
} from './sqliteReader.js';

export type RemoteWorkerRequest =
  | {
      readonly op: 'probe';
      readonly potsHome: string;
    }
  | {
      readonly op: 'snapshot';
      readonly hostId: string;
      readonly potsHome: string;
      readonly activeRestartFolderIds?: readonly string[];
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'bot-detail';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'conversation-page';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly query?: ConversationPageQuery;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'trace-page';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly query?: TracePageQuery;
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'subagent-tree';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly filter?: SubagentTreeFilter;
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'subagent-session';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly childId: string;
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'tokens';
      readonly potsHome: string;
      readonly now?: number;
      readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
    }
  | {
      readonly op: 'restart-bot';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderId: string;
      readonly botId: string;
      readonly stopWaitMs?: number;
      readonly startWaitMs?: number;
      readonly protectRealHome?: boolean;
    }
  | {
      readonly op: 'restart-gateway';
      readonly hostId: string;
      readonly potsHome: string;
      readonly folderToBotId?: Readonly<Record<string, string>>;
      readonly stopWaitMs?: number;
      readonly startWaitMs?: number;
      readonly protectRealHome?: boolean;
    };

export interface RemoteProbeResult {
  readonly osDescription: string;
  readonly nodeVersion: string;
  readonly potsHomeExists: boolean;
  readonly gatewayRunning: boolean;
  readonly gatewayPid: number;
  readonly gatewayVersion: string;
  readonly discoveredBotNames: readonly string[];
}

export interface RemoteSnapshotPayload {
  readonly host: Host;
  readonly bots: readonly Bot[];
  readonly placeFacts: Readonly<Record<string, readonly RawPlaceTrafficFact[]>>;
  readonly collaborationEvents: Readonly<Record<string, readonly RawChannelEventFact[]>>;
  readonly wakeSources: Readonly<Record<string, readonly RawWakeSourceFact[]>>;
}

export interface RemoteBotDetailPayload {
  readonly bundle: Omit<BotDetailBundle, 'interBotMessages'>;
}

export interface RemoteConversationPagePayload {
  readonly page: ConversationPageDetail;
}

export interface RemoteTracePagePayload {
  readonly page: TracePageResult;
}

export interface RemoteSubagentTreePayload {
  readonly nodes: readonly SubagentTaskNode[];
}

export interface RemoteSubagentSessionPayload {
  readonly session: SubagentSessionDetail;
}

export interface RemoteTokensPayload {
  readonly metric: TokenUsageMetric;
}

export interface RemoteRestartBotPayload {
  readonly bot: Bot;
}

export interface RemoteRestartGatewayPayload {
  readonly host: Host;
  readonly updatedBots: readonly Bot[];
}

function buildDescriptor(params: {
  readonly hostId: string;
  readonly potsHome: string;
  readonly folderId: string;
  readonly botId: string;
}): LocalBotDescriptor {
  assertValidFolderId(params.folderId);
  const botDir = path.join(params.potsHome, 'bots', params.folderId);
  return {
    botId: params.botId,
    folderId: params.folderId,
    hostId: params.hostId,
    potsHome: params.potsHome,
    botDir,
    dbPath: path.join(botDir, 'bot.sqlite'),
  };
}

function writeStdoutJson(payload: unknown): Promise<void> {
  return new Promise((resolve) => {
    const serialized = JSON.stringify(payload);
    if (process.stdout.write(serialized)) {
      resolve();
    } else {
      process.stdout.once('drain', resolve);
    }
  });
}

function readRequestPayload(): RemoteWorkerRequest {
  const globalContainer = globalThis as { __POTS_UI_REMOTE_REQUEST__?: unknown };
  const inMemory = globalContainer.__POTS_UI_REMOTE_REQUEST__;
  if (typeof inMemory === 'object' && inMemory !== null && !Array.isArray(inMemory)) {
    return inMemory as RemoteWorkerRequest;
  }

  const b64 = process.env.POTS_UI_REMOTE_PAYLOAD_B64;
  const raw = b64
    ? Buffer.from(b64, 'base64').toString('utf8')
    : process.env.POTS_UI_REMOTE_PAYLOAD ?? '';
  if (!raw.trim()) {
    throw createIpcError('ERR_INVALID_INPUT', '缺少远端请求载荷');
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw createIpcError('ERR_INVALID_INPUT', '远端请求载荷必须为 JSON 对象');
  }
  return parsed as RemoteWorkerRequest;
}

async function detectProbeVersion(potsHome: string, folderIds: readonly string[]): Promise<string> {
  const fromBin = detectPackageVersionFromBin(potsHome);
  if (fromBin) {
    return fromBin;
  }
  for (const folderId of folderIds) {
    const sock = resolveControlSocketPath(path.join(potsHome, 'bots', folderId));
    const status = await probeControlSocketGet<LiveControlStatus>(sock, '/status', 1000);
    if (status?.version) {
      return status.version;
    }
  }
  return 'unknown';
}

function buildRemoteOpsEnv(protectRealHome: boolean | undefined): NodeJS.ProcessEnv {
  if (protectRealHome) {
    return {
      ...process.env,
      POTS_UI_PROTECT_REAL_HOME: '1',
    };
  }
  return { ...process.env };
}

async function dispatchRequest(request: RemoteWorkerRequest, homeDir: string): Promise<unknown> {
  const potsHome = expandLocalHome(request.potsHome, homeDir);

  switch (request.op) {
    case 'probe': {
      const exists = fs.existsSync(potsHome);
      const gw = exists ? inspectGatewayProcess(potsHome) : { running: false };
      const folderIds = exists ? listBotFolderIds(potsHome) : [];
      const gatewayVersion = exists ? await detectProbeVersion(potsHome, folderIds) : 'unknown';
      const osDescription = `${os.type()} ${os.release()} (${os.arch()})`;
      const result: RemoteProbeResult = {
        osDescription,
        nodeVersion: process.versions.node,
        potsHomeExists: exists,
        gatewayRunning: gw.running,
        gatewayPid: gw.pid ?? 0,
        gatewayVersion,
        discoveredBotNames: folderIds,
      };
      return result;
    }

    case 'snapshot': {
      const realHome = safeRealpath(potsHome);
      const activeRestartFolderKeys = new Set(
        (request.activeRestartFolderIds ?? []).map((folderId) => `${realHome}::${folderId}`),
      );
      const snapshot = await collectLocalHostSnapshot({
        hostId: request.hostId,
        potsHome,
        homeDir,
        activeRestartFolderKeys,
        allocateBotId: (_hostId, folderId) => folderId,
        pricingCatalog: request.pricingOverrides,
        now: request.now ?? Date.now(),
      });
      const result: RemoteSnapshotPayload = {
        host: snapshot.host,
        bots: snapshot.bots,
        placeFacts: Object.fromEntries(snapshot.placeFactsByBotId),
        collaborationEvents: Object.fromEntries(snapshot.collaborationEventsByBotId),
        wakeSources: Object.fromEntries(snapshot.wakeSourcesByBotId),
      };
      return result;
    }

    case 'bot-detail': {
      const descriptor = buildDescriptor({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
      });
      const detail = await collectLocalBotDetail({
        descriptor,
        homeDir,
        pricingCatalog: request.pricingOverrides,
        now: request.now ?? Date.now(),
      });
      const result: RemoteBotDetailPayload = {
        bundle: detail.bundle,
      };
      return result;
    }

    case 'conversation-page': {
      const descriptor = buildDescriptor({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
      });
      const page = await collectLocalConversationPage({
        descriptor,
        query: request.query ?? {},
        pricingCatalog: request.pricingOverrides,
      });
      const result: RemoteConversationPagePayload = { page };
      return result;
    }

    case 'trace-page': {
      const descriptor = buildDescriptor({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
      });
      const page = collectLocalBotTracePage({
        descriptor,
        query: request.query ?? {},
        pricingCatalog: request.pricingOverrides,
        now: request.now ?? Date.now(),
      });
      const result: RemoteTracePagePayload = { page };
      return result;
    }

    case 'subagent-tree': {
      const descriptor = buildDescriptor({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
      });
      const nodes = await collectLocalSubagentTree({
        descriptor,
        homeDir,
        filter: request.filter ?? {},
        pricingCatalog: request.pricingOverrides,
        now: request.now ?? Date.now(),
      });
      const result: RemoteSubagentTreePayload = { nodes };
      return result;
    }

    case 'subagent-session': {
      const descriptor = buildDescriptor({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
      });
      const session = await collectLocalSubagentSession({
        descriptor,
        childId: request.childId,
        homeDir,
        pricingCatalog: request.pricingOverrides,
        now: request.now ?? Date.now(),
      });
      const result: RemoteSubagentSessionPayload = { session };
      return result;
    }

    case 'tokens': {
      const now = request.now ?? Date.now();
      const folderIds = fs.existsSync(potsHome) ? listBotFolderIds(potsHome) : [];
      const byBot: Record<string, TokenUsageMetric> = {};
      const metrics: TokenUsageMetric[] = [];
      for (const folderId of folderIds) {
        const metric = collectLocalBotTokensMetric({
          descriptor: buildDescriptor({
            hostId: 'ssh',
            potsHome,
            folderId,
            botId: folderId,
          }),
          pricingCatalog: request.pricingOverrides,
          now,
        });
        byBot[folderId] = metric;
        metrics.push(metric);
      }
      const result: RemoteTokensPayload = {
        metric: mergeTokenUsageMetrics(metrics, byBot),
      };
      return result;
    }

    case 'restart-bot': {
      assertValidFolderId(request.folderId);
      const ops = new LocalHostOpsManager();
      const bot = await ops.restartLocalBot({
        hostId: request.hostId,
        potsHome,
        folderId: request.folderId,
        botId: request.botId,
        allocateBotId: (_hostId, folderId) =>
          folderId === request.folderId ? request.botId : folderId,
        options: {
          env: buildRemoteOpsEnv(request.protectRealHome),
          homeDir,
          ...(request.stopWaitMs !== undefined ? { stopWaitMs: request.stopWaitMs } : {}),
          ...(request.startWaitMs !== undefined ? { startWaitMs: request.startWaitMs } : {}),
        },
      });
      const result: RemoteRestartBotPayload = { bot };
      return result;
    }

    case 'restart-gateway': {
      const ops = new LocalHostOpsManager();
      const mapping = request.folderToBotId ?? {};
      const restarted = await ops.restartLocalGateway({
        hostId: request.hostId,
        potsHome,
        allocateBotId: (_hostId, folderId) => mapping[folderId] ?? folderId,
        options: {
          env: buildRemoteOpsEnv(request.protectRealHome),
          homeDir,
          ...(request.stopWaitMs !== undefined ? { stopWaitMs: request.stopWaitMs } : {}),
          ...(request.startWaitMs !== undefined ? { startWaitMs: request.startWaitMs } : {}),
        },
      });
      const result: RemoteRestartGatewayPayload = {
        host: restarted.host,
        updatedBots: restarted.updatedBots,
      };
      return result;
    }

    default: {
      const exhaustive: never = request;
      throw createIpcError('ERR_INVALID_INPUT', `不支持的远端操作: ${String(exhaustive)}`);
    }
  }
}

export async function runRemoteWorker(): Promise<void> {
  try {
    const request = readRequestPayload();
    const rawResult = await dispatchRequest(request, os.homedir());
    const redactedResult = redactSensitivePayload(rawResult);
    await writeStdoutJson({ ok: true, result: redactedResult });
  } catch (error) {
    const code = extractIpcErrorCode(error);
    const rawMessage = error instanceof Error ? error.message : String(error);
    const cleanMessage = code ? rawMessage.replace(new RegExp(`^\\[${code}\\]\\s*`), '') : rawMessage;
    await writeStdoutJson({
      ok: false,
      ...(code ? { code } : {}),
      error: redactText(cleanMessage),
    });
  }
}
