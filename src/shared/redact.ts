const SECRET_PLACEHOLDER = '[secret]';

const EXCLUDED_EXACT_KEYS: ReadonlySet<string> = new Set([
  'secretsMasked',
  'passwordFileMasked',
]);

const SENSITIVE_KEY_PATTERN =
  /(?:^|[_-])(token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie|webhook[_-]?secret)$/i;

const SENSITIVE_CAMEL_KEY_PATTERN =
  /[a-z](?:Token|Secret|Password|Passwd|ApiKey|AccessKey|PrivateKey|ClientSecret|WebhookSecret)$/;

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/g,
];

export function isSensitiveFieldKey(key: string): boolean {
  if (EXCLUDED_EXACT_KEYS.has(key)) {
    return false;
  }
  if (key.endsWith('Tokens') || key.endsWith('_tokens') || key.endsWith('-tokens')) {
    return false;
  }
  return SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_CAMEL_KEY_PATTERN.test(key);
}

export function redactText(text: string): string {
  let result = text;
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    result = result.replace(pattern, SECRET_PLACEHOLDER);
  }
  return result;
}

export function redactJsonText(rawText: string, prettyIndent: number): string {
  try {
    const parsed: unknown = JSON.parse(rawText);
    const redacted = redactSensitivePayload(parsed);
    return prettyIndent > 0
      ? JSON.stringify(redacted, null, prettyIndent)
      : JSON.stringify(redacted);
  } catch {
    return redactText(rawText);
  }
}

function redactNode(value: unknown, ancestors: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return '[circular]';
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactNode(item, ancestors));
    }

    const output: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (isSensitiveFieldKey(key)) {
        output[key] = SECRET_PLACEHOLDER;
        continue;
      }
      output[key] = redactNode(entryValue, ancestors);
    }
    return output;
  } finally {
    ancestors.delete(value);
  }
}

export function redactSensitivePayload<T>(value: T): T {
  const seen = new WeakSet<object>();
  return redactNode(value, seen) as T;
}

export function formatSecretRef(fileName: string, exists: boolean): string {
  const trimmed = fileName.trim().replace(/\\/g, '/');
  const displayName = trimmed.length > 0 ? trimmed : 'unknown';
  const normalized =
    displayName.startsWith('~/') ||
    displayName.startsWith('secrets/') ||
    displayName.startsWith('bots/')
      ? displayName
      : displayName.startsWith('/')
        ? displayName.slice(displayName.lastIndexOf('/') + 1) || 'unknown'
        : `secrets/${displayName.replace(/^secrets\//, '')}`;
  return exists ? `${normalized} [secret]` : `${normalized} [missing]`;
}

export function formatDisplayPath(targetPath: string, homeDir: string): string {
  if (homeDir.length === 0) {
    return targetPath;
  }
  const normalizedHome = homeDir.endsWith('/') ? homeDir.slice(0, -1) : homeDir;
  if (targetPath === normalizedHome) {
    return '~';
  }
  if (targetPath.startsWith(`${normalizedHome}/`)) {
    return `~${targetPath.slice(normalizedHome.length)}`;
  }
  if (targetPath.startsWith(`${normalizedHome}\\`)) {
    return `~/${targetPath.slice(normalizedHome.length + 1).replace(/\\/g, '/')}`;
  }
  return targetPath;
}

export function formatDisplayPathForHomes(
  targetPath: string,
  homeDirs: readonly string[],
): string {
  for (const homeDir of homeDirs) {
    if (homeDir.length === 0) {
      continue;
    }
    const formatted = formatDisplayPath(targetPath, homeDir);
    if (formatted !== targetPath) {
      return formatted;
    }
  }
  return targetPath;
}
