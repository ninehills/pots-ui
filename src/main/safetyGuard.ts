import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIpcError } from '../shared/ipcChannels.js';
import type { HostConnectionMode } from '../shared/types/pots.js';

const FOLDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const LOOPBACK_IPV4_PATTERN = /^127(?:\.\d{1,3}){3}$/;

export function expandLocalHome(inputPath: string, homeDir: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === '~') {
    return homeDir;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function safeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let cursor = resolved;

  while (true) {
    try {
      const realCursor = fs.realpathSync(cursor);
      return trailingSegments.length === 0
        ? realCursor
        : path.join(realCursor, ...trailingSegments.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      trailingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function isProductionProtectionEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.POTS_UI_TEST_MODE === '1' || env.POTS_UI_PROTECT_REAL_HOME === '1';
}

export function isLoopbackSshTarget(host: string | undefined, env: NodeJS.ProcessEnv): boolean {
  if (typeof env.POTS_UI_SSH_BIN === 'string' && env.POTS_UI_SSH_BIN.trim().length > 0) {
    return true;
  }
  const normalized = (host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    LOOPBACK_IPV4_PATTERN.test(normalized)
  );
}

export function isDefaultProductionPotsHome(potsHome: string, homeDir: string): boolean {
  const realTarget = safeRealpath(expandLocalHome(potsHome, homeDir));
  const realDefaultHome = safeRealpath(path.join(homeDir, '.pots'));
  if (realTarget === realDefaultHome) {
    return true;
  }
  const systemHome = os.homedir();
  if (systemHome !== homeDir) {
    const realSystemTarget = safeRealpath(expandLocalHome(potsHome, systemHome));
    const realSystemDefault = safeRealpath(path.join(systemHome, '.pots'));
    return realSystemTarget === realSystemDefault;
  }
  return false;
}

export function assertMutablePotsHome(params: {
  readonly connectionMode: HostConnectionMode;
  readonly potsHome: string;
  readonly sshHost?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
}): void {
  if (!isProductionProtectionEnabled(params.env)) {
    return;
  }
  if (params.connectionMode === 'ssh' && !isLoopbackSshTarget(params.sshHost, params.env)) {
    return;
  }
  if (isDefaultProductionPotsHome(params.potsHome, params.homeDir)) {
    const targetDesc = params.connectionMode === 'ssh' ? '回环 SSH 指向本机生产 ~/.pots 的' : '针对本机生产 ~/.pots 的';
    throw createIpcError(
      'ERR_PROTECTED_PRODUCTION_HOME',
      `测试保护锁已拦截${targetDesc}重启操作`,
    );
  }
}

export function assertValidFolderId(folderId: string): void {
  if (!FOLDER_ID_PATTERN.test(folderId)) {
    throw createIpcError('ERR_INVALID_INPUT', `非法 Bot 目录标识: ${folderId}`);
  }
}

export function assertSafeSubpath(rootDir: string, targetPath: string): void {
  const realRoot = safeRealpath(rootDir);
  const realTarget = safeRealpath(targetPath);
  const relative = path.relative(realRoot, realTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createIpcError('ERR_INVALID_INPUT', '路径越界，已拒绝访问目标目录之外的位置');
  }
}
