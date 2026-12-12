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
import {
  restartSshRemoteBot,
  restartSshRemoteGateway,
} from '../../src/main/collectors/sshCollector.js';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import { assertMutablePotsHome } from '../../src/main/safetyGuard.js';
import { extractIpcErrorCode } from '../../src/shared/ipcChannels.js';
import { createPotsFixture, type PotsFixtureHandle } from '../fixtures/createPotsFixture.js';

describe('restricted-ops-and-safety integration', () => {
  const handles: PotsFixtureHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.cleanup();
      }
    }
  });

  it('blocks restartBot and restartHostGateway against real ~/.pots when production protection is enabled', async () => {
    const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-safety-lock-'));
    try {
      const realDefaultHome = path.join(os.homedir(), '.pots');
      const service = new PotsBackendService({
        userDataDir: tmpUserData,
        homeDir: os.homedir(),
        env: {
          ...process.env,
          POTS_UI_LOCAL_HOMES: realDefaultHome,
          POTS_UI_TEST_MODE: '1',
          POTS_UI_PROTECT_REAL_HOME: '1',
        },
      });

      const snapshot = await service.getClusterSnapshot();
      let gwErr: unknown;
      try {
        await service.restartHostGateway('local');
      } catch (err) {
        gwErr = err;
      }
      expect(extractIpcErrorCode(gwErr)).toBe('ERR_PROTECTED_PRODUCTION_HOME');

      if (snapshot.bots.length > 0) {
        let botErr: unknown;
        try {
          await service.restartBot(snapshot.bots[0].id);
        } catch (err) {
          botErr = err;
        }
        expect(extractIpcErrorCode(botErr)).toBe('ERR_PROTECTED_PRODUCTION_HOME');
      }
    } finally {
      fs.rmSync(tmpUserData, { recursive: true, force: true });
    }
  });

  it('restarts a single bot via .restarting-<id> without modifying bot.json bytes and restarts isolated fixture gateway with new PID', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-ops-live-', withGateway: true });
    handles.push(fixture);

    const botJsonPath = path.join(fixture.primaryBotDir, 'bot.json');
    const botJsonBefore = fs.readFileSync(botJsonPath);
    const botStatBefore = fs.statSync(botJsonPath);
    const socketPath = resolveControlSocketPath(fixture.primaryBotDir);

    const statusBefore = await probeControlSocketGet<{ readonly bootSeq?: number }>(
      socketPath,
      '/status',
      1000,
    );
    expect(statusBefore?.bootSeq).toBeDefined();

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      opsStopWaitMs: 6000,
      opsStartWaitMs: 8000,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    await service.getClusterSnapshot();
    const restartedBot = await service.restartBot('alpha-bot');
    expect(restartedBot.id).toBe('alpha-bot');
    expect(restartedBot.status).toBe('working');

    const statusAfter = await probeControlSocketGet<{ readonly bootSeq?: number }>(
      socketPath,
      '/status',
      1000,
    );
    expect(statusAfter?.bootSeq).toBeGreaterThan(statusBefore?.bootSeq ?? 0);

    // 验证 bot.json 字节级与 mtime 零修改
    const botJsonAfter = fs.readFileSync(botJsonPath);
    const botStatAfter = fs.statSync(botJsonPath);
    expect(botJsonAfter.equals(botJsonBefore)).toBe(true);
    expect(botStatAfter.mtimeMs).toBe(botStatBefore.mtimeMs);
    expect(fs.existsSync(path.join(fixture.potsHome, 'bots', '.restarting-alpha-bot'))).toBe(false);

    // 验证重启独立夹具 Gateway：旧 PID 退出、新 PID 生成且下属 Bot 恢复在线
    const oldPid = inspectGatewayProcess(fixture.potsHome).pid;
    expect(oldPid).toBeDefined();
    if (oldPid === undefined) {
      throw new Error('Expected fixture gateway PID before restart');
    }

    const gwRestartResult = await service.restartHostGateway('local');
    expect(gwRestartResult.host.gateway.running).toBe(true);
    const newPid = gwRestartResult.host.gateway.pid;
    expect(newPid).toBeDefined();
    if (newPid === undefined) {
      throw new Error('Expected new fixture gateway PID after restart');
    }
    expect(newPid).not.toBe(oldPid);
    expect(isProcessAlive(oldPid)).toBe(false);
    expect(isProcessAlive(newPid)).toBe(true);
    expect(gwRestartResult.updatedBots.every((b) => b.status !== 'offline')).toBe(true);
  });

  it('blocks loopback SSH restartBot and restartHostGateway targeting real ~/.pots with ERR_PROTECTED_PRODUCTION_HOME', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ssh-safety-lock-'));
    try {
      const markerFile = path.join(tmpDir, 'ssh-invoked.marker');
      const mockSshScript = path.join(tmpDir, 'mock-ssh.sh');
      fs.writeFileSync(
        mockSshScript,
        `#!/bin/sh\necho invoked >> "${markerFile}"\nexec /bin/sh -s\n`,
        { encoding: 'utf8', mode: 0o755 },
      );

      const protectedEnv: NodeJS.ProcessEnv = {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      };

      for (const loopbackHost of ['127.0.0.1', 'localhost', '::1']) {
        for (const targetHome of ['~/.pots', path.join(os.homedir(), '.pots')]) {
          const record = {
            id: `ssh-${loopbackHost}`,
            alias: `loopback-${loopbackHost}`,
            host: loopbackHost,
            port: 22,
            user: 'ops',
            authMethod: 'ssh-agent' as const,
            potsHome: targetHome,
            fromSshConfig: false,
          };

          let botErr: unknown;
          try {
            await restartSshRemoteBot({
              record,
              folderId: 'alpha-bot',
              botId: 'alpha-bot',
              context: { env: protectedEnv, homeDir: os.homedir(), timeoutMs: 5000 },
            });
          } catch (err) {
            botErr = err;
          }
          expect(extractIpcErrorCode(botErr)).toBe('ERR_PROTECTED_PRODUCTION_HOME');

          let gwErr: unknown;
          try {
            await restartSshRemoteGateway({
              record,
              folderToBotId: {},
              context: { env: protectedEnv, homeDir: os.homedir(), timeoutMs: 5000 },
              now: Date.now(),
            });
          } catch (err) {
            gwErr = err;
          }
          expect(extractIpcErrorCode(gwErr)).toBe('ERR_PROTECTED_PRODUCTION_HOME');
        }
      }

      const envWithMockBin: NodeJS.ProcessEnv = {
        ...protectedEnv,
        POTS_UI_SSH_BIN: mockSshScript,
      };
      const docRecord = {
        id: 'ssh-mock-bin',
        alias: 'mock-bin-host',
        host: '198.51.100.55',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent' as const,
        potsHome: '~/.pots',
        fromSshConfig: false,
      };
      let mockBinErr: unknown;
      try {
        await restartSshRemoteGateway({
          record: docRecord,
          folderToBotId: {},
          context: { env: envWithMockBin, homeDir: os.homedir(), timeoutMs: 5000 },
          now: Date.now(),
        });
      } catch (err) {
        mockBinErr = err;
      }
      expect(extractIpcErrorCode(mockBinErr)).toBe('ERR_PROTECTED_PRODUCTION_HOME');
      expect(fs.existsSync(markerFile)).toBe(false);

      const envWithoutMockBin: NodeJS.ProcessEnv = { ...protectedEnv };
      delete envWithoutMockBin.POTS_UI_SSH_BIN;
      expect(() =>
        assertMutablePotsHome({
          connectionMode: 'ssh',
          sshHost: '198.51.100.55',
          potsHome: '~/.pots',
          env: envWithoutMockBin,
          homeDir: os.homedir(),
        }),
      ).not.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
