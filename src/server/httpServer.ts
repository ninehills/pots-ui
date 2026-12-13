import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  createIpcError,
  extractIpcErrorCode,
  formatIpcErrorMessage,
  PotsIpcError,
  type PotsIpcErrorCode,
} from '../shared/ipcChannels.js';
import { redactSensitivePayload } from '../shared/redact.js';
import type { ClusterUpdatedEvent } from '../shared/types/pots.js';
import {
  isReadOnlyMode,
  parseConversationPageQuery,
  parseOptionalString,
  parseRuntimeConfigPatch,
  parseSshConnectionInput,
  parseSubagentTreeFilter,
  parseTracePageQuery,
  PotsBackendService,
  requireNonEmptyString,
} from '../main/backendService.js';
import { formatRedactedErrorDetail } from '../main/collectors/sshCollector.js';
import { assertSafeSubpath } from '../main/safetyGuard.js';
import { ServerAuthManager } from './auth.js';

export const DEFAULT_SERVER_HOST = '127.0.0.1';
export const DEFAULT_SERVER_PORT = 18148;
export const MAX_JSON_BODY_BYTES = 262_144;
const SSE_HEARTBEAT_INTERVAL_MS = 25_000;

const SERVER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export interface CreatePotsHttpServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly userDataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly staticDir?: string;
  readonly service?: PotsBackendService;
  readonly sshTimeoutMs?: number;
  readonly opsStopWaitMs?: number;
  readonly opsStartWaitMs?: number;
  readonly loginFailureDelayMs?: number;
  readonly sseHeartbeatIntervalMs?: number;
}

export interface PotsHttpServerHandle {
  readonly server: http.Server;
  readonly service: PotsBackendService;
  readonly auth: ServerAuthManager;
  readonly broadcastClusterEvent: (event: ClusterUpdatedEvent) => void;
  readonly listen: () => Promise<{ readonly host: string; readonly port: number; readonly url: string }>;
  readonly close: () => Promise<void>;
}

export function mapErrorCodeToHttpStatus(code: PotsIpcErrorCode): number {
  switch (code) {
    case 'ERR_INVALID_INPUT':
      return 400;
    case 'ERR_UNAUTHORIZED':
      return 401;
    case 'ERR_READ_ONLY':
    case 'ERR_PROTECTED_PRODUCTION_HOME':
      return 403;
    case 'ERR_NOT_FOUND':
    case 'ERR_POTS_HOME_MISSING':
      return 404;
    case 'ERR_SQLITE_BUSY':
    case 'ERR_GATEWAY_NOT_RUNNING':
      return 409;
    case 'ERR_SSH_AUTH':
    case 'ERR_SSH_REMOTE_NODE':
    case 'ERR_SSH_EXEC':
    case 'ERR_SQLITE_CORRUPT':
      return 502;
    case 'ERR_SSH_TIMEOUT':
    case 'ERR_OPS_TIMEOUT':
      return 504;
    case 'ERR_IPC_UNAVAILABLE':
      return 500;
  }
}

function applySecurityHeaders(res: ServerResponse, includeCsp: boolean): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (includeCsp) {
    res.setHeader('Content-Security-Policy', SERVER_CSP);
  }
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  applySecurityHeaders(res, false);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.end(body);
}

function sendApiSuccess(
  res: ServerResponse,
  data: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  const safeData = data === undefined ? null : redactSensitivePayload(data);
  sendJson(res, 200, { ok: true, data: safeData }, extraHeaders);
}

function stripErrorCodePrefix(message: string): string {
  return message.replace(/^\[ERR_[A-Z_]+\]\s*/, '');
}

class PayloadTooLargeError extends PotsIpcError {
  constructor(limitBytes: number) {
    super('ERR_INVALID_INPUT', `请求体超过 ${limitBytes} 字节上限`);
    this.name = 'PayloadTooLargeError';
  }
}

interface SseClientEntry {
  readonly res: ServerResponse;
  readonly sessionId?: string;
}

