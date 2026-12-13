import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ServerAuthSessionStatus } from '../shared/types/pots.js';

export const SESSION_COOKIE_NAME = 'pots_ui_session';
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_CONCURRENT_SESSIONS = 256;
export const DEFAULT_LOGIN_FAILURE_DELAY_MS = 250;

export interface ServerAuthManagerOptions {
  readonly authToken?: string;
  readonly sessionTtlMs?: number;
  readonly maxSessions?: number;
  readonly loginFailureDelayMs?: number;
}

export interface RequestAuthResult {
  readonly authenticated: boolean;
  readonly channel: 'none' | 'bearer' | 'cookie';
  readonly sessionId?: string;
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function parseCookieHeader(headerValue: string | undefined): ReadonlyMap<string, string> {
  const cookies = new Map<string, string>();
  if (!headerValue) {
    return cookies;
  }
  for (const part of headerValue.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (name.length > 0) {
      cookies.set(name, rawVal);
    }
  }
  return cookies;
}

export function isSecureHttpRequest(req: IncomingMessage): boolean {
  const socketWithTls = req.socket as { readonly encrypted?: boolean } | undefined;
  if (socketWithTls?.encrypted === true) {
    return true;
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return false;
}

export class ServerAuthManager {
  private readonly expectedDigest: Buffer | undefined;
  private readonly sessionTtlMs: number;
  private readonly maxSessions: number;
  private readonly loginFailureDelayMs: number;
  private readonly sessions = new Map<string, number>();

  constructor(options: ServerAuthManagerOptions) {
    const trimmed = options.authToken?.trim();
    this.expectedDigest = trimmed && trimmed.length > 0 ? sha256Digest(trimmed) : undefined;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxSessions = options.maxSessions ?? MAX_CONCURRENT_SESSIONS;
    this.loginFailureDelayMs = options.loginFailureDelayMs ?? DEFAULT_LOGIN_FAILURE_DELAY_MS;
  }

  isAuthRequired(): boolean {
    return this.expectedDigest !== undefined;
  }

  getLoginFailureDelayMs(): number {
    return this.loginFailureDelayMs;
  }

  verifyToken(candidate: string): boolean {
    if (!this.expectedDigest) {
      return true;
    }
    const candidateDigest = sha256Digest(candidate);
    return crypto.timingSafeEqual(candidateDigest, this.expectedDigest);
  }

  private pruneExpiredSessions(now: number): void {
    for (const [id, expiresAt] of this.sessions.entries()) {
      if (expiresAt <= now) {
        this.sessions.delete(id);
      }
    }
  }

  createSession(now = Date.now()): string {
    this.pruneExpiredSessions(now);
    while (this.sessions.size >= this.maxSessions) {
      let oldestId: string | undefined;
      let oldestExpiry = Number.POSITIVE_INFINITY;
      for (const [id, expiresAt] of this.sessions.entries()) {
        if (expiresAt < oldestExpiry) {
          oldestExpiry = expiresAt;
          oldestId = id;
        }
      }
      if (!oldestId) {
        break;
      }
      this.sessions.delete(oldestId);
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionId, now + this.sessionTtlMs);
    return sessionId;
  }

  revokeSession(sessionId: string | undefined): void {
    if (sessionId) {
      this.sessions.delete(sessionId);
    }
  }

  isSessionActive(sessionId: string, now = Date.now()): boolean {
    const expiresAt = this.sessions.get(sessionId);
    if (expiresAt === undefined) {
      return false;
    }
    if (expiresAt <= now) {
      this.sessions.delete(sessionId);
      return false;
    }
    return true;
  }

  extractSessionId(req: IncomingMessage): string | undefined {
    const cookies = parseCookieHeader(req.headers.cookie);
    return cookies.get(SESSION_COOKIE_NAME);
  }

  authenticateRequest(req: IncomingMessage, now = Date.now()): RequestAuthResult {
    if (!this.expectedDigest) {
      return { authenticated: true, channel: 'none' };
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match && this.verifyToken(match[1])) {
        return { authenticated: true, channel: 'bearer' };
      }
    }

    const sessionId = this.extractSessionId(req);
    if (sessionId) {
      const expiresAt = this.sessions.get(sessionId);
      if (expiresAt !== undefined) {
        if (expiresAt > now) {
          return { authenticated: true, channel: 'cookie', sessionId };
        }
        this.sessions.delete(sessionId);
      }
    }

    return { authenticated: false, channel: 'none' };
  }

  getSessionStatus(req: IncomingMessage, readOnly: boolean): ServerAuthSessionStatus {
    const authResult = this.authenticateRequest(req);
    return {
      authRequired: this.isAuthRequired(),
      authenticated: authResult.authenticated,
      readOnly,
    };
  }

  buildSessionCookieHeader(sessionId: string, req: IncomingMessage): string {
    const maxAgeSec = Math.max(1, Math.floor(this.sessionTtlMs / 1000));
    const secureAttr = isSecureHttpRequest(req) ? '; Secure' : '';
    return `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secureAttr}`;
  }

  buildClearCookieHeader(req: IncomingMessage): string {
    const secureAttr = isSecureHttpRequest(req) ? '; Secure' : '';
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureAttr}`;
  }
}
