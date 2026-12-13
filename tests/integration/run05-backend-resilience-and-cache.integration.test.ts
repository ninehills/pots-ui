import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserWindow, IpcMain } from 'electron';
import {
  buildRemoteBootstrapScript,
  buildSshArgs,
  collectSshHostSnapshot,
  testSshConnection,
} from '../../src/main/collectors/sshCollector.js';
import { PotsBackendService, registerPotsIpcHandlers } from '../../src/main/ipcHandlers.js';
import {
  computeWindowActivity,
  WindowActivityDeduplicator,
} from '../../src/main/windowActivity.js';
import type { ModelPriceEntry } from '../../src/shared/modelPricing.js';
import { createPotsFixture, type PotsFixtureHandle } from '../fixtures/createPotsFixture.js';

function createLargePricingCatalog(entryCount: number): Record<string, ModelPriceEntry> {
  const entries: Record<string, ModelPriceEntry> = {
    'synthetic-remote-priced-model': {
      canonicalId: 'synthetic-remote-priced-model',
      inputPerMillionUsd: 4.5,
      outputPerMillionUsd: 18.0,
      cacheReadPerMillionUsd: 0.45,
      cacheWritePerMillionUsd: 5.5,
      source: 'models_dev',
    },
  };
  for (let i = 0; i < entryCount; i += 1) {
    const provider = i % 3 === 0 ? 'openai' : i % 3 === 1 ? 'anthropic' : 'google';
    const key = `${provider}/synthetic-benchmark-model-v${String(i).padStart(4, '0')}-20261213`;
    entries[key] = {
      canonicalId: key,
      inputPerMillionUsd: 1.25 + (i % 10) * 0.1,
      outputPerMillionUsd: 5.5 + (i % 7) * 0.25,
      cacheReadPerMillionUsd: 0.15,
      cacheWritePerMillionUsd: 1.5,
      tiers: [
        {
          abovePromptTokens: 200_000,
          inputPerMillionUsd: 2.5,
          outputPerMillionUsd: 10.0,
          cacheReadPerMillionUsd: 0.3,
          cacheWritePerMillionUsd: 3.0,
        },
      ],
      source: 'models_dev',
    };
  }
  return entries;
}