function sendApiError(
  res: ServerResponse,
  error: unknown,
  context: {
    readonly homeDir: string;
    readonly service: PotsBackendService;
    readonly req?: IncomingMessage;
  },
): void {
  const code: PotsIpcErrorCode = extractIpcErrorCode(error) ?? 'ERR_IPC_UNAVAILABLE';
  const rawMessage =
    error instanceof PotsIpcError
      ? stripErrorCodePrefix(error.message)
      : error instanceof Error
        ? stripErrorCodePrefix(error.message)
        : typeof error === 'string'
          ? stripErrorCodePrefix(error)
          : '请求处理失败';
  const sanitizedDetail =
    formatRedactedErrorDetail(rawMessage, {
      homeDir: context.homeDir,
      sandbox: context.service.getSshSandbox(),
    }) ?? '请求处理失败';
  const statusCode = mapErrorCodeToHttpStatus(code);
  const closeConnection = error instanceof PayloadTooLargeError;
  if (closeConnection) {
    res.shouldKeepAlive = false;
    const destroyReq = (): void => {
      if (context.req && !context.req.destroyed) {
        context.req.destroy();
      }
    };
    res.once('finish', destroyReq);
    res.once('close', destroyReq);
  }
  sendJson(
    res,
    statusCode,
    {
      ok: false,
      error: {
        code,
        message: formatIpcErrorMessage(code, sanitizedDetail),
      },
    },
    closeConnection ? { Connection: 'close' } : undefined,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function decodePathParam(rawSegment: string, name: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    throw createIpcError('ERR_INVALID_INPUT', `非法路径参数编码: ${name}`);
  }
  if (decoded.includes('\0') || decoded.trim().length === 0) {
    throw createIpcError('ERR_INVALID_INPUT', `${name} 必须为非空字符串`);
  }
  return decoded;
}

async function readJsonBody(req: IncomingMessage, options?: { readonly optional?: boolean }): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (error: PotsIpcError): void => {
      if (settled) return;
      settled = true;
      req.pause();
      reject(error);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        fail(new PayloadTooLargeError(MAX_JSON_BODY_BYTES));
        return;
      }
      chunks.push(buf);
    });

    req.on('error', () => {
      fail(createIpcError('ERR_INVALID_INPUT', '读取请求体失败'));
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const rawText = Buffer.concat(chunks).toString('utf8').trim();
      if (rawText.length === 0) {
        if (options?.optional) {
          resolve({});
          return;
        }
        reject(createIpcError('ERR_INVALID_INPUT', '请求体不能为空'));
        return;
      }
      try {
        resolve(JSON.parse(rawText));
      } catch {
        reject(createIpcError('ERR_INVALID_INPUT', '请求体不是合法 JSON'));
      }
    });
  });
}

function parseOptionalIntParam(raw: string | null, fieldName: string): number | undefined {
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw createIpcError('ERR_INVALID_INPUT', `${fieldName} 必须为有效数值`);
  }
  return parsed;
}

function parseConversationQueryFromUrl(searchParams: URLSearchParams): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const conversationId = parseOptionalIntParam(searchParams.get('conversationId'), 'conversationId');
  const pageIndex = parseOptionalIntParam(searchParams.get('pageIndex'), 'pageIndex');
  const limit = parseOptionalIntParam(searchParams.get('limit'), 'limit');
  const cursor = parseOptionalIntParam(searchParams.get('cursor'), 'cursor');
  const filterKind = searchParams.get('filterKind');
  const searchQuery = searchParams.get('searchQuery');
  if (conversationId !== undefined) result.conversationId = conversationId;
  if (pageIndex !== undefined) result.pageIndex = pageIndex;
  if (filterKind !== null && filterKind.length > 0) result.filterKind = filterKind;
  if (searchQuery !== null) result.searchQuery = searchQuery;
  if (limit !== undefined) result.limit = limit;
  if (cursor !== undefined) result.cursor = cursor;
  return result;
}

function parseTraceQueryFromUrl(searchParams: URLSearchParams): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const page = parseOptionalIntParam(searchParams.get('page'), 'page');
  const pageSize = parseOptionalIntParam(searchParams.get('pageSize'), 'pageSize');
  const reason = searchParams.get('reason');
  const status = searchParams.get('status');
  const searchQuery = searchParams.get('searchQuery');
  const focusTraceId = searchParams.get('focusTraceId');
  if (page !== undefined) result.page = page;
  if (pageSize !== undefined) result.pageSize = pageSize;
  if (reason !== null && reason.length > 0) result.reason = reason;
  if (status !== null && status.length > 0) result.status = status;
  if (searchQuery !== null) result.searchQuery = searchQuery;
  if (focusTraceId !== null && focusTraceId.length > 0) result.focusTraceId = focusTraceId;
  return result;
}

function parseSubagentFilterFromUrl(searchParams: URLSearchParams): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const scope = searchParams.get('scope');
  const searchQuery = searchParams.get('searchQuery');
  if (scope !== null && scope.length > 0) result.scope = scope;
  if (searchQuery !== null) result.searchQuery = searchQuery;
  return result;
}

