import fs from 'node:fs';
import path from 'node:path';
import { formatDisplayPath } from '../../shared/redact.js';
import type { SshCandidateHost, SshConnectionInput } from '../../shared/types/pots.js';
import { atomicWriteJsonFile } from '../runtimeConfig.js';
import { expandLocalHome, safeRealpath } from '../safetyGuard.js';

const MAX_INCLUDE_DEPTH = 4;
const SSH_HOSTS_FILE_NAME = 'ssh-hosts.json';

export interface PersistedSshHostRecord {
  readonly id: string;
  readonly alias: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly authMethod: 'ssh-agent' | 'identity-file';
  readonly identityFile?: string;
  readonly potsHome: string;
  readonly fromSshConfig: boolean;
}

interface ParsedSshBlock {
  readonly patterns: readonly string[];
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
}

function splitSshArguments(rawValue: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null = pattern.exec(rawValue);
  while (match !== null) {
    args.push(match[1] ?? match[2] ?? match[3] ?? '');
    match = pattern.exec(rawValue);
  }
  return args;
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexText = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexText}$`);
}

function matchHostPatterns(alias: string, patterns: readonly string[]): boolean {
  let positiveMatch = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (wildcardToRegex(pattern.slice(1)).test(alias)) {
        return false;
      }
      continue;
    }
    if (wildcardToRegex(pattern).test(alias)) {
      positiveMatch = true;
    }
  }
  return positiveMatch;
}

function expandIncludePattern(
  rawPattern: string,
  baseSshDir: string,
  homeDir: string,
  watchedPaths?: Set<string>,
): string[] {
  const resolved = rawPattern.startsWith('~/') || rawPattern === '~'
    ? expandLocalHome(rawPattern, homeDir)
    : path.isAbsolute(rawPattern)
      ? rawPattern
      : path.resolve(baseSshDir, rawPattern);

  if (!resolved.includes('*') && !resolved.includes('?')) {
    watchedPaths?.add(resolved);
    return fs.existsSync(resolved) ? [resolved] : [];
  }

  const dir = path.dirname(resolved);
  const filePattern = path.basename(resolved);
  watchedPaths?.add(dir);
  if (!fs.existsSync(dir)) {
    return [];
  }
  const matcher = wildcardToRegex(filePattern);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && matcher.test(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function parseSshConfigFileRecursive(params: {
  readonly filePath: string;
  readonly baseSshDir: string;
  readonly homeDir: string;
  readonly depth: number;
  readonly visited: Set<string>;
  readonly watchedPaths: Set<string>;
  readonly outBlocks: ParsedSshBlock[];
}): void {
  params.watchedPaths.add(params.filePath);
  if (params.depth > MAX_INCLUDE_DEPTH || !fs.existsSync(params.filePath)) {
    return;
  }
  const realFile = safeRealpath(params.filePath);
  params.watchedPaths.add(realFile);
  if (params.visited.has(realFile)) {
    return;
  }
  params.visited.add(realFile);

  let content: string;
  try {
    content = fs.readFileSync(realFile, 'utf8');
  } catch {
    return;
  }

  let current: {
    patterns: string[];
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
  } | undefined;

  const flushCurrent = (): void => {
    if (current) {
      params.outBlocks.push({ ...current });
      current = undefined;
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const lineMatch = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(trimmed);
    if (!lineMatch) {
      continue;
    }
    const directive = lineMatch[1].toLowerCase();
    const rawValue = lineMatch[2].trim();

    if (directive === 'include') {
      flushCurrent();
      const patterns = splitSshArguments(rawValue);
      for (const pattern of patterns) {
        const includedFiles = expandIncludePattern(
          pattern,
          params.baseSshDir,
          params.homeDir,
          params.watchedPaths,
        );
        for (const included of includedFiles) {
          parseSshConfigFileRecursive({
            filePath: included,
            baseSshDir: params.baseSshDir,
            homeDir: params.homeDir,
            depth: params.depth + 1,
            visited: params.visited,
            watchedPaths: params.watchedPaths,
            outBlocks: params.outBlocks,
          });
        }
      }
      continue;
    }

    if (directive === 'host') {
      flushCurrent();
      const hostPatterns = splitSshArguments(rawValue);
      if (hostPatterns.length > 0) {
        current = { patterns: hostPatterns };
      }
      continue;
    }

    if (directive === 'match') {
      flushCurrent();
      continue;
    }

    if (!current) {
      current = { patterns: ['*'] };
    }

    const valueParts = splitSshArguments(rawValue);
    const firstVal = valueParts[0];
    if (!firstVal) {
      continue;
    }

    // OpenSSH 语义：同一 Host 块内同名参数首次出现生效
    if (directive === 'hostname' && current.hostName === undefined) {
      current.hostName = firstVal;
    } else if (directive === 'user' && current.user === undefined) {
      current.user = firstVal;
    } else if (directive === 'port' && current.port === undefined) {
      const parsedPort = Number(firstVal);
      if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535) {
        current.port = parsedPort;
      }
    } else if (directive === 'identityfile' && current.identityFile === undefined) {
      current.identityFile = firstVal.startsWith('~/') || firstVal === '~'
        ? expandLocalHome(firstVal, params.homeDir)
        : firstVal;
    }
  }

  flushCurrent();
}

export interface ParsedSshConfigCandidatesResult {
  readonly candidates: SshCandidateHost[];
  readonly watchedPaths: readonly string[];
}

export function parseSshConfigCandidatesWithFiles(params: {
  readonly sshConfigPath: string;
  readonly homeDir: string;
  readonly defaultUser: string;
  readonly existingAliases: ReadonlySet<string>;
  readonly formatIdentityFilePath?: (rawPath: string) => string;
}): ParsedSshConfigCandidatesResult {
  const watchedPaths = new Set<string>([params.sshConfigPath]);
  if (!fs.existsSync(params.sshConfigPath)) {
    return { candidates: [], watchedPaths: [...watchedPaths] };
  }
  const baseSshDir = path.dirname(params.sshConfigPath);
  const blocks: ParsedSshBlock[] = [];
  parseSshConfigFileRecursive({
    filePath: params.sshConfigPath,
    baseSshDir,
    homeDir: params.homeDir,
    depth: 0,
    visited: new Set<string>(),
    watchedPaths,
    outBlocks: blocks,
  });

  const concreteAliases: string[] = [];
  const seenAliases = new Set<string>();
  for (const block of blocks) {
    for (const pattern of block.patterns) {
      if (pattern.includes('*') || pattern.includes('?') || pattern.startsWith('!')) {
        continue;
      }
      if (!seenAliases.has(pattern)) {
        seenAliases.add(pattern);
        concreteAliases.push(pattern);
      }
    }
  }

  const candidates: SshCandidateHost[] = [];
  for (const alias of concreteAliases) {
    if (params.existingAliases.has(alias)) {
      continue;
    }
    let hostName: string | undefined;
    let user: string | undefined;
    let port: number | undefined;
    let identityFile: string | undefined;

    for (const block of blocks) {
      if (!matchHostPatterns(alias, block.patterns)) {
        continue;
      }
      if (hostName === undefined && block.hostName !== undefined) {
        hostName = block.hostName;
      }
      if (user === undefined && block.user !== undefined) {
        user = block.user;
      }
      if (port === undefined && block.port !== undefined) {
        port = block.port;
      }
      if (identityFile === undefined && block.identityFile !== undefined) {
        identityFile = block.identityFile;
      }
    }

    const mappedIdentityFile = identityFile
      ? params.formatIdentityFilePath
        ? params.formatIdentityFilePath(identityFile)
        : identityFile
      : undefined;
    const displayIdentityFile = mappedIdentityFile
      ? formatDisplayPath(mappedIdentityFile, params.homeDir).replace(
          /^(?:\/Users\/|\/home\/)[^/]+\/\.ssh(\/.*)?$/,
          (_match, suffix: string | undefined) => `~/.ssh${suffix ?? ''}`,
        )
      : undefined;

    candidates.push({
      alias,
      host: hostName ?? alias,
      port: port ?? 22,
      user: user ?? params.defaultUser,
      authMethod: displayIdentityFile ? 'identity-file' : 'ssh-agent',
      ...(displayIdentityFile ? { identityFile: displayIdentityFile } : {}),
      potsHome: '~/.pots',
      osDescription: 'SSH Config 候选主机',
      latencyMs: 0,
      gatewayPid: 0,
      gatewayVersion: 'unknown',
      discoveredBotNames: [],
    });
  }

  return {
    candidates,
    watchedPaths: [...watchedPaths].sort((a, b) => a.localeCompare(b)),
  };
}

export function parseSshConfigCandidates(params: {
  readonly sshConfigPath: string;
  readonly homeDir: string;
  readonly defaultUser: string;
  readonly existingAliases: ReadonlySet<string>;
}): SshCandidateHost[] {
  return parseSshConfigCandidatesWithFiles(params).candidates;
}

export class SshHostStore {
  private readonly filePath: string;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, SSH_HOSTS_FILE_NAME);
  }

  list(): readonly PersistedSshHostRecord[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(parsed)) {
        return [];
      }
      const records: PersistedSshHostRecord[] = [];
      for (const item of parsed) {
        if (typeof item !== 'object' || item === null) continue;
        const rec = item as Record<string, unknown>;
        if (
          typeof rec.id !== 'string' ||
          typeof rec.alias !== 'string' ||
          typeof rec.host !== 'string' ||
          typeof rec.port !== 'number' ||
          typeof rec.user !== 'string' ||
          (rec.authMethod !== 'ssh-agent' && rec.authMethod !== 'identity-file') ||
          typeof rec.potsHome !== 'string'
        ) {
          continue;
        }
        records.push({
          id: rec.id,
          alias: rec.alias,
          host: rec.host,
          port: rec.port,
          user: rec.user,
          authMethod: rec.authMethod,
          ...(typeof rec.identityFile === 'string' && rec.identityFile.length > 0
            ? { identityFile: rec.identityFile }
            : {}),
          potsHome: rec.potsHome,
          fromSshConfig: rec.fromSshConfig === true,
        });
      }
      return records;
    } catch {
      return [];
    }
  }

  private save(records: readonly PersistedSshHostRecord[]): void {
    atomicWriteJsonFile(this.filePath, records, 0o600);
  }

  upsert(input: SshConnectionInput): PersistedSshHostRecord {
    const existing = [...this.list()];
    const slug = input.alias
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const id = `ssh-${slug || 'host'}`;
    const record: PersistedSshHostRecord = {
      id,
      alias: input.alias,
      host: input.host,
      port: input.port,
      user: input.user,
      authMethod: input.authMethod,
      ...(input.authMethod === 'identity-file' && input.identityFile
        ? { identityFile: input.identityFile }
        : {}),
      potsHome: input.potsHome,
      fromSshConfig: input.fromSshConfig,
    };

    const idx = existing.findIndex((item) => item.id === id || item.alias === input.alias);
    if (idx >= 0) {
      existing[idx] = { ...record, id: existing[idx].id };
      this.save(existing);
      return existing[idx];
    }
    existing.push(record);
    this.save(existing);
    return record;
  }

  remove(hostId: string): boolean {
    const existing = this.list();
    const next = existing.filter((item) => item.id !== hostId);
    if (next.length === existing.length) {
      return false;
    }
    this.save(next);
    return true;
  }
}