describe('run05-backend-resilience-and-cache integration', () => {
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

  it('transfers >400KB pricingCatalog via stdin gzip without payload env vars and isolates ControlMaster args', async () => {
    const emptyLocalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-run05-large-local-'));
    tempDirs.push(emptyLocalDir);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-run05-large-remote-',
      withGateway: true,
    });
    handles.push(remoteFixture);

    const largeCatalog = createLargePricingCatalog(1850);
    const catalogJson = JSON.stringify({
      schemaVersion: 1,
      fetchedAt: Date.now(),
      entries: largeCatalog,
    });
    expect(Buffer.byteLength(catalogJson, 'utf8')).toBeGreaterThan(400_000);
    fs.writeFileSync(
      path.join(remoteFixture.userDataDir, 'models-dev-cache.json'),
      catalogJson,
      'utf8',
    );

    const remoteAlphaDb = new DatabaseSync(path.join(remoteFixture.primaryBotDir, 'bot.sqlite'));
    try {
      remoteAlphaDb
        .prepare(
          'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          888,
          1,
          null,
          888,
          JSON.stringify({
            id: 888,
            conversationId: 1,
            kind: 'pi.assistant',
            model: [
              {
                role: 'assistant',
                provider: 'synthetic',
                model: 'synthetic-remote-priced-model',
                timestamp: Date.now() - 10_000,
                usage: {
                  input: 100_000,
                  output: 20_000,
                  cacheRead: 50_000,
                  cacheWrite: 10_000,
                  totalTokens: 180_000,
                  cost: { total: 0 },
                },
                content: [{ type: 'text', text: 'large pricing catalog verification' }],
              },
            ],
          }),
        );
    } finally {
      remoteAlphaDb.close();
    }

    const args = buildSshArgs(
      {
        alias: 'large-remote',
        host: '198.51.100.40',
        port: 2222,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: remoteFixture.potsHome,
        fromSshConfig: false,
      },
      os.homedir(),
    );
    expect(args).toContain('ControlMaster=no');
    expect(args).toContain('ControlPath=none');

    const capturedScriptPath = path.join(emptyLocalDir, 'captured-script.sh');
    const mockSshScript = path.join(emptyLocalDir, 'mock-ssh-capture.sh');
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        `tee "${capturedScriptPath}" | /bin/sh -s`,
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: remoteFixture.userDataDir,
      homeDir: os.homedir(),
      sshTimeoutMs: 12_000,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: emptyLocalDir,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
      },
    });

    const added = await service.addSshHost({
      alias: 'large-remote',
      host: '198.51.100.40',
      port: 2222,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });

    expect(added.host.collectionStatus).toBe('ok');
    expect(added.host.collectionError).toBeUndefined();
    expect(added.host.gateway.running).toBe(true);
    expect(added.addedBots).toHaveLength(2);

    const capturedScript = fs.readFileSync(capturedScriptPath, 'utf8');
    expect(capturedScript).not.toContain('POTS_UI_REMOTE_PAYLOAD_B64');
    expect(capturedScript).toContain('__POTS_UI_REMOTE_REQUEST__');

    const globalTokens = await service.getGlobalTokensMetric();
    const pricedEntry = globalTokens.byModel.find((m) =>
      m.model.includes('synthetic-remote-priced-model'),
    );
    expect(pricedEntry).toBeDefined();
    expect(pricedEntry?.costSource).toBe('models_dev');
    expect(pricedEntry?.equivalentCostUsd).toBeGreaterThan(0);

    service.dispose();
  });

  it('classifies SSH failures with redaction, prevents cache pollution, and preserves degraded cache on subsequent failure', async () => {
    const emptyLocalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-run05-fail-local-'));
    tempDirs.push(emptyLocalDir);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-run05-fail-remote-',
      withGateway: true,
    });
    handles.push(remoteFixture);

    const modeFile = path.join(emptyLocalDir, 'ssh-mode.txt');
    const mockSshScript = path.join(emptyLocalDir, 'mock-ssh-modes.sh');
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        `MODE=$(cat "${modeFile}" 2>/dev/null || echo ok)`,
        'case "$MODE" in',
        '  auth)',
        '    echo "Permission denied (publickey) for /Users/privateuser/.ssh/id_rsa token=sk-proj-secret12345678901234567890" >&2',
        '    exit 255',
        '    ;;',
        '  exec126)',
        '    echo "sh: 3: head: Argument list too long" >&2',
        '    exit 126',
        '    ;;',
        '  badjson)',
        '    echo "not-valid-json-banner"',
        '    exit 0',
        '    ;;',
        '  oldnode)',
        '    printf \'{"ok":false,"code":"ERR_SSH_REMOTE_NODE","error":"远端 Node 版本低于 24（最高检测到 v18.19.1），不支持 node:sqlite"}\'',
        '    exit 0',
        '    ;;',
        '  timeout)',
        '    sleep 5',
        '    exit 1',
        '    ;;',
        '  *)',
        '    exec /bin/sh -s',
        '    ;;',
        'esac',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: remoteFixture.userDataDir,
      homeDir: os.homedir(),
      sshTimeoutMs: 1200,
      explicitRefreshReuseWindowMs: 0,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: emptyLocalDir,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const hostInput = {
      alias: 'flaky-remote',
      host: '198.51.100.55',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent' as const,
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    };

    // 1. 首次添加时即发生 AUTH 失败：断言脱敏且不污染缓存
    fs.writeFileSync(modeFile, 'auth', 'utf8');
    const authRes = await service.addSshHost(hostInput);
    expect(authRes.host.collectionStatus).toBe('error');
    expect(authRes.host.reachability).toBe('offline');
    expect(authRes.host.collectionError?.code).toBe('ERR_SSH_AUTH');
    expect(authRes.host.collectionError?.detail).not.toContain('sk-proj-secret12345678901234567890');
    expect(authRes.host.collectionError?.detail).not.toContain('/Users/privateuser');
    expect((authRes.host.collectionError?.detail ?? '').length).toBeLessThanOrEqual(200);
    expect(authRes.addedBots).toHaveLength(0);

    // 2. exit 126 → ERR_SSH_EXEC
    fs.writeFileSync(modeFile, 'exec126', 'utf8');
    const execSnap = await service.getClusterSnapshot();
    const execHost = execSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(execHost?.collectionStatus).toBe('error');
    expect(execHost?.collectionError?.code).toBe('ERR_SSH_EXEC');

    // 3. 非法 JSON stdout → ERR_SSH_EXEC
    fs.writeFileSync(modeFile, 'badjson', 'utf8');
    const badJsonSnap = await service.getClusterSnapshot();
    const badJsonHost = badJsonSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(badJsonHost?.collectionStatus).toBe('error');
    expect(badJsonHost?.collectionError?.code).toBe('ERR_SSH_EXEC');

    // 4. 远端仅旧版 Node → ERR_SSH_REMOTE_NODE
    fs.writeFileSync(modeFile, 'oldnode', 'utf8');
    const oldNodeSnap = await service.getClusterSnapshot();
    const oldNodeHost = oldNodeSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(oldNodeHost?.collectionStatus).toBe('error');
    expect(oldNodeHost?.collectionError?.code).toBe('ERR_SSH_REMOTE_NODE');

    // 5. 超时 → ERR_SSH_TIMEOUT
    fs.writeFileSync(modeFile, 'timeout', 'utf8');
    const timeoutSnap = await service.getClusterSnapshot();
    const timeoutHost = timeoutSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(timeoutHost?.collectionStatus).toBe('error');
    expect(timeoutHost?.collectionError?.code).toBe('ERR_SSH_TIMEOUT');

    // 6. 恢复正常后首次成功：返回 ok 并写入成功缓存
    fs.writeFileSync(modeFile, 'ok', 'utf8');
    const okSnap = await service.getClusterSnapshot();
    const okHost = okSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(okHost?.collectionStatus).toBe('ok');
    expect(okHost?.collectionError).toBeUndefined();
    expect(okHost?.gateway.running).toBe(true);
    expect(okSnap.bots.filter((b) => b.hostId === okHost?.id)).toHaveLength(2);

    // 7. 再次失败时进入降级分支：保留上次成功 bots 并附带 collectionError
    fs.writeFileSync(modeFile, 'exec126', 'utf8');
    const degradedSnap = await service.getClusterSnapshot();
    const degradedHost = degradedSnap.hosts.find((h) => h.alias === 'flaky-remote');
    expect(degradedHost?.collectionStatus).toBe('degraded');
    expect(degradedHost?.reachability).toBe('degraded');
    expect(degradedHost?.collectionError?.code).toBe('ERR_SSH_EXEC');
    expect(degradedHost?.gateway.running).toBe(true);
    expect(degradedSnap.bots.filter((b) => b.hostId === degradedHost?.id)).toHaveLength(2);

    // 8. 远端 POTS_HOME 目录不存在 → ERR_POTS_HOME_MISSING
    fs.writeFileSync(modeFile, 'ok', 'utf8');
    const missingHomeRes = await service.addSshHost({
      alias: 'missing-home-remote',
      host: '198.51.100.56',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: path.join(emptyLocalDir, 'non-existent-pots-home'),
      fromSshConfig: false,
    });
    expect(missingHomeRes.host.collectionStatus).toBe('error');
    expect(missingHomeRes.host.collectionError?.code).toBe('ERR_POTS_HOME_MISSING');

    service.dispose();
  });

  it('distinguishes genuine gateway stopped (collectionStatus ok) from collection failure', async () => {
    const stoppedFixture = await createPotsFixture({
      prefix: 'pots-run05-stopped-',
      withGateway: false,
    });
    handles.push(stoppedFixture);

    const mockSshScript = path.join(stoppedFixture.rootDir, 'mock-ssh.sh');
    fs.writeFileSync(mockSshScript, '#!/bin/sh\nexec /bin/sh -s\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    const service = new PotsBackendService({
      userDataDir: stoppedFixture.userDataDir,
      homeDir: os.homedir(),
      sshTimeoutMs: 10_000,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: stoppedFixture.potsHome,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const added = await service.addSshHost({
      alias: 'stopped-remote',
      host: '198.51.100.60',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: stoppedFixture.potsHome,
      fromSshConfig: false,
    });

    const snap = await service.getClusterSnapshot();
    const localHost = snap.hosts.find((h) => h.id === 'local');
    expect(localHost?.collectionStatus).toBe('ok');
    expect(localHost?.gateway.running).toBe(false);
    expect(localHost?.collectionError).toBeUndefined();

    expect(added.host.collectionStatus).toBe('ok');
    expect(added.host.gateway.running).toBe(false);
    expect(added.host.collectionError).toBeUndefined();
    expect(added.addedBots).toHaveLength(2);

    service.dispose();
  });

  it('skips Node v18 in PATH and selects Node >= 24 from nvm directory in descending version order', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-run05-node-fallback-'));
    tempDirs.push(tmpRoot);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-run05-node-remote-',
      withGateway: false,
    });
    handles.push(remoteFixture);

    // 移除 bin/pots 以强制走 PATH + nvm 回退探测
    fs.rmSync(path.join(remoteFixture.potsHome, 'bin'), { recursive: true, force: true });

    const fakePathBin = path.join(tmpRoot, 'path-bin');
    const fakeHome = path.join(tmpRoot, 'fake-home');
    const nvmOldBin = path.join(fakeHome, '.nvm', 'versions', 'node', 'v18.19.1', 'bin');
    const nvmNewBin = path.join(fakeHome, '.nvm', 'versions', 'node', 'v26.14.0', 'bin');
    fs.mkdirSync(fakePathBin, { recursive: true });
    fs.mkdirSync(nvmOldBin, { recursive: true });
    fs.mkdirSync(nvmNewBin, { recursive: true });

    const fakeOldNodeScript = '#!/bin/sh\necho "18.19.1"\n';
    fs.writeFileSync(path.join(fakePathBin, 'node'), fakeOldNodeScript, {
      encoding: 'utf8',
      mode: 0o755,
    });
    fs.writeFileSync(path.join(nvmOldBin, 'node'), fakeOldNodeScript, {
      encoding: 'utf8',
      mode: 0o755,
    });
    fs.symlinkSync(process.execPath, path.join(nvmNewBin, 'node'));

    const mockSshScript = path.join(tmpRoot, 'mock-ssh-nvm.sh');
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        `HOME="${fakeHome}" PATH="${fakePathBin}:/usr/bin:/bin" exec /bin/sh -s`,
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const script = await buildRemoteBootstrapScript({
      op: 'snapshot',
      hostId: 'ssh-nvm-test',
      potsHome: remoteFixture.potsHome,
    });
    expect(script).not.toContain('POTS_UI_REMOTE_PAYLOAD_B64');

    const result = await collectSshHostSnapshot({
      record: {
        id: 'ssh-nvm-test',
        alias: 'nvm-test',
        host: '198.51.100.70',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: remoteFixture.potsHome,
        fromSshConfig: false,
      },
      context: {
        env: {
          ...process.env,
          POTS_UI_SSH_BIN: mockSshScript,
        },
        homeDir: fakeHome,
        timeoutMs: 12_000,
      },
      allocateBotId: (_h, f) => f,
      now: Date.now(),
    });

    expect(result.host.collectionStatus).toBe('ok');
    expect(result.host.collectionError).toBeUndefined();
    expect(result.bots).toHaveLength(2);
  });

  it('verifies window activity three-state transitions, Singleflight deduplication, local token mtime cache, and SSH candidate mtime cache', async () => {
    // 1. 窗口三态纯函数与去重器
    const tracker = new WindowActivityDeduplicator();
    const active = tracker.update(
      { isDestroyed: false, isVisible: true, isMinimized: false, isFocused: true, appHidden: false },
      1000,
    );
    expect(active?.state).toBe('active');
    expect(
      tracker.update(
        { isDestroyed: false, isVisible: true, isMinimized: false, isFocused: true, appHidden: false },
        1050,
      ),
    ).toBeUndefined();

    const unfocused = tracker.update(
      { isDestroyed: false, isVisible: true, isMinimized: false, isFocused: false, appHidden: false },
      2000,
    );
    expect(unfocused?.state).toBe('unfocused');
    expect(unfocused?.isFocused).toBe(false);
    expect(unfocused?.isVisible).toBe(true);

    const hiddenMinimized = tracker.update(
      { isDestroyed: false, isVisible: true, isMinimized: true, isFocused: false, appHidden: false },
      3000,
    );
    expect(hiddenMinimized?.state).toBe('hidden');

    const hiddenApp = computeWindowActivity(
      { isDestroyed: false, isVisible: true, isMinimized: false, isFocused: true, appHidden: true },
      4000,
    );
    expect(hiddenApp.state).toBe('hidden');
    expect(hiddenApp.isFocused).toBe(false);

    const hiddenDestroyed = computeWindowActivity(
      { isDestroyed: true, isVisible: true, isMinimized: false, isFocused: true, appHidden: false },
      5000,
    );
    expect(hiddenDestroyed.state).toBe('hidden');

    // 2. Singleflight 并发去重 + 本地 Token mtime 缓存 + SSH 候选 mtime 缓存
    const localFixture = await createPotsFixture({
      prefix: 'pots-run05-cache-local-',
      withGateway: true,
    });
    handles.push(localFixture);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-run05-cache-remote-',
      withGateway: false,
    });
    handles.push(remoteFixture);

    const sshDir = path.join(localFixture.rootDir, 'ssh');
    const confD = path.join(sshDir, 'conf.d');
    fs.mkdirSync(confD, { recursive: true });
    const sshConfigPath = path.join(sshDir, 'config');
    const includedConfPath = path.join(confD, 'extra.conf');
    fs.writeFileSync(
      includedConfPath,
      ['Host inc-alpha', '  HostName 198.51.100.81', '  User ops'].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      sshConfigPath,
      ['Include conf.d/*.conf', '', 'Host main-beta', '  HostName 198.51.100.82'].join('\n'),
      'utf8',
    );

    const invocationLogPath = path.join(localFixture.rootDir, 'ssh-invocations.log');
    const mockSshScript = path.join(localFixture.rootDir, 'mock-ssh-delay.sh');
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        `echo "call" >> "${invocationLogPath}"`,
        'sleep 0.25',
        'exec /bin/sh -s',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: localFixture.userDataDir,
      homeDir: localFixture.rootDir,
      sshTimeoutMs: 10_000,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: localFixture.potsHome,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    // SSH 候选缓存命中与 Include 文件更新失效
    const firstCandidates = await service.getSshCandidates();
    expect(firstCandidates.map((c) => c.alias)).toEqual(['inc-alpha', 'main-beta']);
    const secondCandidates = await service.getSshCandidates();
    expect(secondCandidates).toBe(firstCandidates);

    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.writeFileSync(
      includedConfPath,
      [
        'Host inc-alpha',
        '  HostName 198.51.100.81',
        'Host inc-gamma',
        '  HostName 198.51.100.83',
      ].join('\n'),
      'utf8',
    );
    const updatedCandidates = await service.getSshCandidates();
    expect(updatedCandidates).not.toBe(firstCandidates);
    expect(updatedCandidates.map((c) => c.alias)).toEqual(['inc-alpha', 'inc-gamma', 'main-beta']);

    // 添加 SSH 主机后：候选集合摘要自动排除已添加别名
    await service.addSshHost({
      alias: 'inc-alpha',
      host: '198.51.100.81',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: true,
    });
    const afterAddCandidates = await service.getSshCandidates();
    expect(afterAddCandidates.map((c) => c.alias)).toEqual(['inc-gamma', 'main-beta']);

    // 并发 3 次 refreshClusterState 触发 Singleflight 合并，仅执行 1 次 SSH 调用
    fs.writeFileSync(invocationLogPath, '', 'utf8');
    const [r1, r2, r3] = await Promise.all([
      service.refreshClusterState(),
      service.refreshClusterState(),
      service.refreshClusterState(),
    ]);
    expect(r1).toBe(r2);
    expect(r2).toBe(r3);
    const callLines = fs
      .readFileSync(invocationLogPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);
    expect(callLines).toHaveLength(1);

    // 本地 Token mtime 缓存：无变化时直接复用同一 botMetric 引用，写入新记录后刷新
    const tokensFirst = await service.getGlobalTokensMetric();
    const tokensSecond = await service.getGlobalTokensMetric();
    expect(tokensSecond.byBot?.['alpha-bot']).toBe(tokensFirst.byBot?.['alpha-bot']);

    const alphaDbPath = path.join(localFixture.primaryBotDir, 'bot.sqlite');
    await new Promise((resolve) => setTimeout(resolve, 25));
    const db = new DatabaseSync(alphaDbPath);
    try {
      db.prepare(
        'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
      ).run(
        999,
        1,
        null,
        999,
        JSON.stringify({
          id: 999,
          conversationId: 1,
          kind: 'pi.assistant',
          model: [
            {
              role: 'assistant',
              provider: 'anthropic',
              model: 'claude-sonnet-4-5',
              timestamp: Date.now() - 5_000,
              usage: {
                input: 5000,
                output: 1000,
                cacheRead: 2000,
                cacheWrite: 500,
                totalTokens: 8500,
                cost: { total: 0.05 },
              },
              content: [{ type: 'text', text: 'cache invalidation probe' }],
            },
          ],
        }),
      );
    } finally {
      db.close();
    }
    const bumpedMtime = new Date(Date.now() + 2000);
    fs.utimesSync(alphaDbPath, bumpedMtime, bumpedMtime);

    const tokensAfterWrite = await service.getGlobalTokensMetric();
    expect(tokensAfterWrite.byBot?.['alpha-bot']).not.toBe(tokensFirst.byBot?.['alpha-bot']);

    service.dispose();
  });

  it('does not self-poll in registerPotsIpcHandlers, reuses snapshot in short window after scanLocalPots, and redacts testSshConnection errors', async () => {
    const localFixture = await createPotsFixture({
      prefix: 'pots-run05-r1-local-',
      withGateway: true,
    });
    handles.push(localFixture);
    const remoteFixture = await createPotsFixture({
      prefix: 'pots-run05-r1-remote-',
      withGateway: false,
    });
    handles.push(remoteFixture);

    const invocationLogPath = path.join(localFixture.rootDir, 'r1-ssh-calls.log');
    const mockSshScript = path.join(localFixture.rootDir, 'mock-ssh-count.sh');
    fs.writeFileSync(
      mockSshScript,
      ['#!/bin/sh', `echo "call" >> "${invocationLogPath}"`, 'exec /bin/sh -s'].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: localFixture.userDataDir,
      homeDir: localFixture.rootDir,
      sshTimeoutMs: 10_000,
      explicitRefreshReuseWindowMs: 150,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: localFixture.potsHome,
        POTS_UI_SSH_BIN: mockSshScript,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    await service.addSshHost({
      alias: 'r1-remote',
      host: '198.51.100.91',
      port: 22,
      user: 'ops',
      authMethod: 'ssh-agent',
      potsHome: remoteFixture.potsHome,
      fromSshConfig: false,
    });

    // 1. registerPotsIpcHandlers 不再在后台自发触发 poll 轮询
    const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>();
    const sentEvents: Array<{ readonly channel: string; readonly payload: unknown }> = [];
    const fakeIpcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
        registeredHandlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        registeredHandlers.delete(channel);
      },
    } as unknown as IpcMain;
    const fakeWindow = {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      isFocused: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => {
          sentEvents.push({ channel, payload });
        },
      },
    } as unknown as BrowserWindow;

    fs.writeFileSync(invocationLogPath, '', 'utf8');
    const originalGetPollIntervalMs = service.getPollIntervalMs.bind(service);
    service.getPollIntervalMs = () => 30;
    const registered = registerPotsIpcHandlers({
      ipcMain: fakeIpcMain,
      service,
      getWindows: () => [fakeWindow],
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 140));
      const pollCalls = fs
        .readFileSync(invocationLogPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(pollCalls).toHaveLength(0);
      expect(sentEvents).toHaveLength(0);
      expect(registeredHandlers.size).toBeGreaterThan(0);
    } finally {
      registered.dispose();
      service.getPollIntervalMs = originalGetPollIntervalMs;
    }
    expect(registeredHandlers.size).toBe(0);

    // 2. scanLocalPots 紧接 getClusterSnapshot 在短窗口内复用缓存，超过短窗口或配置变更后正常重新采集
    fs.writeFileSync(invocationLogPath, '', 'utf8');
    await service.scanLocalPots();
    const afterScanSnap = await service.getClusterSnapshot();
    expect(afterScanSnap.hosts.some((h) => h.alias === 'r1-remote')).toBe(true);
    const countRightAfterScan = fs
      .readFileSync(invocationLogPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean).length;
    expect(countRightAfterScan).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 180));
    await service.getClusterSnapshot();
    const countAfterWindow = fs
      .readFileSync(invocationLogPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean).length;
    expect(countAfterWindow).toBe(2);

    await service.scanLocalPots();
    await service.updateRuntimeConfig({ pollIntervalMs: 6_000 });
    await service.getClusterSnapshot();
    const countAfterConfigChange = fs
      .readFileSync(invocationLogPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean).length;
    expect(countAfterConfigChange).toBe(4);

    // 3. testSshConnection 统一脱敏个人主目录与敏感 token，并截断至 <= 200 字符
    const longSuffix = 'x'.repeat(260);
    const mockFailSshScript = path.join(localFixture.rootDir, 'mock-ssh-test-redact.sh');
    fs.writeFileSync(
      mockFailSshScript,
      [
        '#!/bin/sh',
        `echo "Permission denied for /Users/privateuser/.ssh/id_ed25519 token=sk-proj-secret98765432109876543210 ${longSuffix}" >&2`,
        'exit 255',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );
    const failStep1 = await testSshConnection({
      input: {
        alias: 'redact-test',
        host: '198.51.100.92',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: remoteFixture.potsHome,
        fromSshConfig: false,
      },
      context: {
        env: { ...process.env, POTS_UI_SSH_BIN: mockFailSshScript },
        homeDir: localFixture.rootDir,
        timeoutMs: 5_000,
      },
    });
    expect(failStep1.ok).toBe(false);
    const step1Detail = failStep1.steps[0]?.detail ?? '';
    expect(step1Detail).not.toContain('/Users/privateuser');
    expect(step1Detail).not.toContain('sk-proj-secret98765432109876543210');
    expect(step1Detail.length).toBeLessThanOrEqual(200);

    const mockStep2FailScript = path.join(localFixture.rootDir, 'mock-ssh-test-step2.sh');
    fs.writeFileSync(
      mockStep2FailScript,
      [
        '#!/bin/sh',
        `printf '{"ok":false,"code":"ERR_SSH_EXEC","error":"failed at /Users/privateuser/work/bot token=ghp_1234567890abcdef1234567890abcdef1234 ${longSuffix}"}'`,
        'exit 0',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );
    const failStep2 = await testSshConnection({
      input: {
        alias: 'redact-test-2',
        host: '198.51.100.93',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: remoteFixture.potsHome,
        fromSshConfig: false,
      },
      context: {
        env: { ...process.env, POTS_UI_SSH_BIN: mockStep2FailScript },
        homeDir: localFixture.rootDir,
        timeoutMs: 5_000,
      },
    });
    expect(failStep2.ok).toBe(false);
    const step2Detail = failStep2.steps[1]?.detail ?? '';
    expect(step2Detail).not.toContain('/Users/privateuser');
    expect(step2Detail).not.toContain('ghp_1234567890abcdef1234567890abcdef1234');
    expect(step2Detail.length).toBeLessThanOrEqual(200);

    // 4. NB-02：非标 Node 包装输出含引号/换行时，$BEST_VER 经 tr 过滤仍输出合法 JSON 错误信封
    const fakeBinDir = path.join(localFixture.rootDir, 'weird-node-bin');
    const fakeEmptyHome = path.join(localFixture.rootDir, 'weird-home');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    fs.mkdirSync(fakeEmptyHome, { recursive: true });
    fs.writeFileSync(
      path.join(fakeBinDir, 'node'),
      '#!/bin/sh\nprintf \'18.19.1"bad\\t;ok\'\n',
      { encoding: 'utf8', mode: 0o755 },
    );
    const mockWeirdNodeSsh = path.join(localFixture.rootDir, 'mock-ssh-weird-node.sh');
    fs.writeFileSync(
      mockWeirdNodeSsh,
      [
        '#!/bin/sh',
        `sed 's|/opt/homebrew/bin/node|/nonexistent/hb-node|g; s|/usr/local/bin/node|/nonexistent/ul-node|g' | HOME="${fakeEmptyHome}" PATH="${fakeBinDir}:/usr/bin:/bin" /bin/sh -s`,
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );
    const weirdNodeRes = await collectSshHostSnapshot({
      record: {
        id: 'ssh-weird-node',
        alias: 'weird-node',
        host: '198.51.100.94',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: path.join(fakeEmptyHome, '.pots'),
        fromSshConfig: false,
      },
      context: {
        env: { ...process.env, POTS_UI_SSH_BIN: mockWeirdNodeSsh },
        homeDir: fakeEmptyHome,
        timeoutMs: 5_000,
      },
      allocateBotId: (_h, f) => f,
      now: Date.now(),
    });
    expect(weirdNodeRes.host.collectionStatus).toBe('error');
    expect(weirdNodeRes.host.collectionError?.code).toBe('ERR_SSH_REMOTE_NODE');
    expect(weirdNodeRes.host.collectionError?.detail).toContain('v18.19.1badok');
    expect(weirdNodeRes.host.collectionError?.detail).not.toContain('"');

    service.dispose();
  });

  it('handles >128KB stdin payload without uncaught EPIPE when SSH exits immediately (255 and 126)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-run05-epipe-'));
    tempDirs.push(tmpRoot);

    const incompressibleCatalog: Record<string, ModelPriceEntry> = {};
    for (let i = 0; i < 2400; i += 1) {
      const digest = crypto.createHash('sha256').update(`epipe-model-${i}`).digest('hex');
      const key = `provider-${i % 7}/${digest}-${i}`;
      incompressibleCatalog[key] = {
        canonicalId: key,
        inputPerMillionUsd: 1 + (i % 13) * 0.17,
        outputPerMillionUsd: 4 + (i % 19) * 0.23,
        cacheReadPerMillionUsd: 0.1 + (i % 11) * 0.03,
        cacheWritePerMillionUsd: 1.2 + (i % 5) * 0.19,
        source: 'models_dev',
      };
    }

    const oversizedScript = await buildRemoteBootstrapScript({
      op: 'snapshot',
      hostId: 'ssh-epipe-probe',
      potsHome: path.join(tmpRoot, '.pots'),
      pricingOverrides: incompressibleCatalog,
    });
    expect(Buffer.byteLength(oversizedScript, 'utf8')).toBeGreaterThan(128 * 1024);

    const mockAuthExitScript = path.join(tmpRoot, 'mock-ssh-exit-255.sh');
    fs.writeFileSync(
      mockAuthExitScript,
      [
        '#!/bin/sh',
        'echo "Permission denied (publickey) for /Users/privateuser/.ssh/id_ed25519 token=sk-proj-epipesecret12345678901234567890" >&2',
        'exit 255',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const mockExec126Script = path.join(tmpRoot, 'mock-ssh-exit-126.sh');
    fs.writeFileSync(
      mockExec126Script,
      [
        '#!/bin/sh',
        'echo "sh: /Users/privateuser/.pots/bin/pots: cannot execute token=ghp_epipesecret987654321098765432109876" >&2',
        'exit 126',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const uncaughtErrors: Error[] = [];
    const onUncaughtException = (error: Error): void => {
      uncaughtErrors.push(error);
    };
    process.on('uncaughtException', onUncaughtException);

    try {
      const baseRecord = {
        id: 'ssh-epipe-host',
        alias: 'epipe-host',
        host: '198.51.100.99',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent' as const,
        potsHome: path.join(tmpRoot, '.pots'),
        fromSshConfig: false,
      };
      const baseInput = {
        alias: baseRecord.alias,
        host: baseRecord.host,
        port: baseRecord.port,
        user: baseRecord.user,
        authMethod: baseRecord.authMethod,
        potsHome: baseRecord.potsHome,
        fromSshConfig: baseRecord.fromSshConfig,
      };

      const authContext = {
        env: { ...process.env, POTS_UI_SSH_BIN: mockAuthExitScript },
        homeDir: tmpRoot,
        timeoutMs: 5_000,
        pricingCatalog: incompressibleCatalog,
      };
      const exec126Context = {
        env: { ...process.env, POTS_UI_SSH_BIN: mockExec126Script },
        homeDir: tmpRoot,
        timeoutMs: 5_000,
        pricingCatalog: incompressibleCatalog,
      };

      // 并发压力测试：同时触发多路 exit 255 / exit 126 采集与连通性探测
      const [concurrentAuth, concurrentExec126, concurrentTests] = await Promise.all([
        Promise.all(
          Array.from({ length: 6 }, () =>
            collectSshHostSnapshot({
              record: baseRecord,
              context: authContext,
              allocateBotId: (_h, f) => f,
              now: Date.now(),
            }),
          ),
        ),
        Promise.all(
          Array.from({ length: 6 }, () =>
            collectSshHostSnapshot({
              record: baseRecord,
              context: exec126Context,
              allocateBotId: (_h, f) => f,
              now: Date.now(),
            }),
          ),
        ),
        Promise.all(
          Array.from({ length: 4 }, (_, idx) =>
            testSshConnection({
              input: baseInput,
              context: idx % 2 === 0 ? authContext : exec126Context,
            }),
          ),
        ),
      ]);

      // 串行连续回归
      const serialAuth = [];
      const serialExec126 = [];
      for (let i = 0; i < 4; i += 1) {
        serialAuth.push(
          await collectSshHostSnapshot({
            record: baseRecord,
            context: authContext,
            allocateBotId: (_h, f) => f,
            now: Date.now(),
          }),
        );
        serialExec126.push(
          await collectSshHostSnapshot({
            record: baseRecord,
            context: exec126Context,
            allocateBotId: (_h, f) => f,
            now: Date.now(),
          }),
        );
      }

      // 等待事件循环中残留的流回调排空
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(uncaughtErrors).toHaveLength(0);

      for (const res of [...concurrentAuth, ...serialAuth]) {
        expect(res.host.collectionStatus).toBe('error');
        expect(res.host.collectionError?.code).toBe('ERR_SSH_AUTH');
        const detail = res.host.collectionError?.detail ?? '';
        expect(detail.length).toBeGreaterThan(0);
        expect(detail.length).toBeLessThanOrEqual(200);
        expect(detail).not.toContain('sk-proj-epipesecret12345678901234567890');
        expect(detail).not.toContain('/Users/privateuser');
      }

      for (const res of [...concurrentExec126, ...serialExec126]) {
        expect(res.host.collectionStatus).toBe('error');
        expect(res.host.collectionError?.code).toBe('ERR_SSH_EXEC');
        const detail = res.host.collectionError?.detail ?? '';
        expect(detail.length).toBeGreaterThan(0);
        expect(detail.length).toBeLessThanOrEqual(200);
        expect(detail).not.toContain('ghp_epipesecret987654321098765432109876');
        expect(detail).not.toContain('/Users/privateuser');
      }

      for (const testRes of concurrentTests) {
        expect(testRes.ok).toBe(false);
        expect(testRes.steps[0]?.status).toBe('error');
        const detail = testRes.steps[0]?.detail ?? '';
        expect(detail.length).toBeGreaterThan(0);
        expect(detail.length).toBeLessThanOrEqual(200);
        expect(detail).not.toContain('sk-proj-epipesecret12345678901234567890');
        expect(detail).not.toContain('ghp_epipesecret987654321098765432109876');
        expect(detail).not.toContain('/Users/privateuser');
      }
    } finally {
      process.off('uncaughtException', onUncaughtException);
    }
  });
});