function serveStaticRequest(params: {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly pathname: string;
  readonly staticDir: string | undefined;
}): void {
  const { req, res, pathname, staticDir } = params;
  if (!staticDir || !fs.existsSync(staticDir)) {
    applySecurityHeaders(res, true);
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not Found');
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    applySecurityHeaders(res, true);
    res.statusCode = 400;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Bad Request');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    applySecurityHeaders(res, true);
    res.statusCode = 400;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Bad Request');
    return;
  }

  const normalizedRel = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const candidatePath = path.resolve(staticDir, normalizedRel);

  try {
    assertSafeSubpath(staticDir, candidatePath);
  } catch {
    applySecurityHeaders(res, true);
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Forbidden');
    return;
  }

  let fileToServe: string | undefined;
  if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
    fileToServe = candidatePath;
  } else if (!path.extname(normalizedRel)) {
    const indexPath = path.resolve(staticDir, 'index.html');
    if (fs.existsSync(indexPath) && fs.statSync(indexPath).isFile()) {
      fileToServe = indexPath;
    }
  }

  if (!fileToServe) {
    applySecurityHeaders(res, true);
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not Found');
    return;
  }

  const ext = path.extname(fileToServe).toLowerCase();
  const mimeType = STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
  const relServed = path.relative(staticDir, fileToServe).split(path.sep).join('/');
  const cacheControl =
    relServed === 'index.html'
      ? 'no-cache'
      : relServed.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';

  applySecurityHeaders(res, true);
  res.statusCode = 200;
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Cache-Control', cacheControl);

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(fileToServe);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Internal Server Error');
    } else {
      res.destroy();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  });
  stream.pipe(res);
}

