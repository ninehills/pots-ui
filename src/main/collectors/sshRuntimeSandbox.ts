import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandLocalHome, safeRealpath } from '../safetyGuard.js';

const MAX_SANDBOX_SCAN_DEPTH = 3;
const MAX_SANDBOX_FILE_BYTES = 1_048_576;
const IGNORE_UNKNOWN_DIRECTIVE = 'IgnoreUnknown UseKeychain,AddKeysToAgent';
const DEFAULT_OPENSSH_KEY_NAMES: readonly string[] = [
  'id_ed25519',
  'id_ed25519_sk',
  'id_ecdsa',
  'id_ecdsa_sk',
  'id_rsa',
];
const HOST_SSH_ABS_PATH_PATTERN = /(?:\/Users\/|\/home\/)[^/\s"']+\/\.ssh(\/[^\s"']*)?/g;
const TILDE_SSH_PATH_PATTERN = /(^|[\s="'])~\/\.ssh(\/[^\s"']*)?/g;
const USE_KEYCHAIN_PATTERN = /^\s*UseKeychain\b/im;
const HOST_SSH_DETECT_PATTERN = /(?:\/Users\/|\/home\/)[^/\s"']+\/\.ssh(?:\/|$|\s|["'])/;

export type SshStrictHostKeyCheckingMode = 'accept-new' | 'yes' | 'no';

export interface SshRuntimeSandboxOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly tmpDir?: string;
}

export interface PreparedSshRuntime {
  readonly active: boolean;
  readonly sourceDir: string;
  readonly sourceConfigPath: string;
  readonly effectiveConfigPath?: string;
  readonly knownHostsPath?: string;
  readonly sandboxDir?: string;
  readonly strictHostKeyChecking: SshStrictHostKeyCheckingMode;
}

interface ScannedSourceEntry {
  readonly relPath: string;
  readonly fullPath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly uid: number;
}

let sandboxInstanceCounter = 0;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitDirectiveArgs(rawValue: string): string[] {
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
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
}

export function resolveStrictHostKeyChecking(
  env: NodeJS.ProcessEnv,
): SshStrictHostKeyCheckingMode {
  const raw = env.POTS_UI_SSH_STRICT_HOST_KEY_CHECKING?.trim().toLowerCase();
  if (raw === 'yes' || raw === 'no' || raw === 'accept-new') {
    return raw;
  }
  return 'accept-new';
}

function isWritablePath(targetPath: string): boolean {
  try {
    fs.accessSync(targetPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function shouldSkipEntryName(name: string): boolean {
  return name.startsWith('control-') || name.endsWith('.lock');
}

function scanSourceDirectory(
  sourceDir: string,
  relPrefix: string,
  depth: number,
  out: ScannedSourceEntry[],
): void {
  if (depth > MAX_SANDBOX_SCAN_DEPTH) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (shouldSkipEntryName(entry.name)) {
      continue;
    }
    const fullPath = path.join(sourceDir, entry.name);
    const relPath = relPrefix.length > 0 ? path.posix.join(relPrefix, entry.name) : entry.name;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
    }
    if (stat.isDirectory()) {
      scanSourceDirectory(fullPath, relPath, depth + 1, out);
      continue;
    }
    if (!stat.isFile()) {
      continue;
    }
    if (stat.size > MAX_SANDBOX_FILE_BYTES) {
      continue;
    }
    out.push({
      relPath,
      fullPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      mode: stat.mode,
      uid: stat.uid,
    });
  }
}

function resolveIncludeTargetsInSource(
  rawPattern: string,
  sourceDir: string,
  homeDir: string,
): string[] {
  let normalizedPattern = rawPattern;
  const hostMatch = /^(?:\/Users\/|\/home\/)[^/]+\/\.ssh(?:\/(.*))?$/.exec(rawPattern);
  if (hostMatch) {
    normalizedPattern = hostMatch[1] ? path.join(sourceDir, hostMatch[1]) : sourceDir;
  } else if (rawPattern === '~/.ssh' || rawPattern.startsWith('~/.ssh/')) {
    const suffix = rawPattern.slice('~/.ssh'.length).replace(/^\//, '');
    normalizedPattern = suffix.length > 0 ? path.join(sourceDir, suffix) : sourceDir;
  } else if (rawPattern.startsWith('~/') || rawPattern === '~') {
    normalizedPattern = expandLocalHome(rawPattern, homeDir);
  } else if (!path.isAbsolute(rawPattern)) {
    normalizedPattern = path.resolve(sourceDir, rawPattern);
  }

  if (!normalizedPattern.includes('*') && !normalizedPattern.includes('?')) {
    return fs.existsSync(normalizedPattern) ? [normalizedPattern] : [];
  }
  const dir = path.dirname(normalizedPattern);
  const matcher = wildcardToRegex(path.basename(normalizedPattern));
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

function collectConfigFilesRecursive(params: {
  readonly filePath: string;
  readonly sourceDir: string;
  readonly homeDir: string;
  readonly depth: number;
  readonly visited: Set<string>;
  readonly outFiles: Set<string>;
}): void {
  if (params.depth > MAX_SANDBOX_SCAN_DEPTH + 1 || !fs.existsSync(params.filePath)) {
    return;
  }
  const realFile = safeRealpath(params.filePath);
  if (params.visited.has(realFile)) {
    return;
  }
  params.visited.add(realFile);
  params.outFiles.add(realFile);

  let content: string;
  try {
    content = fs.readFileSync(realFile, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const lineMatch = /^Include(?:\s*=\s*|\s+)(.+)$/i.exec(trimmed);
    if (!lineMatch) {
      continue;
    }
    for (const pattern of splitDirectiveArgs(lineMatch[1].trim())) {
      const targets = resolveIncludeTargetsInSource(pattern, params.sourceDir, params.homeDir);
      for (const target of targets) {
        collectConfigFilesRecursive({
          filePath: target,
          sourceDir: params.sourceDir,
          homeDir: params.homeDir,
          depth: params.depth + 1,
          visited: params.visited,
          outFiles: params.outFiles,
        });
      }
    }
  }
}

function sanitizeSshConfigContent(params: {
  readonly rawContent: string;
  readonly sandboxDir: string;
  readonly sourceDir: string;
  readonly homeDir: string;
}): string {
  const sourceDirPattern = new RegExp(
    `${escapeRegExp(params.sourceDir)}(/[^\\s"']*)?`,
    'g',
  );
  const lines = params.rawContent.split(/\r?\n/);
  const outputLines: string[] = [];

  const hasIgnoreUnknown = lines.some((line) =>
    /^\s*IgnoreUnknown\b.*UseKeychain/i.test(line),
  );
  if (!hasIgnoreUnknown) {
    outputLines.push(IGNORE_UNKNOWN_DIRECTIVE);
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      outputLines.push(line);
      continue;
    }

    const identityAgentMatch = /^(\s*IdentityAgent(?:\s*=\s*|\s+))(.+)$/i.exec(line);
    if (identityAgentMatch) {
      const agentArgs = splitDirectiveArgs(identityAgentMatch[2].trim());
      const firstArg = agentArgs[0] ?? '';
      const lowerArg = firstArg.toLowerCase();
      if (lowerArg !== 'none' && lowerArg !== 'ssh_auth_sock' && firstArg.length > 0) {
        const resolvedAgent =
          firstArg.startsWith('~/') || firstArg === '~'
            ? expandLocalHome(firstArg, params.homeDir)
            : firstArg;
        if (!fs.existsSync(resolvedAgent)) {
          outputLines.push('# IdentityAgent removed by pots-ui sandbox (not present in runtime)');
          continue;
        }
      }
    }

    let rewritten = line.replace(
      HOST_SSH_ABS_PATH_PATTERN,
      (_match, suffix: string | undefined) => `${params.sandboxDir}${suffix ?? ''}`,
    );
    rewritten = rewritten.replace(
      TILDE_SSH_PATH_PATTERN,
      (_match, prefix: string, suffix: string | undefined) =>
        `${prefix}${params.sandboxDir}${suffix ?? ''}`,
    );
    if (params.sourceDir !== params.sandboxDir) {
      rewritten = rewritten.replace(
        sourceDirPattern,
        (_match, suffix: string | undefined) => `${params.sandboxDir}${suffix ?? ''}`,
      );
    }
    outputLines.push(rewritten);
  }

  return `${outputLines.join('\n')}\n`;
}

function readKnownHostsLines(filePath: string): string[] {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  try {
    return fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

function mergeKnownHosts(sourcePath: string | undefined, existingSandboxLines: readonly string[]): string {
  const merged: string[] = [];
  const seen = new Set<string>();
  const appendLines = (lines: readonly string[]): void => {
    for (const line of lines) {
      if (!seen.has(line)) {
        seen.add(line);
        merged.push(line);
      }
    }
  };
  if (sourcePath) {
    appendLines(readKnownHostsLines(sourcePath));
  }
  appendLines(existingSandboxLines);
  return merged.length > 0 ? `${merged.join('\n')}\n` : '';
}

function removeStaleSandboxFiles(
  dir: string,
  expectedRelPaths: ReadonlySet<string>,
  relPrefix: string,
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = relPrefix.length > 0 ? path.posix.join(relPrefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      removeStaleSandboxFiles(fullPath, expectedRelPaths, relPath);
      try {
        if (fs.readdirSync(fullPath).length === 0) {
          fs.rmdirSync(fullPath);
        }
      } catch {
        // Ignore non-empty or already removed directory
      }
      continue;
    }
    if (relPath === 'known_hosts') {
      continue;
    }
    if (!expectedRelPaths.has(relPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // Ignore already removed file
      }
    }
  }
}

export class SshRuntimeSandbox {
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly sandboxDir: string;
  private lastDigest: string | undefined;
  private lastPrepared: PreparedSshRuntime | undefined;
  private createdSandbox = false;

  constructor(options: SshRuntimeSandboxOptions) {
    this.env = options.env;
    this.homeDir = options.homeDir;
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const baseTmpDir = options.tmpDir ?? os.tmpdir();
    sandboxInstanceCounter += 1;
    const suffix = sandboxInstanceCounter === 1 ? '' : `-${sandboxInstanceCounter}`;
    this.sandboxDir = path.join(baseTmpDir, `pots-ui-ssh-runtime-${uid}-${process.pid}${suffix}`);
  }

  private resolveSourcePaths(): {
    readonly sourceDir: string;
    readonly sourceConfigPath: string;
    readonly explicitSshDir: boolean;
    readonly explicitConfig: boolean;
  } {
    const rawSshDir = this.env.POTS_UI_SSH_DIR?.trim();
    const rawConfigPath = this.env.POTS_UI_SSH_CONFIG_PATH?.trim();

    if (rawSshDir && rawSshDir.length > 0) {
      const sourceDir = expandLocalHome(rawSshDir, this.homeDir);
      const sourceConfigPath =
        rawConfigPath && rawConfigPath.length > 0
          ? expandLocalHome(rawConfigPath, this.homeDir)
          : path.join(sourceDir, 'config');
      return {
        sourceDir,
        sourceConfigPath,
        explicitSshDir: true,
        explicitConfig: Boolean(rawConfigPath && rawConfigPath.length > 0),
      };
    }

    if (rawConfigPath && rawConfigPath.length > 0) {
      const sourceConfigPath = expandLocalHome(rawConfigPath, this.homeDir);
      return {
        sourceDir: path.dirname(sourceConfigPath),
        sourceConfigPath,
        explicitSshDir: false,
        explicitConfig: true,
      };
    }

    const sourceDir = path.join(this.homeDir, '.ssh');
    return {
      sourceDir,
      sourceConfigPath: path.join(sourceDir, 'config'),
      explicitSshDir: false,
      explicitConfig: false,
    };
  }

  private shouldActivateSandbox(params: {
    readonly sourceDir: string;
    readonly sourceConfigPath: string;
    readonly explicitSshDir: boolean;
    readonly scannedEntries: readonly ScannedSourceEntry[];
    readonly configFiles: ReadonlySet<string>;
  }): boolean {
    if (params.explicitSshDir) {
      return true;
    }
    if (!isWritablePath(params.sourceDir)) {
      return true;
    }
    if (fs.existsSync(params.sourceConfigPath) && !isWritablePath(params.sourceConfigPath)) {
      return true;
    }

    const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    for (const entry of params.scannedEntries) {
      if (currentUid !== undefined && entry.uid !== currentUid) {
        return true;
      }
      if ((entry.mode & 0o077) !== 0) {
        return true;
      }
    }

    for (const configFile of params.configFiles) {
      try {
        const text = fs.readFileSync(configFile, 'utf8');
        if (USE_KEYCHAIN_PATTERN.test(text) || HOST_SSH_DETECT_PATTERN.test(text)) {
          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  prepare(): PreparedSshRuntime {
    const strictHostKeyChecking = resolveStrictHostKeyChecking(this.env);
    const { sourceDir, sourceConfigPath, explicitSshDir, explicitConfig } =
      this.resolveSourcePaths();

    const sourceDirExists = fs.existsSync(sourceDir);
    const sourceConfigExists = fs.existsSync(sourceConfigPath);

    if (!sourceDirExists && !sourceConfigExists) {
      return {
        active: false,
        sourceDir,
        sourceConfigPath,
        ...(explicitConfig ? { effectiveConfigPath: sourceConfigPath } : {}),
        strictHostKeyChecking,
      };
    }

    const scannedEntries: ScannedSourceEntry[] = [];
    if (sourceDirExists) {
      scanSourceDirectory(sourceDir, '', 0, scannedEntries);
      scannedEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
    }

    const configFiles = new Set<string>();
    if (sourceConfigExists) {
      collectConfigFilesRecursive({
        filePath: sourceConfigPath,
        sourceDir,
        homeDir: this.homeDir,
        depth: 0,
        visited: new Set<string>(),
        outFiles: configFiles,
      });
    }

    const active = this.shouldActivateSandbox({
      sourceDir,
      sourceConfigPath,
      explicitSshDir,
      scannedEntries,
      configFiles,
    });

    if (!active) {
      return {
        active: false,
        sourceDir,
        sourceConfigPath,
        ...(explicitConfig || sourceConfigExists ? { effectiveConfigPath: sourceConfigPath } : {}),
        strictHostKeyChecking,
      };
    }

    const digest = [
      sourceDir,
      sourceConfigPath,
      ...scannedEntries.map((entry) => `${entry.relPath}:${entry.size}:${entry.mtimeMs}`),
    ].join('|');

    if (
      this.lastDigest === digest &&
      this.lastPrepared &&
      fs.existsSync(this.sandboxDir)
    ) {
      return {
        ...this.lastPrepared,
        strictHostKeyChecking,
      };
    }

    const sandboxKnownHostsPath = path.join(this.sandboxDir, 'known_hosts');
    const previousSandboxKnownHosts = readKnownHostsLines(sandboxKnownHostsPath);

    fs.mkdirSync(this.sandboxDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.sandboxDir, 0o700);
    this.createdSandbox = true;

    const expectedRelPaths = new Set<string>();
    const realSourceDir = safeRealpath(sourceDir);
    let sourceKnownHostsPath: string | undefined;

    for (const entry of scannedEntries) {
      expectedRelPaths.add(entry.relPath);
      const destPath = path.join(this.sandboxDir, ...entry.relPath.split('/'));
      const destDir = path.dirname(destPath);
      fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(destDir, 0o700);

      if (entry.relPath === 'known_hosts') {
        sourceKnownHostsPath = entry.fullPath;
        continue;
      }

      const realEntryPath = safeRealpath(entry.fullPath);
      if (configFiles.has(realEntryPath)) {
        const rawText = fs.readFileSync(entry.fullPath, 'utf8');
        const sanitized = sanitizeSshConfigContent({
          rawContent: rawText,
          sandboxDir: this.sandboxDir,
          sourceDir: realSourceDir,
          homeDir: this.homeDir,
        });
        fs.writeFileSync(destPath, sanitized, { encoding: 'utf8', mode: 0o600 });
        fs.chmodSync(destPath, 0o600);
      } else {
        // Use kernel-level copyFileSync so private key bytes are never loaded into JS strings.
        fs.copyFileSync(entry.fullPath, destPath);
        fs.chmodSync(destPath, 0o600);
      }
    }

    const defaultSandboxKeyPaths = DEFAULT_OPENSSH_KEY_NAMES.map((keyName) =>
      path.join(this.sandboxDir, keyName),
    ).filter((keyPath) => fs.existsSync(keyPath));
    const fallbackIdentityBlock =
      defaultSandboxKeyPaths.length > 0
        ? [
            '',
            'Host *',
            ...defaultSandboxKeyPaths.map((keyPath) => `  IdentityFile ${keyPath}`),
            '',
          ].join('\n')
        : '';

    const configRel = path.relative(realSourceDir, safeRealpath(sourceConfigPath));
    const configInsideSource = !configRel.startsWith('..') && !path.isAbsolute(configRel);
    let effectiveConfigPath: string | undefined;
    if (sourceConfigExists) {
      const targetConfigRel = configInsideSource
        ? configRel.split(path.sep).join('/')
        : 'config';
      effectiveConfigPath = path.join(this.sandboxDir, ...targetConfigRel.split('/'));
      if (!configInsideSource) {
        expectedRelPaths.add('config');
        const rawText = fs.readFileSync(sourceConfigPath, 'utf8');
        const sanitized = sanitizeSshConfigContent({
          rawContent: rawText,
          sandboxDir: this.sandboxDir,
          sourceDir: realSourceDir,
          homeDir: this.homeDir,
        });
        fs.writeFileSync(effectiveConfigPath, `${sanitized}${fallbackIdentityBlock}`, {
          encoding: 'utf8',
          mode: 0o600,
        });
        fs.chmodSync(effectiveConfigPath, 0o600);
      } else if (fallbackIdentityBlock.length > 0) {
        fs.appendFileSync(effectiveConfigPath, fallbackIdentityBlock, 'utf8');
        fs.chmodSync(effectiveConfigPath, 0o600);
      }
    } else if (defaultSandboxKeyPaths.length > 0) {
      expectedRelPaths.add('config');
      effectiveConfigPath = path.join(this.sandboxDir, 'config');
      const minimalConfig = `${IGNORE_UNKNOWN_DIRECTIVE}\n${fallbackIdentityBlock}`;
      fs.writeFileSync(effectiveConfigPath, minimalConfig, { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(effectiveConfigPath, 0o600);
    }

    const mergedKnownHosts = mergeKnownHosts(sourceKnownHostsPath, previousSandboxKnownHosts);
    fs.writeFileSync(sandboxKnownHostsPath, mergedKnownHosts, { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(sandboxKnownHostsPath, 0o600);

    removeStaleSandboxFiles(this.sandboxDir, expectedRelPaths, '');

    const prepared: PreparedSshRuntime = {
      active: true,
      sourceDir,
      sourceConfigPath,
      ...(effectiveConfigPath ? { effectiveConfigPath } : {}),
      knownHostsPath: sandboxKnownHostsPath,
      sandboxDir: this.sandboxDir,
      strictHostKeyChecking,
    };

    this.lastDigest = digest;
    this.lastPrepared = prepared;
    return prepared;
  }

  mapIdentityFile(identityFile: string): string {
    const prepared = this.prepare();
    if (!prepared.active || !prepared.sandboxDir) {
      return expandLocalHome(identityFile, this.homeDir);
    }

    let relPath: string | undefined;
    if (identityFile.startsWith('~/.ssh/')) {
      relPath = identityFile.slice('~/.ssh/'.length);
    } else {
      const hostMatch = /^(?:\/Users\/|\/home\/)[^/]+\/\.ssh\/(.+)$/.exec(identityFile);
      if (hostMatch) {
        relPath = hostMatch[1];
      } else if (identityFile.startsWith(`${prepared.sourceDir}/`)) {
        relPath = identityFile.slice(prepared.sourceDir.length + 1);
      } else if (identityFile.startsWith(`${prepared.sandboxDir}/`)) {
        return identityFile;
      }
    }

    if (relPath && relPath.length > 0) {
      const candidate = path.join(prepared.sandboxDir, ...relPath.split('/'));
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return expandLocalHome(identityFile, this.homeDir);
  }

  foldDisplayPath(rawPath: string): string {
    const prepared = this.lastPrepared;
    const candidates: string[] = [this.sandboxDir];
    if (prepared?.sourceDir) {
      candidates.push(prepared.sourceDir);
      const realSource = safeRealpath(prepared.sourceDir);
      if (!candidates.includes(realSource)) {
        candidates.push(realSource);
      }
    }
    const realSandbox = safeRealpath(this.sandboxDir);
    if (!candidates.includes(realSandbox)) {
      candidates.push(realSandbox);
    }

    for (const prefix of candidates) {
      if (rawPath === prefix) {
        return '~/.ssh';
      }
      if (rawPath.startsWith(`${prefix}/`)) {
        return `~/.ssh/${rawPath.slice(prefix.length + 1)}`;
      }
    }

    const hostMatch = /^(?:\/Users\/|\/home\/)[^/]+\/\.ssh(\/.*)?$/.exec(rawPath);
    if (hostMatch) {
      return `~/.ssh${hostMatch[1] ?? ''}`;
    }

    return rawPath;
  }

  redactSandboxText(text: string): string {
    let result = text;
    const prefixes = new Set<string>([this.sandboxDir, safeRealpath(this.sandboxDir)]);
    if (this.lastPrepared?.sourceDir) {
      prefixes.add(this.lastPrepared.sourceDir);
      prefixes.add(safeRealpath(this.lastPrepared.sourceDir));
    }
    for (const prefix of prefixes) {
      if (prefix.length > 0 && result.includes(prefix)) {
        result = result.split(prefix).join('~/.ssh');
      }
    }
    return result;
  }

  getSandboxDir(): string {
    return this.sandboxDir;
  }

  dispose(): void {
    if (!this.createdSandbox && !fs.existsSync(this.sandboxDir)) {
      return;
    }
    this.lastDigest = undefined;
    this.lastPrepared = undefined;
    this.createdSandbox = false;
    try {
      fs.rmSync(this.sandboxDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on shutdown
    }
  }
}
