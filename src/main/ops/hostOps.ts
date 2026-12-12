import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createIpcError } from '../../shared/ipcChannels.js';
import type { Bot, Host } from '../../shared/types/pots.js';
import {
  collectLocalHostSnapshot,
  detectServiceManagerBinding,
  inspectGatewayProcess,
  isProcessAlive,
  parsePotsBinShim,
  probeControlSocketGet,
  resolveControlSocketPath,
  type LiveControlStatus,
} from '../collectors/localCollector.js';
import {
  assertMutablePotsHome,
  assertValidFolderId,
  safeRealpath,
} from '../safetyGuard.js';

const RESTARTING_PREFIX = '.restarting-';
const POLL_STEP_MS = 250;
const DEFAULT_STOP_WAIT_MS = 12_000;
const DEFAULT_START_WAIT_MS = 15_000;
const CONTROL_PROBE_TIMEOUT_MS = 1000;

export interface HostOpsOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly stopWaitMs?: number;
  readonly startWaitMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runCommandAsync(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
): Promise<{ readonly exitCode: number | null; readonly stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stderrChunks: Buffer[] = [];
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stderr: Buffer.concat(stderrChunks).toString('utf8') });
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(null);
    }, options.timeoutMs);
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (err) => {
      stderrChunks.push(Buffer.from(err.message, 'utf8'));
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

export class LocalHostOpsManager {
  private readonly activeRestartFolderKeys = new Set<string>();

  getActiveRestartFolderKeys(): ReadonlySet<string> {
    return this.activeRestartFolderKeys;
  }

  async restartLocalBot(params: {
    readonly hostId: string;
    readonly potsHome: string;
    readonly folderId: string;
    readonly botId: string;
    readonly allocateBotId: (hostId: string, folderId: string) => string;
    readonly options: HostOpsOptions;
  }): Promise<Bot> {
    assertMutablePotsHome({
      connectionMode: 'local',
      potsHome: params.potsHome,
      env: params.options.env,
      homeDir: params.options.homeDir,
    });
    assertValidFolderId(params.folderId);

    const gw = inspectGatewayProcess(params.potsHome);
    if (!gw.running) {
      throw createIpcError('ERR_GATEWAY_NOT_RUNNING', '该主机 Gateway 未运行，请先重启主机 Gateway');
    }

    const botsDir = path.join(params.potsHome, 'bots');
    const botDir = path.join(botsDir, params.folderId);
    const hiddenDir = path.join(botsDir, `${RESTARTING_PREFIX}${params.folderId}`);
    if (!fs.existsSync(botDir)) {
      throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.folderId}`);
    }

    const realHome = safeRealpath(params.potsHome);
    const lockKey = `${realHome}::${params.folderId}`;
    if (this.activeRestartFolderKeys.has(lockKey)) {
      throw createIpcError('ERR_OPS_TIMEOUT', `Bot ${params.botId} 正在重启中，请稍候`);
    }

    const socketPath = resolveControlSocketPath(botDir);
    const stopWaitMs = params.options.stopWaitMs ?? DEFAULT_STOP_WAIT_MS;
    const startWaitMs = params.options.startWaitMs ?? DEFAULT_START_WAIT_MS;

    this.activeRestartFolderKeys.add(lockKey);
    try {
      // 原子移出目录触发 Gateway 平滑停机，确保 bot.json 字节级零修改
      fs.renameSync(botDir, hiddenDir);
      try {
        const stopDeadline = Date.now() + stopWaitMs;
        while (Date.now() < stopDeadline) {
          const live = await probeControlSocketGet<LiveControlStatus>(
            socketPath,
            '/status',
            CONTROL_PROBE_TIMEOUT_MS,
          );
          if (!live) {
            break;
          }
          await sleep(POLL_STEP_MS);
        }
      } finally {
        if (fs.existsSync(hiddenDir) && !fs.existsSync(botDir)) {
          fs.renameSync(hiddenDir, botDir);
        }
      }

      const startDeadline = Date.now() + startWaitMs;
      let ready = false;
      const errPath = path.join(botDir, 'bot.json.error');
      while (Date.now() < startDeadline) {
        const live = await probeControlSocketGet<LiveControlStatus>(
          socketPath,
          '/status',
          CONTROL_PROBE_TIMEOUT_MS,
        );
        if (live || fs.existsSync(errPath)) {
          ready = true;
          break;
        }
        await sleep(POLL_STEP_MS);
      }

      if (!ready) {
        throw createIpcError(
          'ERR_OPS_TIMEOUT',
          `等待 Bot ${params.botId} 重启恢复超时（>${startWaitMs} ms）`,
        );
      }
    } finally {
      this.activeRestartFolderKeys.delete(lockKey);
    }

    const snapshot = await collectLocalHostSnapshot({
      hostId: params.hostId,
      potsHome: params.potsHome,
      homeDir: params.options.homeDir,
      activeRestartFolderKeys: this.activeRestartFolderKeys,
      allocateBotId: params.allocateBotId,
      now: Date.now(),
    });
    const updatedBot = snapshot.bots.find((bot) => bot.id === params.botId);
    if (!updatedBot) {
      throw createIpcError('ERR_NOT_FOUND', `重启后未扫描到 Bot ${params.botId}`);
    }
    return updatedBot;
  }

  async restartLocalGateway(params: {
    readonly hostId: string;
    readonly potsHome: string;
    readonly allocateBotId: (hostId: string, folderId: string) => string;
    readonly options: HostOpsOptions;
  }): Promise<{ readonly host: Host; readonly updatedBots: readonly Bot[] }> {
    assertMutablePotsHome({
      connectionMode: 'local',
      potsHome: params.potsHome,
      env: params.options.env,
      homeDir: params.options.homeDir,
    });

    if (!fs.existsSync(params.potsHome)) {
      throw createIpcError('ERR_NOT_FOUND', `未找到目录: ${params.potsHome}`);
    }

    const stopWaitMs = params.options.stopWaitMs ?? DEFAULT_STOP_WAIT_MS;
    const startWaitMs = params.options.startWaitMs ?? DEFAULT_START_WAIT_MS;
    const previousGw = inspectGatewayProcess(params.potsHome);
    const serviceBinding = detectServiceManagerBinding(params.potsHome, params.options.homeDir);

    if (serviceBinding.serviceInstalled) {
      const shimPath = path.join(params.potsHome, 'bin', 'pots');
      const command = fs.existsSync(shimPath) ? shimPath : 'pots';
      const result = await runCommandAsync(command, ['service', 'restart'], {
        cwd: params.potsHome,
        env: { ...params.options.env, POTS_HOME: params.potsHome },
        timeoutMs: startWaitMs,
      });
      if (result.exitCode !== 0) {
        throw createIpcError(
          'ERR_OPS_TIMEOUT',
          `执行系统服务重启失败: ${result.stderr.trim() || String(result.exitCode)}`,
        );
      }
    } else {
      // 独立守护进程 / 隔离夹具分支：避免误调用全局 launchd/systemd 服务影响生产 ~/.pots
      if (previousGw.running && previousGw.pid !== undefined) {
        try {
          process.kill(previousGw.pid, 'SIGTERM');
        } catch {
          // 进程已退出时直接继续拉起新实例
        }
        const stopDeadline = Date.now() + stopWaitMs;
        while (Date.now() < stopDeadline) {
          if (!isProcessAlive(previousGw.pid)) {
            break;
          }
          await sleep(POLL_STEP_MS);
        }
        if (isProcessAlive(previousGw.pid)) {
          throw createIpcError(
            'ERR_OPS_TIMEOUT',
            `等待旧 Gateway 进程 ${previousGw.pid} 退出超时`,
          );
        }
      }

      const shim = parsePotsBinShim(params.potsHome);
      if (!shim) {
        throw createIpcError(
          'ERR_NOT_FOUND',
          `独立 POTS_HOME 缺少可执行的 bin/pots 引导脚本，无法重启 Gateway`,
        );
      }
      const logsDir = path.join(params.potsHome, 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      const logFd = fs.openSync(path.join(logsDir, 'gateway.log'), 'a');
      try {
        const child = spawn(shim.nodeBin, [shim.potsEntry, 'start'], {
          cwd: params.potsHome,
          env: { ...params.options.env, POTS_HOME: params.potsHome },
          detached: true,
          stdio: ['ignore', logFd, logFd],
        });
        child.unref();
      } finally {
        fs.closeSync(logFd);
      }
    }

    const startDeadline = Date.now() + startWaitMs;
    let newGatewayReady = false;
    while (Date.now() < startDeadline) {
      const currentGw = inspectGatewayProcess(params.potsHome);
      if (currentGw.running && currentGw.pid !== undefined && currentGw.pid !== previousGw.pid) {
        newGatewayReady = true;
        break;
      }
      await sleep(POLL_STEP_MS);
    }

    if (!newGatewayReady) {
      throw createIpcError('ERR_OPS_TIMEOUT', `等待新 Gateway 启动就绪超时（>${startWaitMs} ms）`);
    }

    // 等待下属至少一个有效 Bot 恢复 control.sock 就绪（若存在 Bot 目录）
    const botsDir = path.join(params.potsHome, 'bots');
    const botFolders = fs.existsSync(botsDir)
      ? fs
          .readdirSync(botsDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/.test(entry.name))
          .map((entry) => entry.name)
      : [];

    if (botFolders.length > 0) {
      const botDeadline = Date.now() + startWaitMs;
      while (Date.now() < botDeadline) {
        let allReady = true;
        for (const folderId of botFolders) {
          const botDir = path.join(botsDir, folderId);
          if (fs.existsSync(path.join(botDir, 'bot.json.error'))) {
            continue;
          }
          const sock = resolveControlSocketPath(botDir);
          const status = await probeControlSocketGet<LiveControlStatus>(
            sock,
            '/status',
            CONTROL_PROBE_TIMEOUT_MS,
          );
          if (!status) {
            allReady = false;
            break;
          }
        }
        if (allReady) {
          break;
        }
        await sleep(POLL_STEP_MS);
      }
    }

    const snapshot = await collectLocalHostSnapshot({
      hostId: params.hostId,
      potsHome: params.potsHome,
      homeDir: params.options.homeDir,
      activeRestartFolderKeys: this.activeRestartFolderKeys,
      allocateBotId: params.allocateBotId,
      now: Date.now(),
    });
    return {
      host: snapshot.host,
      updatedBots: snapshot.bots,
    };
  }
}
