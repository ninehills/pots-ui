import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PotsBackendService } from '../../src/main/backendService.js';
import { createPotsHttpServer, type PotsHttpServerHandle } from '../../src/server/httpServer.js';
import type {
  AppRuntimeConfig,
  BotDetailBundle,
  ChannelOverviewBundle,
  ConversationPageDetail,
  GlobalClusterSnapshot,
  ServerAuthSessionStatus,
  SshCandidateHost,
  SshTestResult,
  SubagentSessionDetail,
  SubagentTaskNode,
  TokenUsageMetric,
  TracePageResult,
} from '../../src/shared/types/pots.js';
import { createPotsFixture, type PotsFixtureHandle } from '../fixtures/createPotsFixture.js';

interface ApiSuccessEnvelope<T> {
  readonly ok: true;
  readonly data: T;
}

interface ApiErrorEnvelope {
  readonly ok: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
  };
}

function createFakeSshBin(scriptDir: string, argsDumpPath: string): string {
  const binPath = path.join(scriptDir, 'fake-ssh.sh');
  fs.writeFileSync(
    binPath,
    [
      '#!/bin/sh',
      'set -eu',
      `printf '%s\\n' "$@" > "${argsDumpPath}"`,
      'exec sh -s',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o755 },
  );
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) {
    return '';
  }
  return setCookieHeader.split(';')[0]?.trim() ?? '';
}