export function createPotsHttpServer(options: CreatePotsHttpServerOptions): PotsHttpServerHandle {
  const host = options.host ?? DEFAULT_SERVER_HOST;
  const port = options.port ?? DEFAULT_SERVER_PORT;
  const auth = new ServerAuthManager({
    authToken: options.env.POTS_UI_AUTH_TOKEN,
    ...(options.loginFailureDelayMs !== undefined
      ? { loginFailureDelayMs: options.loginFailureDelayMs }
      : {}),
  });

  const sseClients = new Set<SseClientEntry>();
  const closeSseClient = (entry: SseClientEntry): void => {
    sseClients.delete(entry);
    if (entry.res.destroyed) {
      return;
    }
    try {
      if (!entry.res.writableEnded) {
        entry.res.end();
      }
    } catch {
      entry.res.destroy();
    }
  };
  const writeSseFrame = (entry: SseClientEntry, frame: string): void => {
    if (entry.res.writableEnded || entry.res.destroyed) {
      sseClients.delete(entry);
      return;
    }
    if (entry.sessionId !== undefined && !auth.isSessionActive(entry.sessionId)) {
      closeSseClient(entry);
      return;
    }
    if (entry.res.writableNeedDrain) {
      return;
    }
    try {
      entry.res.write(frame);
    } catch {
      closeSseClient(entry);
    }
  };
  const broadcastClusterEvent = (event: ClusterUpdatedEvent): void => {
    const frame = `event: cluster-updated\ndata: ${JSON.stringify(event)}\n\n`;
    for (const entry of [...sseClients]) {
      writeSseFrame(entry, frame);
    }
  };

  const ownsService = options.service === undefined;
  const service =
    options.service ??
    new PotsBackendService({
      userDataDir: options.userDataDir,
      env: options.env,
      homeDir: options.homeDir,
      runtimeKind: 'server',
      authRequired: auth.isAuthRequired(),
      sshTimeoutMs: options.sshTimeoutMs,
      opsStopWaitMs: options.opsStopWaitMs,
      opsStartWaitMs: options.opsStartWaitMs,
      onClusterEvent: broadcastClusterEvent,
    });

  const heartbeatIntervalMs = options.sseHeartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS;
  const heartbeatTimer = setInterval(() => {
    for (const entry of [...sseClients]) {
      writeSseFrame(entry, ': keepalive\n\n');
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref();

  const handleApiRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const pathname = url.pathname;
    const readOnly = isReadOnlyMode(options.env);

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        status: 'healthy',
        authRequired: auth.isAuthRequired(),
        readOnly,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/auth/session') {
      sendApiSuccess(res, auth.getSessionStatus(req, readOnly));
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const rec =
        typeof body === 'object' && body !== null && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : undefined;
      const token = typeof rec?.token === 'string' ? rec.token : '';
      if (!auth.isAuthRequired()) {
        sendApiSuccess(res, {
          authRequired: false,
          authenticated: true,
          readOnly,
        });
        return;
      }
      if (!auth.verifyToken(token)) {
        const delayMs = auth.getLoginFailureDelayMs();
        if (delayMs > 0) {
          await sleep(delayMs);
        }
        throw createIpcError('ERR_UNAUTHORIZED', '访问令牌无效，请重新输入');
      }
      const sessionId = auth.createSession();
      sendApiSuccess(
        res,
        {
          authRequired: true,
          authenticated: true,
          readOnly,
        },
        { 'Set-Cookie': auth.buildSessionCookieHeader(sessionId, req) },
      );
      return;
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const sessionId = auth.extractSessionId(req);
      auth.revokeSession(sessionId);
      if (sessionId) {
        for (const entry of [...sseClients]) {
          if (entry.sessionId === sessionId) {
            closeSseClient(entry);
          }
        }
      }
      sendApiSuccess(
        res,
        {
          authRequired: auth.isAuthRequired(),
          authenticated: !auth.isAuthRequired(),
          readOnly,
        },
        { 'Set-Cookie': auth.buildClearCookieHeader(req) },
      );
      return;
    }

    const authResult = auth.authenticateRequest(req);
    if (!authResult.authenticated) {
      throw createIpcError('ERR_UNAUTHORIZED', '未授权访问，请先提供有效访问令牌');
    }

    // CSRF guard for Cookie-authenticated state-changing requests
    if (
      authResult.channel === 'cookie' &&
      (method === 'POST' || method === 'PATCH' || method === 'DELETE')
    ) {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.toLowerCase().includes('application/json')) {
        throw createIpcError('ERR_INVALID_INPUT', '写操作请求必须使用 application/json Content-Type');
      }
    }

    if (method === 'GET' && pathname === '/api/events') {
      applySecurityHeaders(res, false);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const entry: SseClientEntry = {
        res,
        ...(authResult.channel === 'cookie' && authResult.sessionId
          ? { sessionId: authResult.sessionId }
          : {}),
      };
      const cleanup = (): void => {
        sseClients.delete(entry);
      };
      const onStreamError = (): void => {
        sseClients.delete(entry);
        if (!res.destroyed) {
          res.destroy();
        }
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      req.on('error', onStreamError);
      res.on('error', onStreamError);
      sseClients.add(entry);
      writeSseFrame(entry, ': connected\n\n');
      return;
    }

    if (method === 'GET' && pathname === '/api/runtime/config') {
      sendApiSuccess(res, await service.getRuntimeConfig());
      return;
    }

    if (method === 'PATCH' && pathname === '/api/runtime/config') {
      const body = await readJsonBody(req);
      const updated = await service.updateRuntimeConfig(parseRuntimeConfigPatch(body));
      sendApiSuccess(res, updated);
      return;
    }

    if (method === 'GET' && pathname === '/api/cluster/snapshot') {
      sendApiSuccess(res, await service.getClusterSnapshot());
      return;
    }

    if (method === 'GET' && pathname === '/api/cluster/interbot-messages') {
      sendApiSuccess(res, await service.getAllInterBotMessages());
      return;
    }

    if (method === 'GET' && pathname === '/api/cluster/global-tokens') {
      sendApiSuccess(res, await service.getGlobalTokensMetric());
      return;
    }

    if (method === 'POST' && pathname === '/api/hosts/scan-local') {
      const body = await readJsonBody(req, { optional: true });
      const rec =
        typeof body === 'object' && body !== null && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : undefined;
      const hostId = parseOptionalString(rec?.hostId, 'hostId');
      sendApiSuccess(res, await service.scanLocalPots(hostId));
      return;
    }

    if (method === 'GET' && pathname === '/api/ssh/candidates') {
      sendApiSuccess(res, await service.getSshCandidates());
      return;
    }

    if (method === 'POST' && pathname === '/api/ssh/test-connection') {
      const body = await readJsonBody(req);
      sendApiSuccess(res, await service.testSshConnection(parseSshConnectionInput(body)));
      return;
    }

    if (method === 'POST' && pathname === '/api/ssh/hosts') {
      const body = await readJsonBody(req);
      sendApiSuccess(res, await service.addSshHost(parseSshConnectionInput(body)));
      return;
    }

    const segments = pathname.split('/').filter((seg) => seg.length > 0);

    if (
      method === 'GET' &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'channels' &&
      segments[3] === 'overview'
    ) {
      const channelId = requireNonEmptyString(
        decodePathParam(segments[2], 'channelId'),
        'channelId',
      );
      sendApiSuccess(res, await service.getChannelOverview(channelId));
      return;
    }

    if (method === 'GET' && segments[0] === 'api' && segments[1] === 'bots') {
      if (segments.length === 4 && segments[3] === 'detail') {
        const botId = requireNonEmptyString(decodePathParam(segments[2], 'botId'), 'botId');
        sendApiSuccess(res, await service.getBotDetail(botId));
        return;
      }
      if (segments.length === 4 && segments[3] === 'conversation-page') {
        const botId = requireNonEmptyString(decodePathParam(segments[2], 'botId'), 'botId');
        const query = parseConversationPageQuery(parseConversationQueryFromUrl(url.searchParams));
        sendApiSuccess(res, await service.getConversationPageDetail(botId, query));
        return;
      }
      if (segments.length === 4 && segments[3] === 'trace-page') {
        const botId = requireNonEmptyString(decodePathParam(segments[2], 'botId'), 'botId');
        const query = parseTracePageQuery(parseTraceQueryFromUrl(url.searchParams));
        sendApiSuccess(res, await service.getBotTracePage(botId, query));
        return;
      }
      if (segments.length === 4 && segments[3] === 'subagent-tree') {
        const botId = requireNonEmptyString(decodePathParam(segments[2], 'botId'), 'botId');
        const filter = parseSubagentTreeFilter(parseSubagentFilterFromUrl(url.searchParams));
        sendApiSuccess(res, await service.getSubagentTree(botId, filter));
        return;
      }
      if (segments.length === 5 && segments[3] === 'subagents') {
        const botId = requireNonEmptyString(decodePathParam(segments[2], 'botId'), 'botId');
        const childId = requireNonEmptyString(decodePathParam(segments[4], 'childId'), 'childId');
        sendApiSuccess(res, await service.getSubagentSessionDetail(botId, childId));
        return;
      }
    }

    if (
      method === 'DELETE' &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'ssh' &&
      segments[2] === 'hosts'
    ) {
      const hostId = requireNonEmptyString(decodePathParam(segments[3], 'hostId'), 'hostId');
      await service.removeSshHost(hostId);
      sendApiSuccess(res, null);
      return;
    }

    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[0] === 'api' &&
      segments[1] === 'ops' &&
      segments[2] === 'bots' &&
      segments[4] === 'restart'
    ) {
      const botId = requireNonEmptyString(decodePathParam(segments[3], 'botId'), 'botId');
      sendApiSuccess(res, await service.restartBot(botId));
      return;
    }

    if (
      method === 'POST' &&
      segments.length === 5 &&
      segments[0] === 'api' &&
      segments[1] === 'ops' &&
      segments[2] === 'hosts' &&
      segments[4] === 'restart-gateway'
    ) {
      const hostId = requireNonEmptyString(decodePathParam(segments[3], 'hostId'), 'hostId');
      sendApiSuccess(res, await service.restartHostGateway(hostId));
      return;
    }

    throw createIpcError('ERR_NOT_FOUND', `未找到 API 路由: ${method} ${pathname}`);
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      sendApiError(res, createIpcError('ERR_INVALID_INPUT', '非法请求 URL'), {
        homeDir: options.homeDir,
        service,
      });
      return;
    }

    if (parsedUrl.pathname === '/api' || parsedUrl.pathname.startsWith('/api/')) {
      void handleApiRequest(req, res, parsedUrl).catch((error: unknown) => {
        if (!res.headersSent) {
          sendApiError(res, error, { homeDir: options.homeDir, service, req });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendApiError(res, createIpcError('ERR_NOT_FOUND', `不支持的方法: ${method}`), {
        homeDir: options.homeDir,
        service,
      });
      return;
    }

    serveStaticRequest({
      req,
      res,
      pathname: parsedUrl.pathname,
      staticDir: options.staticDir,
    });
  });

  const listen = (): Promise<{ readonly host: string; readonly port: number; readonly url: string }> =>
    new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off('error', onError);
        const addr = server.address() as AddressInfo | null;
        const boundPort = addr?.port ?? port;
        const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
        resolve({
          host,
          port: boundPort,
          url: `http://${displayHost}:${boundPort}`,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  const close = async (): Promise<void> => {
    clearInterval(heartbeatTimer);
    for (const entry of [...sseClients]) {
      closeSseClient(entry);
    }
    sseClients.clear();
    await new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => {
        resolve();
      });
      server.closeIdleConnections();
    });
    if (ownsService) {
      service.dispose();
    }
  };

  return {
    server,
    service,
    auth,
    broadcastClusterEvent,
    listen,
    close,
  };
}
