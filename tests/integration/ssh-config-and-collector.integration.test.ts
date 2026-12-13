import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  inspectGatewayProcess,
  isProcessAlive,
  probeControlSocketGet,
  resolveControlSocketPath,
} from '../../src/main/collectors/localCollector.js';
import { extractIpcErrorCode } from '../../src/shared/ipcChannels.js';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import {
  createPotsFixture,
  FIXTURE_CANARY_SECRETS,
  type PotsFixtureHandle,
} from '../fixtures/createPotsFixture.js';

describe('ssh-config-and-collector integration', () => {
  const handles: PotsFixtureHandle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.cleanup();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('parses ~/.ssh/config recursively with Include, wildcards, cycle guard, and First-Match-Wins semantics', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-cfg-'));
    tempDirs.push(tmpRoot);
    const sshDir = path.join(tmpRoot, 'ssh');
    const confD = path.join(sshDir, 'conf.d');
    const userDataDir = path.join(tmpRoot, 'user-data');
    fs.mkdirSync(confD, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    // 包含循环 Include 与 First-Match-Wins 验证
    fs.writeFileSync(
      path.join(confD, '01-prod.conf'),
      [
        'Include ../config',
        'Host gpu-box',
        '  HostName 198.51.100.10',
        '  User firstuser',
        '  Port 2222',
        '  IdentityFile ~/.ssh/id_gpu_first',
        '',
        'Host *.wildcard-ignore !excluded-host',
        '  User ignoreduser',
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(sshDir, 'config'),
      [
        'Include conf.d/*.conf',
        '',
        'Host gpu-box',
        '  HostName 203.0.113.99',
        '  User seconduser',
        '  Port 2299',
        '',
        'Host edge-node',
        '  HostName 192.0.2.42',
        '',
        'Host abs-key-node',
        '  HostName 198.51.100.77',
        `  IdentityFile ${path.join(tmpRoot, '.ssh', 'id_abs_ed25519')}`,
        '',
        'Host *',
        '  User fallbackuser',
        '  Port 2200',
      ].join('\n'),
      'utf8',
    );

    const service = new PotsBackendService({
      userDataDir,
      homeDir: tmpRoot,
      env: {
        ...process.env,
        POTS_UI_SSH_CONFIG_PATH: path.join(sshDir, 'config'),
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const candidates = await service.getSshCandidates();
    expect(candidates.map((c) => c.alias)).toEqual(['gpu-box', 'edge-node', 'abs-key-node']);

    const gpuBox = candidates.find((c) => c.alias === 'gpu-box');
    expect(gpuBox?.host).toBe('198.51.100.10');
    expect(gpuBox?.user).toBe('firstuser');
    expect(gpuBox?.port).toBe(2222);
    expect(gpuBox?.authMethod).toBe('identity-file');
    expect(gpuBox?.identityFile).toBe('~/.ssh/id_gpu_first');

    const absKeyNode = candidates.find((c) => c.alias === 'abs-key-node');
    expect(absKeyNode?.authMethod).toBe('identity-file');
    expect(absKeyNode?.identityFile).toBe('~/.ssh/id_abs_ed25519');

    const edgeNode = candidates.find((c) => c.alias === 'edge-node');
    expect(edgeNode?.host).toBe('192.0.2.42');
    expect(edgeNode?.user).toBe('fallbackuser');
    expect(edgeNode?.port).toBe(2200);
    expect(edgeNode?.authMethod).toBe('ssh-agent');
  });

  it('rejects OpenSSH argument injection and path traversal with ERR_INVALID_INPUT', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-inj-'));
    tempDirs.push(tmpRoot);

    const service = new PotsBackendService({
      userDataDir: tmpRoot,
      homeDir: tmpRoot,
      env: { ...process.env, POTS_UI_TEST_MODE: '1', POTS_UI_PROTECT_REAL_HOME: '1' },
    });

    const maliciousCases = [
      {
        alias: 'bad-host-opt',
        host: '-oProxyCommand=touch /tmp/pwn',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent' as const,
        potsHome: '~/.pots',
        fromSshConfig: false,
      },
      {
        alias: 'bad-user-opt',
        host: '198.51.100.12',
        port: 22,
        user: '-oUser=root',
        authMethod: 'ssh-agent' as const,
        potsHome: '~/.pots',
        fromSshConfig: false,
      },
      {
        alias: 'bad-path-traversal',
        host: '198.51.100.12',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent' as const,
        potsHome: '~/.pots/../../etc',
        fromSshConfig: false,
      },
      {
        alias: 'bad-key-opt',
        host: '198.51.100.12',
        port: 22,
        user: 'ops',
        authMethod: 'identity-file' as const,
        identityFile: '-oProxyCommand=id',
        potsHome: '~/.pots',
        fromSshConfig: false,
      },
    ];

    for (const input of maliciousCases) {
      let caught: unknown;
      try {
        await service.testSshConnection(input);
      } catch (err) {
        caught = err;
      }
      expect(extractIpcErrorCode(caught)).toBe('ERR_INVALID_INPUT');
    }
  });

  it('executes 3-step probe, zero-plugin remote node snapshot collection, and isolates per-host timeouts without blocking local scan', async () => {
    const localFixture = await createPotsFixture({ prefix: 'pots-ssh-local-', withGateway: true });
    handles.push(localFixture);
    const remoteFixture = await createPotsFixture({ prefix: 'pots-ssh-remote-', withGateway: true });
    handles.push(remoteFixture);

    const mockSshScript = path.join(localFixture.rootDir, 'mock-ssh.sh');
    // 根据目标主机名路由：198.51.100.20 执行真实本地回环 sh -s；198.51.100.99 模拟超时卡死
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        'for arg in "$@"; do',
        '  case "$arg" in',
        '    *@198.51.100.99)',
        '      sleep 10',
        '      exit 1',
        '      ;;',
        '  esac',
        'done',
        'exec /bin/sh -s',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: localFixture.userDataDir,
      homeDir: os.homedir(),
      sshTimeoutMs: 2500,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: localFixture.potsHome,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const probeResult = await service.testSshConnection({
      alias: 'remote-box',
      host: '198.51.100.20',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });

    expect(probeResult.ok).toBe(true);
    expect(probeResult.steps).toHaveLength(3);
    expect(probeResult.steps.every((s) => s.status === 'ok')).toBe(true);
    expect(probeResult.gatewayPid).toBe(remoteFixture.gatewayPid);
    expect(probeResult.discoveredBotNames).toEqual(['alpha-bot', 'beta-bot']);

    const added = await service.addSshHost({
      alias: 'remote-box',
      host: '198.51.100.20',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });
    expect(added.host.connectionMode).toBe('ssh');
    expect(added.host.reachability).toBe('online');
    expect(added.addedBots.length).toBe(2);

    // 验证 ssh-hosts.json 权限为 0o600
    const persistedMode = fs.statSync(path.join(localFixture.userDataDir, 'ssh-hosts.json')).mode & 0o777;
    expect(persistedMode).toBe(0o600);

    // 添加一台超时主机，验证单机降级且不阻塞本机与其他远端主机采集
    await service.addSshHost({
      alias: 'slow-box',
      host: '198.51.100.99',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });

    const snapshot = await service.getClusterSnapshot();
    const localHost = snapshot.hosts.find((h) => h.id === 'local');
    const remoteHost = snapshot.hosts.find((h) => h.alias === 'remote-box');
    const slowHost = snapshot.hosts.find((h) => h.alias === 'slow-box');
    expect(localHost?.reachability).toBe('online');
    expect(localHost?.collectionStatus).toBe('ok');
    expect(localHost?.collectionError).toBeUndefined();
    expect(remoteHost?.reachability).toBe('online');
    expect(remoteHost?.collectionStatus).toBe('ok');
    expect(remoteHost?.collectionError).toBeUndefined();
    expect(slowHost?.reachability).toBe('offline');
    expect(slowHost?.collectionStatus).toBe('error');
    expect(slowHost?.collectionError?.code).toBe('ERR_SSH_TIMEOUT');
    if (!slowHost) {
      throw new Error('Expected slow-box host to exist');
    }

    await service.removeSshHost(slowHost.id);
    const afterRemove = await service.getClusterSnapshot();
    expect(afterRemove.hosts.some((h) => h.alias === 'slow-box')).toBe(false);
  });

  it('supports full remote SSH observability, camelCase redaction, orphaned .restarting recovery, remote bot restart with recovery wait, and remote gateway restart', async () => {
    const emptyLocalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-empty-local-'));
    tempDirs.push(emptyLocalDir);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-ssh-full-',
      withGateway: true,
      includeSecretCanaries: true,
    });
    handles.push(remoteFixture);

    const remoteAlphaBotJsonPath = path.join(remoteFixture.primaryBotDir, 'bot.json');
    const camelCanaryApiKey = ['camel', 'ApiKey', 'Value', '99887766'].join('_');
    const camelCanaryWebhook = ['camel', 'Webhook', 'Secret', '55443322'].join('_');
    const camelCanaryClient = ['camel', 'Client', 'Secret', '11223344'].join('_');
    const camelCanaryPrivate = ['camel', 'Private', 'Key', '66778899'].join('_');
    const camelCanaryAccess = ['camel', 'Access', 'Key', '33445566'].join('_');
    const parsedAlphaJson = JSON.parse(fs.readFileSync(remoteAlphaBotJsonPath, 'utf8')) as Record<
      string,
      unknown
    >;
    parsedAlphaJson.apiKey = camelCanaryApiKey;
    parsedAlphaJson.webhookSecret = camelCanaryWebhook;
    parsedAlphaJson.clientSecret = camelCanaryClient;
    parsedAlphaJson.privateKey = camelCanaryPrivate;
    parsedAlphaJson.accessKey = camelCanaryAccess;
    fs.writeFileSync(remoteAlphaBotJsonPath, `${JSON.stringify(parsedAlphaJson, null, 2)}\n`, 'utf8');

    const orphanHiddenDir = path.join(remoteFixture.potsHome, 'bots', '.restarting-orphan-bot');
    const orphanRestoredDir = path.join(remoteFixture.potsHome, 'bots', 'orphan-bot');
    fs.mkdirSync(orphanHiddenDir, { recursive: true });
    fs.writeFileSync(
      path.join(orphanHiddenDir, 'bot.json'),
      JSON.stringify({
        name: 'orphan-bot',
        model: 'agy/gemini-4-hydrogen',
        thinking: 'low',
        judge: 'off',
        channels: [],
      }),
      'utf8',
    );

    const mockSshScript = path.join(emptyLocalDir, 'mock-ssh.sh');
    fs.writeFileSync(mockSshScript, '#!/bin/sh\nexec /bin/sh -s\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    const service = new PotsBackendService({
      userDataDir: remoteFixture.userDataDir,
      homeDir: os.homedir(),
      sshTimeoutMs: 10_000,
      opsStopWaitMs: 6000,
      opsStartWaitMs: 8000,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: emptyLocalDir,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const added = await service.addSshHost({
      alias: 'remote-full',
      host: '198.51.100.30',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });

    expect(fs.existsSync(orphanHiddenDir)).toBe(false);
    expect(fs.existsSync(orphanRestoredDir)).toBe(true);

    const snapshot = await service.getClusterSnapshot();
    const remoteAlpha = snapshot.bots.find((b) => b.folderId === 'alpha-bot');
    expect(remoteAlpha).toBeDefined();
    if (!remoteAlpha) {
      throw new Error('Expected remote alpha-bot in snapshot');
    }
    expect(remoteAlpha.hostId).toBe(added.host.id);
    expect(remoteAlpha.totalSubagentsCount).toBe(4);
    expect(remoteAlpha.tokenSummary24h.totalInputTokens).toBeGreaterThan(0);

    const detail = await service.getBotDetail(remoteAlpha.id);
    expect(detail.history.pages.map((p) => p.pageIndex)).toEqual([2, 1]);
    expect(detail.history.pages[0].isCurrent).toBe(true);
    expect(detail.traces.length).toBeGreaterThan(0);
    expect(detail.subagentTree.length).toBeGreaterThan(0);
    expect(detail.submissions).toHaveLength(5);
    expect(detail.config.agentsMd).toContain('Primary fixture bot');
    expect(detail.config.notesMd).toContain('Active working context on page 2');
    expect(detail.channelPlaces.length).toBeGreaterThan(0);
    expect(detail.channelMessages.length).toBeGreaterThan(0);
    expect(detail.tokenUsage.byModel.length).toBeGreaterThan(0);

    const parsedRedactedBotJson = JSON.parse(detail.config.rawBotJson) as Record<string, unknown>;
    expect(parsedRedactedBotJson.apiKey).toBe('[secret]');
    expect(parsedRedactedBotJson.webhookSecret).toBe('[secret]');
    expect(parsedRedactedBotJson.clientSecret).toBe('[secret]');
    expect(parsedRedactedBotJson.privateKey).toBe('[secret]');
    expect(parsedRedactedBotJson.accessKey).toBe('[secret]');

    const defaultPage = await service.getConversationPageDetail(remoteAlpha.id);
    expect(defaultPage.pages.map((p) => p.pageIndex)).toEqual([2, 1]);
    expect(defaultPage.activePage.pageIndex).toBe(2);
    expect(defaultPage.activePage.isCurrent).toBe(true);

    const errorPage = await service.getConversationPageDetail(remoteAlpha.id, {
      pageIndex: 2,
      filterKind: 'error',
    });
    expect(errorPage.entries).toHaveLength(1);
    expect(errorPage.entries[0].toolCalls[0].source).toBe('agy-native');

    const activeTree = await service.getSubagentTree(remoteAlpha.id, { scope: 'active' });
    expect(activeTree).toHaveLength(1);
    const c3Session = await service.getSubagentSessionDetail(remoteAlpha.id, 'c3');
    expect(c3Session.ancestryBreadcrumbs.map((b) => b.conversationId)).toEqual([1, 101, 202, 303]);
    expect(c3Session.entries.length).toBeGreaterThanOrEqual(2);
    expect(c3Session.tasks.length).toBeGreaterThan(0);
    expect(c3Session.traces.some((t) => t.traceId === 'trace-c3-1')).toBe(true);

    const globalTokens = await service.getGlobalTokensMetric();
    expect(globalTokens.byModel.length).toBeGreaterThan(0);
    expect(globalTokens.hourly24h.length).toBeGreaterThan(0);

    const remoteChannel = snapshot.channels.find((c) => c.placeAddress === 'discord:#1000001');
    expect(remoteChannel).toBeDefined();
    if (remoteChannel) {
      const overview = await service.getChannelOverview(remoteChannel.id);
      expect(overview.places.length).toBeGreaterThan(0);
      expect(overview.recentMessages.length).toBeGreaterThan(0);
      expect(overview.siblingEndpoints.some((ep) => ep.id === remoteChannel.id)).toBe(true);
    }

    const serializedAll = JSON.stringify({
      snapshot,
      detail,
      defaultPage,
      c3Session,
      globalTokens,
    });
    for (const secretValue of [
      ...Object.values(FIXTURE_CANARY_SECRETS),
      camelCanaryApiKey,
      camelCanaryWebhook,
      camelCanaryClient,
      camelCanaryPrivate,
      camelCanaryAccess,
    ]) {
      expect(serializedAll).not.toContain(secretValue);
    }

    const botJsonBefore = fs.readFileSync(remoteAlphaBotJsonPath);
    const botStatBefore = fs.statSync(remoteAlphaBotJsonPath);
    const socketPath = resolveControlSocketPath(remoteFixture.primaryBotDir);
    const statusBefore = await probeControlSocketGet<{ readonly bootSeq?: number }>(
      socketPath,
      '/status',
      1000,
    );
    expect(statusBefore?.bootSeq).toBeDefined();

    const restartedBot = await service.restartBot(remoteAlpha.id);
    expect(restartedBot.id).toBe(remoteAlpha.id);
    expect(restartedBot.status).toBe('working');

    const statusAfter = await probeControlSocketGet<{ readonly bootSeq?: number }>(
      socketPath,
      '/status',
      1000,
    );
    expect(statusAfter?.bootSeq).toBeGreaterThan(statusBefore?.bootSeq ?? 0);
    expect(fs.readFileSync(remoteAlphaBotJsonPath).equals(botJsonBefore)).toBe(true);
    expect(fs.statSync(remoteAlphaBotJsonPath).mtimeMs).toBe(botStatBefore.mtimeMs);

    const oldPid = inspectGatewayProcess(remoteFixture.potsHome).pid;
    expect(oldPid).toBeDefined();
    if (oldPid === undefined) {
      throw new Error('Expected remote fixture gateway PID before restart');
    }

    const gwRestarted = await service.restartHostGateway(added.host.id);
    expect(gwRestarted.host.connectionMode).toBe('ssh');
    expect(gwRestarted.host.gateway.running).toBe(true);
    const newPid = gwRestarted.host.gateway.pid;
    expect(newPid).toBeDefined();
    if (newPid === undefined) {
      throw new Error('Expected new remote fixture gateway PID after restart');
    }
    expect(newPid).not.toBe(oldPid);
    expect(isProcessAlive(oldPid)).toBe(false);
    expect(isProcessAlive(newPid)).toBe(true);
    expect(gwRestarted.updatedBots.every((b) => b.status !== 'offline')).toBe(true);
  });
});