describe('http-server-and-ssh-sandbox integration', () => {
  const fixtures: PotsFixtureHandle[] = [];
  const servers: PotsHttpServerHandle[] = [];
  const tempDirs: string[] = [];
  const chmodRestore: { readonly filePath: string; readonly mode: number }[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await srv.close();
      }
    }
    while (fixtures.length > 0) {
      const fix = fixtures.pop();
      if (fix) {
        await fix.cleanup();
      }
    }
    while (chmodRestore.length > 0) {
      const entry = chmodRestore.pop();
      if (entry && fs.existsSync(entry.filePath)) {
        fs.chmodSync(entry.filePath, entry.mode);
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('serves all 23 HTTP routes matching PotsBackendService, SSE events, static files, and body limit', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-full-', withGateway: true });
    fixtures.push(fixture);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-http-full-'));
    tempDirs.push(tmpRoot);
    const userDataDir = path.join(tmpRoot, 'user-data');
    const staticDir = path.join(tmpRoot, 'static');
    const assetsDir = path.join(staticDir, 'assets');
    const sshDir = path.join(tmpRoot, 'ssh');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(sshDir, { recursive: true });

    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><div id="root"></div>', 'utf8');
    fs.writeFileSync(path.join(assetsDir, 'app-1234.js'), 'console.log("ok");', 'utf8');
    fs.writeFileSync(
      path.join(sshDir, 'config'),
      ['Host test-node', '  HostName 127.0.0.1', '  User tester', '  Port 2222'].join('\n'),
      { encoding: 'utf8', mode: 0o600 },
    );

    const argsDump = path.join(tmpRoot, 'ssh-args.txt');
    const fakeSshBin = createFakeSshBin(tmpRoot, argsDump);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      POTS_UI_LOCAL_HOMES: fixture.potsHome,
      POTS_UI_USER_DATA_DIR: userDataDir,
      POTS_UI_SSH_CONFIG_PATH: path.join(sshDir, 'config'),
      POTS_UI_SSH_BIN: fakeSshBin,
      POTS_UI_DISABLE_REMOTE_PRICING: '1',
      POTS_UI_TEST_MODE: '1',
      POTS_UI_PROTECT_REAL_HOME: '1',
    };

    const handle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir,
      env,
      homeDir: tmpRoot,
      staticDir,
      opsStopWaitMs: 6000,
      opsStartWaitMs: 8000,
    });
    servers.push(handle);
    const { url } = await handle.listen();

    // 1. GET /api/health
    const healthRes = await fetch(`${url}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      authRequired: boolean;
      readOnly: boolean;
    };
    expect(healthJson).toEqual({
      ok: true,
      status: 'healthy',
      authRequired: false,
      readOnly: false,
    });

    // 2. GET /api/auth/session
    const sessionRes = await fetch(`${url}/api/auth/session`);
    expect(sessionRes.status).toBe(200);
    const sessionJson = (await sessionRes.json()) as ApiSuccessEnvelope<ServerAuthSessionStatus>;
    expect(sessionJson.data).toEqual({
      authRequired: false,
      authenticated: true,
      readOnly: false,
    });

    // 3 & 4. POST /api/auth/login & /api/auth/logout in open mode
    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: '' }),
    });
    expect(loginRes.status).toBe(200);
    const logoutRes = await fetch(`${url}/api/auth/logout`, { method: 'POST' });
    expect(logoutRes.status).toBe(200);

    // 6. GET /api/runtime/config
    const cfgRes = await fetch(`${url}/api/runtime/config`);
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as ApiSuccessEnvelope<AppRuntimeConfig>;
    expect(cfgBody.data.runtimeKind).toBe('server');
    expect(cfgBody.data.authRequired).toBe(false);
    expect(cfgBody.data.readOnly).toBe(false);

    // 7. PATCH /api/runtime/config
    const patchRes = await fetch(`${url}/api/runtime/config`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pollIntervalMs: 8000 }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as ApiSuccessEnvelope<AppRuntimeConfig>;
    expect(patchBody.data.pollIntervalMs).toBe(8000);

    // 8. GET /api/cluster/snapshot
    const snapRes = await fetch(`${url}/api/cluster/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as ApiSuccessEnvelope<GlobalClusterSnapshot>;
    const directSnap = await handle.service.getClusterSnapshot();
    expect(snapBody.data.hosts.map((h) => h.id)).toEqual(directSnap.hosts.map((h) => h.id));
    expect(snapBody.data.bots.map((b) => b.id)).toEqual(directSnap.bots.map((b) => b.id));
    expect(snapBody.data.channels.map((c) => c.id)).toEqual(directSnap.channels.map((c) => c.id));

    // 9. GET /api/cluster/interbot-messages
    const interbotRes = await fetch(`${url}/api/cluster/interbot-messages`);
    expect(interbotRes.status).toBe(200);
    const interbotBody = (await interbotRes.json()) as ApiSuccessEnvelope<readonly unknown[]>;
    expect(interbotBody.data).toEqual(await handle.service.getAllInterBotMessages());

    // 10. GET /api/cluster/global-tokens
    const tokensRes = await fetch(`${url}/api/cluster/global-tokens`);
    expect(tokensRes.status).toBe(200);
    const tokensBody = (await tokensRes.json()) as ApiSuccessEnvelope<TokenUsageMetric>;
    expect(tokensBody.data.byModel.length).toBeGreaterThan(0);

    // 11. GET /api/channels/:channelId/overview
    const firstChannel = snapBody.data.channels[0];
    expect(firstChannel).toBeDefined();
    const chRes = await fetch(
      `${url}/api/channels/${encodeURIComponent(firstChannel.id)}/overview`,
    );
    expect(chRes.status).toBe(200);
    const chBody = (await chRes.json()) as ApiSuccessEnvelope<ChannelOverviewBundle>;
    expect(chBody.data.channel.id).toBe(firstChannel.id);

    // 12-16. Bot detail, conversation-page, trace-page, subagent-tree, subagent-session
    const firstBot = snapBody.data.bots[0];
    expect(firstBot).toBeDefined();
    const encodedBotId = encodeURIComponent(firstBot.id);

    const detailRes = await fetch(`${url}/api/bots/${encodedBotId}/detail`);
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as ApiSuccessEnvelope<BotDetailBundle>;
    expect(detailBody.data.liveSession.botId).toBe(firstBot.id);
    expect(detailBody.data.config.botId).toBe(firstBot.id);

    const convRes = await fetch(
      `${url}/api/bots/${encodedBotId}/conversation-page?filterKind=all&limit=10`,
    );
    expect(convRes.status).toBe(200);
    const convBody = (await convRes.json()) as ApiSuccessEnvelope<ConversationPageDetail>;
    expect(convBody.data.botId).toBe(firstBot.id);

    const traceRes = await fetch(
      `${url}/api/bots/${encodedBotId}/trace-page?page=1&pageSize=10&status=all`,
    );
    expect(traceRes.status).toBe(200);
    const traceBody = (await traceRes.json()) as ApiSuccessEnvelope<TracePageResult>;
    expect(traceBody.data.botId).toBe(firstBot.id);

    const treeRes = await fetch(`${url}/api/bots/${encodedBotId}/subagent-tree?scope=all`);
    expect(treeRes.status).toBe(200);
    const treeBody = (await treeRes.json()) as ApiSuccessEnvelope<readonly SubagentTaskNode[]>;
    expect(treeBody.data.length).toBeGreaterThan(0);

    const firstChild = treeBody.data[0];
    const childRes = await fetch(
      `${url}/api/bots/${encodedBotId}/subagents/${encodeURIComponent(firstChild.childId)}`,
    );
    expect(childRes.status).toBe(200);
    const childBody = (await childRes.json()) as ApiSuccessEnvelope<SubagentSessionDetail>;
    expect(childBody.data.node.childId).toBe(firstChild.childId);

    // 5. GET /api/events (SSE) + 17. POST /api/hosts/scan-local
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${url}/api/events`, { signal: sseAbort.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body?.getReader();
    expect(reader).toBeDefined();

    const scanRes = await fetch(`${url}/api/hosts/scan-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local' }),
    });
    expect(scanRes.status).toBe(200);

    const decoder = new TextDecoder();
    let sseBuffer = '';
    for (let i = 0; i < 6 && !sseBuffer.includes('event: cluster-updated'); i += 1) {
      const chunk = await reader!.read();
      if (chunk.done) break;
      sseBuffer += decoder.decode(chunk.value, { stream: true });
    }
    sseAbort.abort();
    expect(sseBuffer).toContain('event: cluster-updated');
    expect(sseBuffer).toContain('"reason":"scan"');

    // 18. GET /api/ssh/candidates
    const candRes = await fetch(`${url}/api/ssh/candidates`);
    expect(candRes.status).toBe(200);
    const candBody = (await candRes.json()) as ApiSuccessEnvelope<readonly SshCandidateHost[]>;
    expect(candBody.data.some((item) => item.alias === 'test-node')).toBe(true);

    // 19, 20, 21. SSH test-connection, add host, remove host
    const sshInput = {
      alias: 'loopback-fixture',
      host: '127.0.0.1',
      port: 2222,
      user: 'tester',
      authMethod: 'ssh-agent' as const,
      potsHome: fixture.potsHome,
      fromSshConfig: false,
    };
    const testSshRes = await fetch(`${url}/api/ssh/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sshInput),
    });
    expect(testSshRes.status).toBe(200);
    const testSshBody = (await testSshRes.json()) as ApiSuccessEnvelope<SshTestResult>;
    expect(testSshBody.data.ok).toBe(true);

    const addSshRes = await fetch(`${url}/api/ssh/hosts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sshInput),
    });
    expect(addSshRes.status).toBe(200);
    const addSshBody = (await addSshRes.json()) as ApiSuccessEnvelope<{ host: { id: string } }>;
    const addedHostId = addSshBody.data.host.id;

    const delSshRes = await fetch(
      `${url}/api/ssh/hosts/${encodeURIComponent(addedHostId)}`,
      { method: 'DELETE' },
    );
    expect(delSshRes.status).toBe(200);

    // 22 & 23. Ops restart routes (verify route dispatch on isolated fixture)
    const restartBotRes = await fetch(
      `${url}/api/ops/bots/${encodedBotId}/restart`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    expect(restartBotRes.status).toBe(200);

    const restartGwRes = await fetch(`${url}/api/ops/hosts/local/restart-gateway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(restartGwRes.status).toBe(200);

    // Static assets, SPA fallback, unknown API 404, body size limit
    const indexRes = await fetch(`${url}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('cache-control')).toBe('no-cache');
    expect(indexRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    const spaRes = await fetch(`${url}/bots/some-client-route`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('<div id="root">');

    const assetRes = await fetch(`${url}/assets/app-1234.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toContain('immutable');

    const unknownApiRes = await fetch(`${url}/api/does-not-exist`);
    expect(unknownApiRes.status).toBe(404);
    const unknownApiBody = (await unknownApiRes.json()) as ApiErrorEnvelope;
    expect(unknownApiBody.ok).toBe(false);
    expect(unknownApiBody.error.code).toBe('ERR_NOT_FOUND');

    const hugePayload = JSON.stringify({ token: 'x'.repeat(270_000) });
    const hugeRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugePayload,
    });
    expect(hugeRes.status).toBe(400);
    const hugeBody = (await hugeRes.json()) as ApiErrorEnvelope;
    expect(hugeBody.error.code).toBe('ERR_INVALID_INPUT');
  });

  it('enforces POTS_UI_AUTH_TOKEN with Cookie, Bearer, CSRF guard, and logout revocation', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-full-', withGateway: true });
    fixtures.push(fixture);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-http-auth-'));
    tempDirs.push(tmpRoot);
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });

    const secretToken = 'run06-super-secret-token-value-123456';
    const handle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir,
      homeDir: tmpRoot,
      loginFailureDelayMs: 60,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_USER_DATA_DIR: userDataDir,
        POTS_UI_AUTH_TOKEN: secretToken,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });
    servers.push(handle);
    const { url } = await handle.listen();

    // Unauthenticated health & session succeed
    const healthRes = await fetch(`${url}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { authRequired: boolean };
    expect(healthBody.authRequired).toBe(true);

    const sessionBefore = (await (await fetch(`${url}/api/auth/session`)).json()) as ApiSuccessEnvelope<ServerAuthSessionStatus>;
    expect(sessionBefore.data).toEqual({
      authRequired: true,
      authenticated: false,
      readOnly: false,
    });

    // Protected routes & SSE reject unauthenticated calls with 401
    for (const protectedPath of ['/api/cluster/snapshot', '/api/runtime/config', '/api/events']) {
      const res = await fetch(`${url}${protectedPath}`);
      expect(res.status).toBe(401);
      const err = (await res.json()) as ApiErrorEnvelope;
      expect(err.error.code).toBe('ERR_UNAUTHORIZED');
    }

    // Wrong token fails with delay and 401
    const startedAt = Date.now();
    const badLogin = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token' }),
    });
    expect(badLogin.status).toBe(401);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(50);

    // Valid login sets HttpOnly SameSite=Strict cookie
    const goodLogin = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secretToken }),
    });
    expect(goodLogin.status).toBe(200);
    const setCookie = goodLogin.headers.get('set-cookie');
    expect(setCookie).toContain('pots_ui_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    const cookiePair = extractCookiePair(setCookie);

    // Cookie allows GET
    const authedSnap = await fetch(`${url}/api/cluster/snapshot`, {
      headers: { Cookie: cookiePair },
    });
    expect(authedSnap.status).toBe(200);

    // Cookie POST without application/json is blocked by CSRF guard
    const csrfBlocked = await fetch(`${url}/api/hosts/scan-local`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(csrfBlocked.status).toBe(400);

    // Cookie POST with application/json succeeds
    const csrfAllowed = await fetch(`${url}/api/hosts/scan-local`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(csrfAllowed.status).toBe(200);

    // Logout revokes session
    const logoutRes = await fetch(`${url}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const afterLogout = await fetch(`${url}/api/cluster/snapshot`, {
      headers: { Cookie: cookiePair },
    });
    expect(afterLogout.status).toBe(401);

    // Bearer token bypasses cookie login
    const bearerRes = await fetch(`${url}/api/runtime/config`, {
      headers: { Authorization: `Bearer ${secretToken}` },
    });
    expect(bearerRes.status).toBe(200);
    const bearerCfg = (await bearerRes.json()) as ApiSuccessEnvelope<AppRuntimeConfig>;
    expect(bearerCfg.data.authRequired).toBe(true);
  });

  it('enforces POTS_UI_READ_ONLY=1, POTS_UI_PROTECT_REAL_HOME=1, and redacts sensitive error details', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-full-', withGateway: true });
    fixtures.push(fixture);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-http-ro-'));
    tempDirs.push(tmpRoot);
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });

    const roHandle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir,
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_USER_DATA_DIR: userDataDir,
        POTS_UI_READ_ONLY: '1',
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });
    servers.push(roHandle);
    const { url: roUrl } = await roHandle.listen();

    // Read-only queries & scan-local succeed
    expect((await fetch(`${roUrl}/api/cluster/snapshot`)).status).toBe(200);
    expect(
      (
        await fetch(`${roUrl}/api/hosts/scan-local`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(200);

    // All 6 mutating/ops endpoints return 403 ERR_READ_ONLY
    const dummySsh = {
      alias: 'ro-host',
      host: '198.51.100.10',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: '~/.pots',
      fromSshConfig: false,
    };
    const blockedRequests: readonly { method: string; path: string; body?: unknown }[] = [
      { method: 'PATCH', path: '/api/runtime/config', body: { pollIntervalMs: 6000 } },
      { method: 'POST', path: '/api/ssh/test-connection', body: dummySsh },
      { method: 'POST', path: '/api/ssh/hosts', body: dummySsh },
      { method: 'DELETE', path: '/api/ssh/hosts/ssh-any' },
      { method: 'POST', path: '/api/ops/bots/coordinator/restart', body: {} },
      { method: 'POST', path: '/api/ops/hosts/local/restart-gateway', body: {} },
    ];
    for (const item of blockedRequests) {
      const res = await fetch(`${roUrl}${item.path}`, {
        method: item.method,
        headers: { 'Content-Type': 'application/json' },
        ...(item.body !== undefined ? { body: JSON.stringify(item.body) } : {}),
      });
      expect(res.status).toBe(403);
      const err = (await res.json()) as ApiErrorEnvelope;
      expect(err.error.code).toBe('ERR_READ_ONLY');
    }

    // Error redaction: homeDir and high-entropy token must never leak in error envelope
    const fakeHomeDir = path.join(tmpRoot, 'fake-home');
    const fakeProdPots = path.join(fakeHomeDir, '.pots');
    fs.mkdirSync(fakeProdPots, { recursive: true });
    const guardHandle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir: path.join(tmpRoot, 'guard-ud'),
      homeDir: fakeHomeDir,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fakeProdPots,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });
    servers.push(guardHandle);
    const { url: guardUrl } = await guardHandle.listen();

    const prodGuardRes = await fetch(`${guardUrl}/api/ops/hosts/local/restart-gateway`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(prodGuardRes.status).toBe(403);
    const prodGuardErr = (await prodGuardRes.json()) as ApiErrorEnvelope;
    expect(prodGuardErr.error.code).toBe('ERR_PROTECTED_PRODUCTION_HOME');

    const leakyBotId = encodeURIComponent(`${fakeHomeDir}/secret-sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456`);
    const leakRes = await fetch(`${guardUrl}/api/bots/${leakyBotId}/detail`);
    expect(leakRes.status).toBe(404);
    const leakErr = (await leakRes.json()) as ApiErrorEnvelope;
    expect(leakErr.error.message).not.toContain(fakeHomeDir);
    expect(leakErr.error.message).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456');
    expect(leakErr.error.message).toContain('[secret]');
  });

  it('applies POTS_UI_TEST_FAIL_FIRST_SNAPSHOT and POTS_UI_TEST_STARTUP_DELAY_MS only in test mode', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-full-', withGateway: true });
    fixtures.push(fixture);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-http-inject-'));
    tempDirs.push(tmpRoot);
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });

    const testHandle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir,
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
        POTS_UI_TEST_FAIL_FIRST_SNAPSHOT: '1',
        POTS_UI_TEST_STARTUP_DELAY_MS: '180',
      },
    });
    servers.push(testHandle);
    const { url } = await testHandle.listen();

    // 1st snapshot fails with 500 ERR_IPC_UNAVAILABLE
    const first = await fetch(`${url}/api/cluster/snapshot`);
    expect(first.status).toBe(500);
    const firstErr = (await first.json()) as ApiErrorEnvelope;
    expect(firstErr.error.code).toBe('ERR_IPC_UNAVAILABLE');

    // 2nd snapshot waits >= 150ms and succeeds
    const t0 = Date.now();
    const second = await fetch(`${url}/api/cluster/snapshot`);
    const elapsed = Date.now() - t0;
    expect(second.status).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(150);

    // Non-test mode ignores injection env vars
    const prodService = new PotsBackendService({
      userDataDir: path.join(tmpRoot, 'prod-ud'),
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '0',
        POTS_UI_TEST_FAIL_FIRST_SNAPSHOT: '2',
        POTS_UI_TEST_STARTUP_DELAY_MS: '500',
      },
    });
    const t1 = Date.now();
    const snap = await prodService.getClusterSnapshot();
    expect(snap.hosts.length).toBeGreaterThan(0);
    expect(Date.now() - t1).toBeLessThan(400);
    prodService.dispose();
  });

  it('projects read-only .ssh via SshRuntimeSandbox without mutating source files and cleans up on dispose', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-full-', withGateway: true });
    fixtures.push(fixture);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-sandbox-'));
    tempDirs.push(tmpRoot);

    const roSshDir = path.join(tmpRoot, 'host-ssh-ro');
    const confD = path.join(roSshDir, 'conf.d');
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(confD, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const keyPath = path.join(roSshDir, 'id_ed25519');
    const mainConfigPath = path.join(roSshDir, 'config');
    const subConfigPath = path.join(confD, 'prod.conf');
    const knownHostsPath = path.join(roSshDir, 'known_hosts');

    const keyBytes = Buffer.from('FAKE-OPENSSH-KEY-MATERIAL-DO-NOT-MUTATE\n', 'utf8');
    const mainConfigBytes = Buffer.from(
      [
        'Include /Users/example/.ssh/conf.d/*.conf',
        'Host *',
        '  UseKeychain yes',
        '  AddKeysToAgent yes',
        '  IdentityAgent /nonexistent/macos/launchd.sock',
      ].join('\n') + '\n',
      'utf8',
    );
    const subConfigBytes = Buffer.from(
      [
        'Host prod-sandbox-node',
        '  HostName 127.0.0.1',
        '  User deploy',
        '  Port 2222',
        '  IdentityFile /Users/example/.ssh/id_ed25519',
      ].join('\n') + '\n',
      'utf8',
    );
    const knownHostsBytes = Buffer.from('198.51.100.10 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestSeed\n', 'utf8');

    fs.writeFileSync(keyPath, keyBytes);
    fs.writeFileSync(mainConfigPath, mainConfigBytes);
    fs.writeFileSync(subConfigPath, subConfigBytes);
    fs.writeFileSync(knownHostsPath, knownHostsBytes);

    // Wide file permissions (0644/0444) + read-only directories (0500) simulating Docker :ro mount
    fs.chmodSync(keyPath, 0o444);
    fs.chmodSync(mainConfigPath, 0o444);
    fs.chmodSync(subConfigPath, 0o444);
    fs.chmodSync(knownHostsPath, 0o444);
    fs.chmodSync(confD, 0o500);
    fs.chmodSync(roSshDir, 0o500);
    chmodRestore.push(
      { filePath: roSshDir, mode: 0o700 },
      { filePath: confD, mode: 0o700 },
      { filePath: keyPath, mode: 0o600 },
      { filePath: mainConfigPath, mode: 0o600 },
      { filePath: subConfigPath, mode: 0o600 },
      { filePath: knownHostsPath, mode: 0o600 },
    );

    const beforeStats = [keyPath, mainConfigPath, subConfigPath, knownHostsPath].map((p) => {
      const st = fs.statSync(p);
      return { path: p, mtimeMs: st.mtimeMs, mode: st.mode & 0o777, content: fs.readFileSync(p) };
    });

    const argsDump = path.join(tmpRoot, 'sandbox-ssh-args.txt');
    const fakeSshBin = createFakeSshBin(tmpRoot, argsDump);

    const service = new PotsBackendService({
      userDataDir,
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_SSH_DIR: roSshDir,
        POTS_UI_SSH_BIN: fakeSshBin,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const candidates = await service.getSshCandidates();
    const matched = candidates.find((c) => c.alias === 'prod-sandbox-node');
    expect(matched).toBeDefined();
    expect(matched?.identityFile).toBe('~/.ssh/id_ed25519');
    expect(matched?.authMethod).toBe('identity-file');

    const sandboxDir = service.getSshSandbox().getSandboxDir();
    expect(fs.existsSync(sandboxDir)).toBe(true);
    expect(fs.statSync(sandboxDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(sandboxDir, 'id_ed25519')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(sandboxDir, 'config')).mode & 0o777).toBe(0o600);

    const sanitizedMainConfig = fs.readFileSync(path.join(sandboxDir, 'config'), 'utf8');
    expect(sanitizedMainConfig).toContain('IgnoreUnknown UseKeychain,AddKeysToAgent');
    expect(sanitizedMainConfig).toContain(`${sandboxDir}/conf.d/*.conf`);
    expect(sanitizedMainConfig).not.toContain('IdentityAgent /nonexistent/macos/launchd.sock');

    const sanitizedSubConfig = fs.readFileSync(path.join(sandboxDir, 'conf.d', 'prod.conf'), 'utf8');
    expect(sanitizedSubConfig).toContain(`IdentityFile ${sandboxDir}/id_ed25519`);

    const probeResult = await service.testSshConnection({
      alias: 'prod-sandbox-node',
      host: '127.0.0.1',
      port: 2222,
      user: 'deploy',
      authMethod: 'identity-file',
      identityFile: '~/.ssh/id_ed25519',
      potsHome: fixture.potsHome,
      fromSshConfig: true,
    });
    expect(probeResult.ok).toBe(true);

    const recordedArgs = fs.readFileSync(argsDump, 'utf8').split('\n');
    expect(recordedArgs).toContain('-F');
    expect(recordedArgs).toContain(path.join(sandboxDir, 'config'));
    expect(recordedArgs).toContain(`UserKnownHostsFile=${path.join(sandboxDir, 'known_hosts')}`);
    expect(recordedArgs).toContain('StrictHostKeyChecking=accept-new');
    expect(recordedArgs).toContain(path.join(sandboxDir, 'id_ed25519'));

    // Source files must remain 100% untouched (mtime, mode, content)
    for (const prev of beforeStats) {
      const st = fs.statSync(prev.path);
      expect(st.mtimeMs).toBe(prev.mtimeMs);
      expect(st.mode & 0o777).toBe(prev.mode);
      expect(fs.readFileSync(prev.path).equals(prev.content)).toBe(true);
    }

    // Dispose cleans up sandbox completely
    service.dispose();
    expect(fs.existsSync(sandboxDir)).toBe(false);
  });

  it('closes TCP connection on oversized multi-chunk body, revokes SSE on logout, and closes idle keep-alive promptly', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-http-r2-', withGateway: false });
    fixtures.push(fixture);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-http-r2-'));
    tempDirs.push(tmpRoot);
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });

    const secretToken = 'run06-r2-secret-token-abcdef';
    const handle = createPotsHttpServer({
      host: '127.0.0.1',
      port: 0,
      userDataDir,
      homeDir: tmpRoot,
      loginFailureDelayMs: 10,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_USER_DATA_DIR: userDataDir,
        POTS_UI_AUTH_TOKEN: secretToken,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });
    servers.push(handle);
    const { port, url } = await handle.listen();

    // BLK-01: 500 KB multi-chunk body must return 400 + Connection: close and close socket
    const oversizedOutcome = await new Promise<{ readonly responseText: string; readonly closedByServer: boolean }>(
      (resolve, reject) => {
        const body = 'A'.repeat(500_000);
        const sock = net.connect(port, '127.0.0.1', () => {
          sock.write(
            `POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: keep-alive\r\n\r\n` +
              body,
          );
        });
        let responseText = '';
        let closedByServer = false;
        const timer = setTimeout(() => {
          sock.destroy();
          resolve({ responseText, closedByServer });
        }, 1500);
        sock.on('data', (chunk) => {
          responseText += chunk.toString('utf8');
        });
        sock.on('close', () => {
          closedByServer = true;
          clearTimeout(timer);
          resolve({ responseText, closedByServer });
        });
        sock.on('error', (err) => {
          // ECONNRESET / EPIPE after server destroys socket on oversized upload is expected
          if (responseText.includes('ERR_INVALID_INPUT')) {
            closedByServer = true;
            clearTimeout(timer);
            resolve({ responseText, closedByServer });
            return;
          }
          clearTimeout(timer);
          reject(err);
        });
      },
    );
    expect(oversizedOutcome.responseText).toContain('400 Bad Request');
    expect(oversizedOutcome.responseText).toContain('ERR_INVALID_INPUT');
    expect(oversizedOutcome.responseText.toLowerCase()).toContain('connection: close');
    expect(oversizedOutcome.closedByServer).toBe(true);

    // BLK-02: Logout immediately terminates bound SSE stream
    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secretToken }),
    });
    expect(loginRes.status).toBe(200);
    const cookiePair = extractCookiePair(loginRes.headers.get('set-cookie'));

    const sseRes = await fetch(`${url}/api/events`, {
      headers: { Cookie: cookiePair },
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);

    const logoutRes = await fetch(`${url}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    expect(logoutRes.status).toBe(200);

    handle.broadcastClusterEvent({ updatedAt: Date.now(), reason: 'scan' });
    const afterLogout = await reader.read();
    expect(afterLogout.done).toBe(true);

    // NB-02: Server close must not block on idle Keep-Alive sockets
    const idleSock = net.connect(port, '127.0.0.1', () => {
      idleSock.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');
    });
    await new Promise<void>((resolve) => {
      idleSock.once('data', () => resolve());
    });
    const closeStart = Date.now();
    await handle.close();
    servers.pop();
    expect(Date.now() - closeStart).toBeLessThan(500);
    idleSock.destroy();
  });

  it('generates fallback sandbox config for default OpenSSH keys without config and rewrites quoted ~/.ssh paths', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-fallback-'));
    tempDirs.push(tmpRoot);

    // Case 1: No config file at all, only read-only id_ed25519
    const noConfigDir = path.join(tmpRoot, 'ssh-no-config');
    fs.mkdirSync(noConfigDir, { recursive: true });
    const keyFile = path.join(noConfigDir, 'id_ed25519');
    fs.writeFileSync(keyFile, 'FAKE-KEY-NO-CONFIG\n', { mode: 0o444 });
    fs.chmodSync(noConfigDir, 0o500);
    chmodRestore.push(
      { filePath: noConfigDir, mode: 0o700 },
      { filePath: keyFile, mode: 0o600 },
    );

    const noCfgService = new PotsBackendService({
      userDataDir: path.join(tmpRoot, 'ud-1'),
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_SSH_DIR: noConfigDir,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
      },
    });
    const preparedNoCfg = noCfgService.getSshSandbox().prepare();
    expect(preparedNoCfg.active).toBe(true);
    expect(preparedNoCfg.effectiveConfigPath).toBeDefined();
    expect(fs.existsSync(preparedNoCfg.effectiveConfigPath!)).toBe(true);
    const minimalCfgText = fs.readFileSync(preparedNoCfg.effectiveConfigPath!, 'utf8');
    expect(minimalCfgText).toContain(`IdentityFile ${preparedNoCfg.sandboxDir}/id_ed25519`);

    if (fs.existsSync('/usr/bin/ssh')) {
      const sshG = execFileSync(
        '/usr/bin/ssh',
        ['-G', '-F', preparedNoCfg.effectiveConfigPath!, 'deploy@198.51.100.20'],
        { encoding: 'utf8' },
      );
      expect(sshG).toContain(`identityfile ${preparedNoCfg.sandboxDir}/id_ed25519`);
    }
    noCfgService.dispose();

    // Case 2: Quoted IdentityFile "~/.ssh/id_ed25519"
    const quotedDir = path.join(tmpRoot, 'ssh-quoted');
    fs.mkdirSync(quotedDir, { recursive: true });
    fs.writeFileSync(path.join(quotedDir, 'id_ed25519'), 'FAKE-KEY-QUOTED\n', { mode: 0o600 });
    fs.writeFileSync(
      path.join(quotedDir, 'config'),
      ['Host quoted-host', '  HostName 198.51.100.30', '  IdentityFile "~/.ssh/id_ed25519"'].join('\n') + '\n',
      { mode: 0o600 },
    );
    const quotedService = new PotsBackendService({
      userDataDir: path.join(tmpRoot, 'ud-2'),
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_SSH_DIR: quotedDir,
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
        POTS_UI_TEST_MODE: '1',
      },
    });
    const preparedQuoted = quotedService.getSshSandbox().prepare();
    const quotedCfgText = fs.readFileSync(preparedQuoted.effectiveConfigPath!, 'utf8');
    expect(quotedCfgText).toContain(`IdentityFile "${preparedQuoted.sandboxDir}/id_ed25519"`);
    const candidates = await quotedService.getSshCandidates();
    expect(candidates.find((c) => c.alias === 'quoted-host')?.identityFile).toBe('~/.ssh/id_ed25519');
    quotedService.dispose();
  });
});
