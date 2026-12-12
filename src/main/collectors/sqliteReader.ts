import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createIpcError } from '../../shared/ipcChannels.js';
import { redactJsonText, redactSensitivePayload, redactText } from '../../shared/redact.js';
import type {
  ActiveChildTask,
  BotChannelBinding,
  BotRoutineRecord,
  BotRoutineRunRecord,
  BotTimerRecord,
  BotWakeRecord,
  ChannelMessage,
  ChannelPlaceItem,
  ChannelPlatform,
  ConversationEntryDetail,
  ConversationEntryFilterKind,
  ConversationEntryItem,
  ConversationHistory,
  ConversationPageDetail,
  ConversationPageMeta,
  ConversationPageQuery,
  ConversationPageSegment,
  ConversationToolCallDetail,
  DurableRawTaskStatus,
  DurableTaskRecordItem,
  EntryTokenUsageDetail,
  LiveSession,
  ModelTokenDistribution,
  SpanNode,
  SpanTrace,
  SubagentBreadcrumbItem,
  SubagentSessionDetail,
  SubagentStatus,
  SubagentTaskNode,
  SubagentTokenUsageSummary,
  SubagentTreeFilter,
  SubmissionQueueItem,
  SubmissionRawStatus,
  SubmissionUiStatus,
  ThinkingLevel,
  TokenUsageBucket,
  TokenUsageMetric,
  WakeDecision,
} from '../../shared/types/pots.js';

const ROOT_CONVERSATION_ID = 1;
const DEFAULT_CONTEXT_WINDOW_TOKENS = 1_048_576;
const DEFAULT_COMPACT_RATIO = 0.9375;
const TURN_PAGE_RECOMMENDED_RATIO = 0.7;
const TURN_PAGE_RECOMMENDED_CAP_TOKENS = 400_000;

function computeTurnPageRecommendedTokens(compactAtTokens: number): number {
  return Math.min(
    TURN_PAGE_RECOMMENDED_CAP_TOKENS,
    Math.round(compactAtTokens * TURN_PAGE_RECOMMENDED_RATIO),
  );
}
const SQLITE_READ_TIMEOUT_MS = 3000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const FORBIDDEN_PATH_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DEFAULT_PAGE_ENTRIES_LIMIT = 500;
const MAX_PAGE_ENTRIES_LIMIT = 2000;

const AGY_HEADER_PATTERN =
  /^\[agy\]\s+(\S+)(?:\s+([\s\S]+?))?\s+→\s+([A-Za-z_]+)(?:\s+in\s+([\d.]+)\s*s)?$/;

const EXIT_CODE_PATTERN = /Command exited with code (-?\d+)/;
const BRIEF_ENVELOPE_PATTERN = /^\[brief from [^\]]+; you are child [^\]]+\]\r?\n?/;

export interface LiveControlContext {
  readonly used: number;
  readonly window: number;
  readonly compactAt: number;
  readonly cache?: {
    readonly requests: number;
    readonly input: number;
    readonly cacheRead: number;
    readonly cost: number;
    readonly missed: number;
    readonly missedCost: number;
  };
}

export interface LiveControlChild {
  readonly id: string;
  readonly title?: string;
  readonly conversationId?: string | number;
  readonly parent?: string;
  readonly place?: string;
  readonly routine?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly stoppedAt?: number;
  readonly since?: number;
  readonly activity?: {
    readonly calls?: readonly {
      readonly tool?: string;
      readonly name?: string;
      readonly command?: string;
      readonly summary?: string;
      readonly since?: number;
      readonly output?: string;
      readonly lastOutput?: string;
      readonly lastOutputAt?: number;
    }[];
    readonly model?: Record<string, unknown>;
    readonly waiting?: number;
  };
}

export interface RawPlaceTrafficFact {
  readonly channelId: string;
  readonly placeAddress: string;
  readonly placeName: string;
  readonly placeKind: 'channel' | 'group' | 'dm';
  readonly updatedAt: number;
  readonly messages1h: number;
  readonly wakes1h: number;
  readonly messages24h: number;
  readonly wakes24h: number;
  readonly lastActiveAt: number;
}

export interface RawChannelEventFact {
  readonly id: string;
  readonly channelId: string;
  readonly placeAddress: string;
  readonly placeName: string;
  readonly senderAddress: string;
  readonly senderName: string;
  readonly senderIsBot: boolean;
  readonly fromMe: boolean;
  readonly mentionsMe: boolean;
  readonly wakeDecision: WakeDecision;
  readonly text: string;
  readonly timestamp: number;
  readonly traceId?: string;
}

export interface RawWakeSourceFact {
  readonly id: string;
  readonly source: string;
  readonly timestamp: number;
  readonly note: string;
}

export interface BotSqliteOverview {
  readonly exists: boolean;
  readonly degradedReason?: string;
  readonly promptVersion?: string;
  readonly pageIndex: number;
  readonly lastTurnPageAt?: number;
  readonly estimatedUsedTokens: number;
  readonly activeChildrenCount: number;
  readonly totalSubagentsCount: number;
  readonly pendingTimersCount: number;
  readonly workingActive: boolean;
  readonly tokenSummary24h: {
    readonly totalInputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
    readonly requestsCount: number;
  };
  readonly placeFacts: readonly RawPlaceTrafficFact[];
  readonly collaborationEvents: readonly RawChannelEventFact[];
  readonly wakeSources: readonly RawWakeSourceFact[];
}

export interface BotSqliteDetailData {
  readonly liveSession: LiveSession;
  readonly history: ConversationHistory;
  readonly traces: readonly SpanTrace[];
  readonly tokenUsage: TokenUsageMetric;
  readonly channelPlaces: readonly ChannelPlaceItem[];
  readonly channelMessages: readonly ChannelMessage[];
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly collaborationEvents: readonly RawChannelEventFact[];
  readonly wakeSources: readonly RawWakeSourceFact[];
}

type SqliteReadOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'missing' | 'busy' | 'corrupt' | 'error'; readonly message: string };

interface RawEntryRow {
  readonly id: number;
  readonly conversation_id: number;
  readonly head: number | null;
  readonly commit_seq: number;
  readonly record: string;
}

interface RawSubmissionRow {
  readonly id: number;
  readonly conversation_id: number;
  readonly request_id: string | null;
  readonly status: string;
  readonly record: string;
}

interface RawTaskRow {
  readonly id: number;
  readonly conversation_id: number;
  readonly kind: string;
  readonly status: string;
  readonly abort_requested: number;
  readonly background: number;
  readonly record: string;
}

interface RawConversationRow {
  readonly id: number;
  readonly owner_conversation_id: number | null;
  readonly owner_task_id: number | null;
  readonly record: string;
}

interface RawSpanRow {
  readonly span_id: string;
  readonly trace_id: string;
  readonly parent_id: string | null;
  readonly name: string;
  readonly start_at: number;
  readonly end_at: number;
  readonly status: string;
  readonly error: string | null;
  readonly attributes: string | null;
  readonly links: string | null;
}

interface ParsedToolResult {
  readonly callId: string;
  readonly toolName: string;
  readonly resultText: string;
  readonly isError: boolean;
  readonly durationMs: number;
  readonly timestamp: number;
}

interface BuiltConversationPage {
  readonly meta: ConversationPageMeta;
  readonly entries: readonly ConversationEntryDetail[];
}

interface SubagentFlatEntry {
  readonly node: SubagentTaskNode;
  readonly parentChildId?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function safeJsonParse(raw: string | null | undefined): unknown {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function cloneJsonValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function truncatePreview(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(0, maxLength - 1))}…`;
}

function extractExitCode(text: string): number | undefined {
  const head = text.slice(0, 600);
  const match = EXIT_CODE_PATTERN.exec(head);
  if (!match) {
    return undefined;
  }
  const code = Number(match[1]);
  return Number.isInteger(code) ? code : undefined;
}

function extractModelContentText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    const rec = asRecord(item);
    if (!rec) {
      continue;
    }
    if (rec.type === 'text' && typeof rec.text === 'string') {
      parts.push(rec.text);
    } else if (rec.type === 'image') {
      parts.push('[image]');
    }
  }
  return parts.join('\n');
}

function normalizeThinkingLevel(value: unknown, fallback: ThinkingLevel): ThinkingLevel {
  switch (value) {
    case 'off':
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return value;
    default:
      return fallback;
  }
}

function normalizeWakeDecision(value: unknown): WakeDecision {
  switch (value) {
    case 'self':
    case 'log':
    case 'unlisted':
    case 'mention':
    case 'dm':
    case 'relevant':
    case 'judge_no':
    case 'heard':
    case 'interaction':
    case 'steer':
      return value;
    default:
      return null;
  }
}

function normalizeWakeReason(value: unknown): BotWakeRecord['reason'] {
  switch (value) {
    case 'mention':
    case 'dm':
    case 'relevant':
    case 'heard':
    case 'interaction':
    case 'steer':
    case 'timer':
    case 'routine':
    case 'child':
    case 'model':
      return value;
    default:
      return 'relevant';
  }
}

function normalizeEventKind(value: unknown): ChannelMessage['eventKind'] {
  switch (value) {
    case 'message':
    case 'edit':
    case 'delete':
    case 'update':
    case 'reaction_added':
    case 'interaction':
    case 'form':
    case 'system':
    case 'outbox_notice':
      return value;
    default:
      return 'system';
  }
}

function normalizeDurableTaskStatus(value: unknown): DurableRawTaskStatus {
  switch (value) {
    case 'pending':
    case 'running':
    case 'waiting':
    case 'sleeping':
    case 'completing':
    case 'terminal':
      return value;
    default:
      return 'terminal';
  }
}

function normalizeChannelPlatform(value: string): ChannelPlatform {
  const lower = value.toLowerCase();
  if (lower.includes('discord')) return 'discord';
  if (lower.includes('slack')) return 'slack';
  if (lower.includes('telegram')) return 'telegram';
  if (lower.includes('feishu') || lower.includes('lark')) return 'feishu';
  if (lower.includes('wechat') || lower.includes('wx')) return 'wechat';
  if (lower.includes('email') || lower.includes('mail')) return 'email';
  if (lower.includes('teams')) return 'teams';
  if (lower.includes('whatsapp')) return 'whatsapp';
  return 'terminal';
}

function classifySqliteError(error: unknown): {
  readonly reason: 'busy' | 'corrupt' | 'error';
  readonly message: string;
} {
  const rec = asRecord(error);
  const errcode = asNumber(rec?.errcode);
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (errcode === 5 || errcode === 6 || lower.includes('sqlite_busy') || lower.includes('database is locked')) {
    return { reason: 'busy', message };
  }
  if (
    errcode === 11 ||
    errcode === 26 ||
    lower.includes('sqlite_corrupt') ||
    lower.includes('malformed') ||
    lower.includes('not a database')
  ) {
    return { reason: 'corrupt', message };
  }
  return { reason: 'error', message };
}

function withReadOnlyDb<T>(
  dbPath: string,
  fn: (db: DatabaseSync, tables: ReadonlySet<string>) => T,
): SqliteReadOutcome<T> {
  if (!fs.existsSync(dbPath)) {
    return { ok: false, reason: 'missing', message: 'bot.sqlite 不存在' };
  }

  let db: DatabaseSync | undefined;
  let inTransaction = false;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: SQLITE_READ_TIMEOUT_MS });
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { readonly name: string }[];
    const tables = new Set<string>(tableRows.map((row) => row.name));
    db.exec('BEGIN');
    inTransaction = true;
    const value = fn(db, tables);
    db.exec('COMMIT');
    inTransaction = false;
    return { ok: true, value };
  } catch (error) {
    if (db && inTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // 忽略只读事务回滚异常
      }
    }
    const classified = classifySqliteError(error);
    return { ok: false, reason: classified.reason, message: classified.message };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // 忽略连接关闭异常
      }
    }
  }
}

function isSafePath(pathSegments: readonly unknown[]): pathSegments is readonly (string | number)[] {
  for (const segment of pathSegments) {
    if (typeof segment !== 'string' && typeof segment !== 'number') {
      return false;
    }
    if (typeof segment === 'string' && FORBIDDEN_PATH_KEYS.has(segment)) {
      return false;
    }
  }
  return true;
}

function resolveContainer(
  root: unknown,
  pathSegments: readonly (string | number)[],
  createMissing: boolean,
): { readonly parent: Record<string, unknown> | unknown[]; readonly key: string | number } | undefined {
  if (pathSegments.length === 0) {
    return undefined;
  }
  let cursor: unknown = root;
  for (let i = 0; i < pathSegments.length - 1; i += 1) {
    const seg = pathSegments[i];
    if (Array.isArray(cursor)) {
      const idx = typeof seg === 'number' ? seg : Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
        return undefined;
      }
      cursor = cursor[idx];
      continue;
    }
    const record = asRecord(cursor);
    if (!record) {
      return undefined;
    }
    const key = String(seg);
    let next = Object.hasOwn(record, key) ? record[key] : undefined;
    if (next === undefined) {
      if (!createMissing) {
        return undefined;
      }
      next = typeof pathSegments[i + 1] === 'number' ? [] : {};
      record[key] = next;
    }
    cursor = next;
  }
  const lastKey = pathSegments[pathSegments.length - 1];
  if (Array.isArray(cursor)) {
    return { parent: cursor, key: lastKey };
  }
  const record = asRecord(cursor);
  if (!record) {
    return undefined;
  }
  return { parent: record, key: String(lastKey) };
}

function getPathValue(
  parent: Record<string, unknown> | unknown[],
  key: string | number,
): unknown {
  if (Array.isArray(parent)) {
    const idx = typeof key === 'number' ? key : Number(key);
    return Number.isInteger(idx) && idx >= 0 && idx < parent.length ? parent[idx] : undefined;
  }
  return Object.hasOwn(parent, String(key)) ? parent[String(key)] : undefined;
}

function setPathValue(
  parent: Record<string, unknown> | unknown[],
  key: string | number,
  value: unknown,
): void {
  if (Array.isArray(parent)) {
    const idx = typeof key === 'number' ? key : Number(key);
    if (Number.isInteger(idx) && idx >= 0) {
      parent[idx] = value;
    }
    return;
  }
  parent[String(key)] = value;
}

function applySingleChordOp(root: unknown, op: unknown): unknown {
  if (!Array.isArray(op) || op.length === 0) {
    return root;
  }
  const tag = op[0];
  if (tag === 'r') {
    return cloneJsonValue(op[1]);
  }
  const pathArg = op[1];
  if (!Array.isArray(pathArg) || !isSafePath(pathArg)) {
    return root;
  }
  if (tag === 's') {
    if (pathArg.length === 0) {
      return cloneJsonValue(op[2]);
    }
    const target = resolveContainer(root, pathArg, true);
    if (target) {
      setPathValue(target.parent, target.key, cloneJsonValue(op[2]));
    }
    return root;
  }
  if (tag === 'd') {
    const target = resolveContainer(root, pathArg, false);
    if (!target) {
      return root;
    }
    if (Array.isArray(target.parent)) {
      const idx = typeof target.key === 'number' ? target.key : Number(target.key);
      if (Number.isInteger(idx) && idx >= 0 && idx < target.parent.length) {
        target.parent.splice(idx, 1);
      }
    } else {
      delete target.parent[String(target.key)];
    }
    return root;
  }
  if (tag === 'a') {
    const appendText = typeof op[2] === 'string' ? op[2] : '';
    if (pathArg.length === 0) {
      return typeof root === 'string' ? `${root}${appendText}` : root;
    }
    const target = resolveContainer(root, pathArg, false);
    if (target) {
      const current = getPathValue(target.parent, target.key);
      if (typeof current === 'string') {
        setPathValue(target.parent, target.key, `${current}${appendText}`);
      }
    }
    return root;
  }
  if (tag === 't') {
    const count = typeof op[2] === 'number' && op[2] >= 0 ? Math.floor(op[2]) : 0;
    if (pathArg.length === 0) {
      return typeof root === 'string' ? root.slice(count) : root;
    }
    const target = resolveContainer(root, pathArg, false);
    if (target) {
      const current = getPathValue(target.parent, target.key);
      if (typeof current === 'string') {
        setPathValue(target.parent, target.key, current.slice(count));
      }
    }
    return root;
  }
  if (tag === 'p') {
    const index = typeof op[2] === 'number' ? Math.max(0, Math.floor(op[2])) : 0;
    const remove = typeof op[3] === 'number' ? Math.max(0, Math.floor(op[3])) : 0;
    const items = Array.isArray(op[4]) ? cloneJsonValue(op[4]) : [];
    const targetList =
      pathArg.length === 0
        ? root
        : (() => {
            const target = resolveContainer(root, pathArg, false);
            return target ? getPathValue(target.parent, target.key) : undefined;
          })();
    if (Array.isArray(targetList)) {
      targetList.splice(index, remove, ...items);
    }
    return root;
  }
  if (tag === 'm') {
    const permutation = Array.isArray(op[2]) ? op[2] : undefined;
    if (!permutation) {
      return root;
    }
    if (pathArg.length === 0) {
      if (!Array.isArray(root)) {
        return root;
      }
      return permutation.map((idx) => (typeof idx === 'number' ? root[idx] : undefined));
    }
    const target = resolveContainer(root, pathArg, false);
    if (!target) {
      return root;
    }
    const prev = getPathValue(target.parent, target.key);
    if (!Array.isArray(prev)) {
      return root;
    }
    const next = permutation.map((idx) => (typeof idx === 'number' ? prev[idx] : undefined));
    setPathValue(target.parent, target.key, next);
    return root;
  }
  return root;
}

export function replayChordDocument(baseValue: unknown, deltas: readonly unknown[]): unknown {
  let state = cloneJsonValue(baseValue);
  for (const deltaFrame of deltas) {
    if (!Array.isArray(deltaFrame)) {
      continue;
    }
    for (const op of deltaFrame) {
      state = applySingleChordOp(state, op);
    }
  }
  return state;
}

function readActiveDocument(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  scopeKind: 'session' | 'conversation' | 'task',
  ownerId: number,
  kind: string,
): unknown {
  if (!tables.has('pi_documents') || !tables.has('pi_document_revisions')) {
    return undefined;
  }
  const docRow = db
    .prepare(
      'SELECT id FROM pi_documents WHERE scope_kind = ? AND owner_id = ? AND kind = ? AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1',
    )
    .get(scopeKind, ownerId, kind) as { readonly id: number } | undefined;
  if (!docRow) {
    return undefined;
  }
  const baseRow = db
    .prepare(
      "SELECT seq, content FROM pi_document_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1",
    )
    .get(docRow.id) as { readonly seq: number; readonly content: string } | undefined;
  if (!baseRow) {
    return undefined;
  }
  const deltaRows = db
    .prepare(
      "SELECT content FROM pi_document_revisions WHERE document_id = ? AND kind = 'delta' AND seq > ? ORDER BY seq ASC",
    )
    .all(docRow.id, baseRow.seq) as { readonly content: string }[];
  const baseValue = safeJsonParse(baseRow.content);
  const deltaValues = deltaRows.map((row) => safeJsonParse(row.content));
  return replayChordDocument(baseValue, deltaValues);
}

export function parseAgyThinkingBlock(
  rawThinking: string,
  callId: string,
): ConversationToolCallDetail | undefined {
  if (!rawThinking.startsWith('[agy] ')) {
    return undefined;
  }
  const firstNewline = rawThinking.indexOf('\n');
  const headerLine = firstNewline >= 0 ? rawThinking.slice(0, firstNewline).trim() : rawThinking.trim();
  const bodyText = firstNewline >= 0 ? rawThinking.slice(firstNewline + 1) : '';
  const match = AGY_HEADER_PATTERN.exec(headerLine);
  if (!match) {
    return undefined;
  }

  const toolName = match[1];
  const rawArgs = match[2];
  const rawStatus = match[3].toLowerCase();
  const durationSec = match[4];

  let argsJson = '{}';
  let argsPreview = '{}';
  if (rawArgs) {
    const parsedArgs = safeJsonParse(rawArgs);
    if (parsedArgs !== undefined) {
      const redactedArgs = redactSensitivePayload(parsedArgs);
      argsJson = JSON.stringify(redactedArgs, null, 2);
      argsPreview = truncatePreview(JSON.stringify(redactedArgs), 160);
    } else {
      argsJson = redactText(rawArgs);
      argsPreview = truncatePreview(argsJson, 160);
    }
  }

  let status: ConversationToolCallDetail['status'];
  if (rawStatus === 'completed') {
    status = 'completed';
  } else if (rawStatus === 'aborted' || rawStatus === 'cancelled') {
    status = 'aborted';
  } else if (rawStatus === 'running' || rawStatus === 'in_progress') {
    status = 'running';
  } else {
    status = 'failed';
  }

  const isError = status === 'failed' || status === 'aborted';
  const durationMs = durationSec ? Math.round(Number(durationSec) * 1000) : 0;
  const resultText = redactText(bodyText.trim());
  const exitCode = extractExitCode(resultText);

  return {
    callId,
    toolName,
    source: 'agy-native',
    argsJson,
    argsPreview,
    status,
    ...(exitCode !== undefined ? { exitCode } : {}),
    isError,
    durationMs,
    resultText,
    resultPreview: truncatePreview(resultText, 200),
  };
}

export function parseHandoffMarkdown(text: string): {
  readonly handoffNote?: string;
  readonly handoffNotesMd?: string;
} {
  const noteHeading = '## What you wrote to yourself when you turned the page';
  const fullNotesPrefix = '## Full notes (';
  const noteIdx = text.indexOf(noteHeading);
  const fullIdx = text.indexOf(fullNotesPrefix);

  let handoffNote: string | undefined;
  if (noteIdx >= 0) {
    const start = noteIdx + noteHeading.length;
    const end = fullIdx > start ? fullIdx : text.length;
    const candidate = text.slice(start, end).trim();
    if (candidate.length > 0 && candidate !== '(empty)') {
      handoffNote = redactText(candidate);
    }
  }

  let handoffNotesMd: string | undefined;
  if (fullIdx >= 0) {
    const lineEnd = text.indexOf('\n', fullIdx);
    const body = lineEnd >= 0 ? text.slice(lineEnd + 1).trim() : '';
    if (body.length > 0 && body !== '(the notes are empty)') {
      handoffNotesMd = redactText(body);
    }
  }

  return { handoffNote, handoffNotesMd };
}

function mapSubmissionRow(row: RawSubmissionRow): SubmissionQueueItem {
  const rec = asRecord(safeJsonParse(row.record));
  const rawType = asString(rec?.type);
  const submissionType: SubmissionQueueItem['submissionType'] =
    rawType === 'write' || rawType === 'continue' ? rawType : 'input';

  const rawStatus: SubmissionRawStatus =
    row.status === 'queued' || row.status === 'placed' || row.status === 'done' || row.status === 'unanswered'
      ? row.status
      : 'done';

  const failureReason = asString(rec?.reason);
  const rawFailureDetail = asString(rec?.detail) ?? asString(rec?.error) ?? asString(rec?.message);
  const failureDetail = rawFailureDetail ? redactText(rawFailureDetail) : undefined;

  let uiStatus: SubmissionUiStatus;
  if (rawStatus === 'queued') {
    uiStatus = 'queued';
  } else if (rawStatus === 'placed') {
    uiStatus = 'running';
  } else if (rawStatus === 'done') {
    uiStatus = 'completed';
  } else {
    uiStatus = failureReason === 'aborted' ? 'aborted' : 'failed';
  }

  const traceRec = asRecord(rec?.trace);
  const entryId = asNumber(rec?.entry);
  const answerEntryId = asNumber(rec?.answer);
  const traceparent = asString(traceRec?.traceparent);

  return {
    id: row.id,
    conversationId: row.conversation_id,
    ...(row.request_id ? { requestId: row.request_id } : {}),
    submissionType,
    rawStatus,
    uiStatus,
    ...(entryId !== undefined ? { entryId } : {}),
    ...(answerEntryId !== undefined ? { answerEntryId } : {}),
    ...(failureReason ? { failureReason } : {}),
    ...(failureDetail ? { failureDetail } : {}),
    ...(traceparent ? { traceparent } : {}),
  };
}

function readConversationSubmissions(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  conversationId: number,
): SubmissionQueueItem[] {
  if (!tables.has('pi_submissions')) {
    return [];
  }
  const rows = db
    .prepare(
      'SELECT id, conversation_id, request_id, status, record FROM pi_submissions WHERE conversation_id = ? ORDER BY id DESC',
    )
    .all(conversationId) as unknown as RawSubmissionRow[];
  return rows.map(mapSubmissionRow);
}

function parseUsageDetail(rawUsage: unknown): EntryTokenUsageDetail | undefined {
  const usage = asRecord(rawUsage);
  if (!usage) {
    return undefined;
  }
  const uncachedInput = asNumber(usage.input) ?? 0;
  const cacheRead = asNumber(usage.cacheRead) ?? 0;
  const cacheWrite = asNumber(usage.cacheWrite) ?? 0;
  const totalInput = uncachedInput + cacheRead + cacheWrite;
  const output = asNumber(usage.output) ?? 0;
  const reasoningTokens = asNumber(usage.reasoning);
  const totalTokens = asNumber(usage.totalTokens) ?? totalInput + output;
  const costRec = asRecord(usage.cost);
  const costUsd = asNumber(costRec?.total) ?? 0;

  return {
    uncachedInput,
    cacheRead,
    cacheWrite,
    totalInput,
    output,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    totalTokens,
    costUsd,
  };
}

function parseConversationEntries(
  rows: readonly RawEntryRow[],
  submissions: readonly SubmissionQueueItem[],
): {
  readonly entries: readonly ConversationEntryDetail[];
  readonly enrichedSubmissions: readonly SubmissionQueueItem[];
} {
  const submissionByEntryId = new Map<number, SubmissionQueueItem>();
  for (const sub of submissions) {
    if (sub.entryId !== undefined) {
      submissionByEntryId.set(sub.entryId, sub);
    }
  }

  const toolResultByCallId = new Map<string, ParsedToolResult>();
  const entryTimestampById = new Map<number, number>();
  const parsedRecords = rows.map((row) => {
    const rec = asRecord(safeJsonParse(row.record)) ?? {};
    const kind = asString(rec.kind) ?? 'pi.system';
    const modelArr = Array.isArray(rec.model) ? rec.model : [];
    const model0 = asRecord(modelArr[0]);
    const timestamp = asNumber(model0?.timestamp) ?? asNumber(rec.timestamp) ?? asNumber(rec.at) ?? 0;
    entryTimestampById.set(row.id, timestamp);

    if ((kind === 'pi.tool-result' || kind === 'pi.tool_result') && model0) {
      const callId = asString(model0.toolCallId);
      if (callId) {
        const resultText = redactText(extractModelContentText(model0.content));
        toolResultByCallId.set(callId, {
          callId,
          toolName: asString(model0.toolName) ?? 'tool',
          resultText,
          isError: asBoolean(model0.isError) === true,
          durationMs: asNumber(model0.durationMs) ?? 0,
          timestamp,
        });
      }
    }
    return { row, rec, kind, model0, timestamp };
  });

  const matchedToolCallIds = new Set<string>();
  const preliminaryEntries: (ConversationEntryDetail | { readonly orphanToolRowIndex: number })[] = [];

  for (let i = 0; i < parsedRecords.length; i += 1) {
    const item = parsedRecords[i];
    const { row, rec, kind, model0, timestamp } = item;

    if (kind === 'pi.tool-result' || kind === 'pi.tool_result') {
      preliminaryEntries.push({ orphanToolRowIndex: i });
      continue;
    }

    const byTaskId = asNumber(rec.byTaskId);
    const submission = submissionByEntryId.get(row.id);

    if (kind === 'pi.assistant') {
      const contentItems = Array.isArray(model0?.content) ? model0.content : [];
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: ConversationToolCallDetail[] = [];
      let agyCounter = 0;

      for (const block of contentItems) {
        const blockRec = asRecord(block);
        if (!blockRec) {
          continue;
        }
        const blockType = asString(blockRec.type);
        if (blockType === 'text') {
          const text = asString(blockRec.text);
          if (text) {
            textParts.push(text);
          }
        } else if (blockType === 'toolCall') {
          const callId = asString(blockRec.id) ?? `pi-${row.id}-${toolCalls.length + 1}`;
          const toolName = asString(blockRec.name) ?? 'tool';
          const rawArgs = blockRec.arguments ?? {};
          const redactedArgs = redactSensitivePayload(rawArgs);
          const argsJson = JSON.stringify(redactedArgs, null, 2);
          const argsPreview = truncatePreview(JSON.stringify(redactedArgs), 160);
          const matchedResult = toolResultByCallId.get(callId);
          if (matchedResult) {
            matchedToolCallIds.add(callId);
          }
          const resultText = matchedResult ? matchedResult.resultText : '';
          const isError = matchedResult ? matchedResult.isError : false;
          const exitCode = extractExitCode(resultText);
          toolCalls.push({
            callId,
            toolName,
            source: 'pi-tool',
            argsJson,
            argsPreview,
            status: !matchedResult ? 'running' : isError ? 'failed' : 'completed',
            ...(exitCode !== undefined ? { exitCode } : {}),
            isError,
            durationMs: matchedResult?.durationMs ?? 0,
            resultText,
            resultPreview: truncatePreview(resultText, 200),
          });
        } else if (blockType === 'thinking') {
          const thinkingRaw = asString(blockRec.thinking);
          if (!thinkingRaw) {
            continue;
          }
          const agyCall = parseAgyThinkingBlock(thinkingRaw, `agy-${row.id}-${agyCounter + 1}`);
          if (agyCall) {
            agyCounter += 1;
            toolCalls.push(agyCall);
          } else {
            thinkingParts.push(thinkingRaw);
          }
        }
      }

      const fullText = redactText(textParts.join('\n').trim());
      const thinkingTextRaw = thinkingParts.join('\n\n').trim();
      const thinkingText = thinkingTextRaw.length > 0 ? redactText(thinkingTextRaw) : undefined;
      const thinkingSummary = thinkingText ? truncatePreview(thinkingText, 240) : undefined;
      const provider = asString(model0?.provider);
      const modelName = asString(model0?.model);
      const model = provider && modelName ? `${provider}/${modelName}` : modelName;
      const thinkingLevel = asString(model0?.thinkingLevel) ?? asString(model0?.providerThinkingLevel);
      const stopReason = asString(model0?.stopReason);
      const durationMs = asNumber(model0?.durationMs);
      const usage = parseUsageDetail(model0?.usage);
      const rawErrorText = asString(model0?.errorMessage) ?? asString(model0?.error);
      const errorText = rawErrorText ? redactText(rawErrorText) : undefined;
      const isError = stopReason === 'error' || Boolean(errorText);

      const summary =
        fullText.length > 0
          ? truncatePreview(fullText, 200)
          : toolCalls.length > 0
            ? `调用工具: ${toolCalls.map((call) => call.toolName).join(', ')}`
            : thinkingSummary ?? '(空助手响应)';

      const categories = buildFilterCategories({
        kind,
        thinkingText,
        toolCalls,
        isError,
        stopReason,
        submission,
      });

      preliminaryEntries.push({
        id: row.id,
        conversationId: row.conversation_id,
        commitSeq: row.commit_seq,
        kind,
        role: 'assistant',
        filterCategories: categories,
        timestamp,
        ...(row.head !== null ? { head: row.head } : {}),
        ...(byTaskId !== undefined ? { byTaskId } : {}),
        ...(submission ? { submission } : {}),
        ...(model ? { model } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(stopReason ? { stopReason } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        summary,
        fullText,
        ...(thinkingSummary ? { thinkingSummary } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        toolCalls,
        ...(usage ? { usage } : {}),
        isError,
        ...(errorText ? { errorText } : {}),
      });
      continue;
    }

    const fullText = redactText(extractModelContentText(model0?.content).trim());
    const dataRec = asRecord(rec.data);
    const wakeReason = asString(dataRec?.reason);
    const wakePlace = asString(dataRec?.place);
    const wakeMeta =
      kind === 'bot.wake' && wakeReason
        ? { reason: wakeReason, ...(wakePlace ? { place: wakePlace } : {}) }
        : undefined;

    const role: ConversationEntryDetail['role'] =
      kind === 'bot.wake' || kind === 'bot.brief' || kind === 'pi.user' ? 'user' : 'system';
    const isError = submission?.uiStatus === 'failed';
    const errorText = submission?.failureDetail ?? submission?.failureReason;
    const summary = fullText.length > 0 ? truncatePreview(fullText, 200) : kind;

    const categories = buildFilterCategories({
      kind,
      thinkingText: undefined,
      toolCalls: [],
      isError,
      stopReason: undefined,
      submission,
    });

    preliminaryEntries.push({
      id: row.id,
      conversationId: row.conversation_id,
      commitSeq: row.commit_seq,
      kind,
      role,
      filterCategories: categories,
      timestamp,
      ...(row.head !== null ? { head: row.head } : {}),
      ...(byTaskId !== undefined ? { byTaskId } : {}),
      ...(wakeMeta ? { wakeMeta } : {}),
      ...(submission ? { submission } : {}),
      summary,
      fullText,
      toolCalls: [],
      isError,
      ...(errorText ? { errorText } : {}),
    });
  }

  const finalEntries: ConversationEntryDetail[] = [];
  for (const item of preliminaryEntries) {
    if ('orphanToolRowIndex' in item) {
      const recordItem = parsedRecords[item.orphanToolRowIndex];
      const callId = asString(recordItem.model0?.toolCallId);
      if (callId && matchedToolCallIds.has(callId)) {
        continue;
      }
      const toolName = asString(recordItem.model0?.toolName) ?? 'tool';
      const resultText = redactText(extractModelContentText(recordItem.model0?.content).trim());
      const isError = asBoolean(recordItem.model0?.isError) === true;
      const durationMs = asNumber(recordItem.model0?.durationMs) ?? 0;
      const exitCode = extractExitCode(resultText);
      const orphanCall: ConversationToolCallDetail = {
        callId: callId ?? `orphan-${recordItem.row.id}`,
        toolName,
        source: 'pi-tool',
        argsJson: '{}',
        argsPreview: '{}',
        status: isError ? 'failed' : 'completed',
        ...(exitCode !== undefined ? { exitCode } : {}),
        isError,
        durationMs,
        resultText,
        resultPreview: truncatePreview(resultText, 200),
      };
      const categories: Exclude<ConversationEntryFilterKind, 'all'>[] = isError
        ? ['tool', 'error']
        : ['tool'];
      finalEntries.push({
        id: recordItem.row.id,
        conversationId: recordItem.row.conversation_id,
        commitSeq: recordItem.row.commit_seq,
        kind: recordItem.kind,
        role: 'toolResult',
        filterCategories: categories,
        timestamp: recordItem.timestamp,
        ...(recordItem.row.head !== null ? { head: recordItem.row.head } : {}),
        summary: `工具返回: ${toolName}`,
        fullText: resultText,
        toolCalls: [orphanCall],
        isError,
        ...(isError ? { errorText: truncatePreview(resultText, 240) } : {}),
      });
      continue;
    }
    finalEntries.push(item);
  }

  const enrichedSubmissions = submissions.map((sub) => {
    const ts = sub.entryId !== undefined ? entryTimestampById.get(sub.entryId) : undefined;
    return ts !== undefined ? { ...sub, timestamp: ts } : sub;
  });

  return { entries: finalEntries, enrichedSubmissions };
}

function buildFilterCategories(params: {
  readonly kind: string;
  readonly thinkingText?: string;
  readonly toolCalls: readonly ConversationToolCallDetail[];
  readonly isError: boolean;
  readonly stopReason?: string;
  readonly submission?: SubmissionQueueItem;
}): readonly Exclude<ConversationEntryFilterKind, 'all'>[] {
  const set = new Set<Exclude<ConversationEntryFilterKind, 'all'>>();
  if (params.kind === 'bot.wake' || params.kind === 'bot.brief' || params.kind === 'pi.user') {
    set.add('user');
  }
  if (params.thinkingText && params.thinkingText.trim().length > 0) {
    set.add('thinking');
  }
  if (
    params.toolCalls.length > 0 ||
    params.kind === 'pi.tool-result' ||
    params.kind === 'pi.tool_result'
  ) {
    set.add('tool');
  }
  if (
    params.kind === 'pi.system' ||
    params.kind === 'pi.reset' ||
    params.kind === 'pi.compaction' ||
    params.kind === 'bot.model-back' ||
    params.kind === 'bot.wake'
  ) {
    set.add('system');
  }
  if (
    params.isError ||
    params.stopReason === 'error' ||
    params.submission?.uiStatus === 'failed' ||
    params.toolCalls.some((call) => call.isError)
  ) {
    set.add('error');
  }
  return [...set];
}

function buildConversationPages(
  entries: readonly ConversationEntryDetail[],
  currentNotesMd: string,
): BuiltConversationPage[] {
  if (entries.length === 0) {
    const emptyMeta: ConversationPageMeta = {
      pageIndex: 1,
      startEntryId: 0,
      startedAt: 0,
      isCurrent: true,
      notesChars: currentNotesMd.length,
      entryCount: 0,
      toolCallCount: 0,
      totalInputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    };
    return [{ meta: emptyMeta, entries: [] }];
  }

  const buckets: {
    pageIndex: number;
    entries: ConversationEntryDetail[];
    handoffNote?: string;
    handoffNotesMd?: string;
  }[] = [{ pageIndex: 1, entries: [] }];

  for (const entry of entries) {
    const currentBucket = buckets[buckets.length - 1];
    const isPageTurn =
      entry.kind === 'pi.reset' ||
      (entry.head !== undefined && entry.head === entry.id && currentBucket.entries.length > 0);
    if (isPageTurn && currentBucket.entries.length > 0) {
      const parsedHandoff = parseHandoffMarkdown(entry.fullText);
      buckets.push({
        pageIndex: buckets.length + 1,
        entries: [entry],
        handoffNote: parsedHandoff.handoffNote,
        handoffNotesMd: parsedHandoff.handoffNotesMd,
      });
    } else {
      if (isPageTurn && currentBucket.entries.length === 0) {
        const parsedHandoff = parseHandoffMarkdown(entry.fullText);
        currentBucket.handoffNote = parsedHandoff.handoffNote;
        currentBucket.handoffNotesMd = parsedHandoff.handoffNotesMd;
      }
      currentBucket.entries.push(entry);
    }
  }

  const built = buckets.map((bucket, idx) => {
    const isCurrent = idx === buckets.length - 1;
    const first = bucket.entries[0];
    const last = bucket.entries[bucket.entries.length - 1];
    const nextBucket = buckets[idx + 1];
    let toolCallCount = 0;
    let totalInputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let totalCostUsd = 0;

    for (const entry of bucket.entries) {
      toolCallCount += entry.toolCalls.length;
      if (entry.usage) {
        totalInputTokens += entry.usage.totalInput;
        cacheReadTokens += entry.usage.cacheRead;
        outputTokens += entry.usage.output;
        totalCostUsd += entry.usage.costUsd;
      }
    }

    const notesChars =
      bucket.handoffNotesMd !== undefined
        ? bucket.handoffNotesMd.length
        : isCurrent
          ? currentNotesMd.length
          : 0;

    const meta: ConversationPageMeta = {
      pageIndex: bucket.pageIndex,
      startEntryId: first?.id ?? 0,
      ...(!isCurrent && last ? { endEntryId: last.id } : {}),
      startedAt: first?.timestamp ?? 0,
      ...(!isCurrent && nextBucket?.entries[0]
        ? { endedAt: nextBucket.entries[0].timestamp }
        : !isCurrent && last
          ? { endedAt: last.timestamp }
          : {}),
      isCurrent,
      ...(bucket.handoffNote ? { handoffNote: bucket.handoffNote } : {}),
      ...(bucket.handoffNotesMd ? { handoffNotesMd: bucket.handoffNotesMd } : {}),
      notesChars,
      entryCount: bucket.entries.length,
      toolCallCount,
      totalInputTokens,
      cacheReadTokens,
      outputTokens,
      totalCostUsd,
    };

    return { meta, entries: bucket.entries };
  });

  return built.reverse();
}

function toLegacyEntryKind(
  kind: ConversationEntryDetail['kind'],
  role: ConversationEntryDetail['role'],
): ConversationEntryItem['kind'] {
  switch (kind) {
    case 'bot.wake':
      return 'bot.wake';
    case 'pi.assistant':
      return 'pi.assistant';
    case 'pi.tool_result':
      return 'pi.tool_result';
    case 'pi.tool-result':
      return 'pi.tool-result';
    case 'pi.system':
      return 'pi.system';
    case 'pi.reset':
      return 'pi.reset';
    case 'pi.compaction':
      return 'pi.compaction';
    default:
      return role === 'user' ? 'bot.wake' : 'pi.system';
  }
}

function toLegacyEntryItem(detail: ConversationEntryDetail): ConversationEntryItem {
  const legacyKind = toLegacyEntryKind(detail.kind, detail.role);

  return {
    id: detail.id,
    kind: legacyKind,
    timestamp: detail.timestamp,
    ...(detail.submission ? { submissionId: detail.submission.id, submissionStatus: detail.submission.rawStatus } : {}),
    summary: detail.summary,
    ...(detail.thinkingSummary ? { thinkingSummary: detail.thinkingSummary } : {}),
    ...(detail.toolCalls.length > 0
      ? {
          toolCalls: detail.toolCalls.map((call) => ({
            callId: call.callId,
            toolName: call.toolName,
            argsPreview: call.argsPreview,
            resultPreview: call.resultPreview,
            durationMs: call.durationMs,
            ...(call.isError ? { isError: true } : {}),
          })),
        }
      : {}),
    ...(detail.usage
      ? {
          usage: {
            uncachedInput: detail.usage.uncachedInput,
            cacheRead: detail.usage.cacheRead,
            cacheWrite: detail.usage.cacheWrite,
            output: detail.usage.output,
            costUsd: detail.usage.costUsd,
          },
        }
      : {}),
  };
}

function classifySpanCategory(name: string): SpanNode['category'] {
  if (name === 'wake' || name === 'wake.deliver') return 'gateway-wake';
  if (name === 'wake.judge') return 'gateway-judge';
  if (name === 'pi.durable.submit') return 'agent-submit';
  if (name === 'pi.durable.phase') return 'agent-phase';
  if (name === 'pi.ai.request') return 'ai-request';
  if (name === 'task' || name.startsWith('child.') || name.startsWith('bot.child')) return 'child-run';
  if (name.startsWith('channel.')) return 'channel-send';
  return 'tool-exec';
}

function parseSpanAttributes(raw: string | null): Readonly<Record<string, string | number | boolean>> {
  const parsed = asRecord(safeJsonParse(raw));
  if (!parsed) {
    return {};
  }
  const redacted = redactSensitivePayload(parsed);
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(redacted)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = value;
    } else if (value !== null && value !== undefined) {
      result[key] = truncatePreview(JSON.stringify(value), 300);
    }
  }
  return result;
}

function parseSpanLinkedTraceIds(rawLinks: string | null): string[] {
  const parsed = safeJsonParse(rawLinks);
  if (!Array.isArray(parsed)) {
    return [];
  }
  const ids = new Set<string>();
  for (const item of parsed) {
    const rec = asRecord(item);
    const traceId = asString(rec?.trace_id) ?? asString(rec?.traceId);
    if (traceId) {
      ids.add(traceId);
    }
  }
  return [...ids];
}

function buildSpanTracesFromRows(
  botId: string,
  rows: readonly RawSpanRow[],
  limit: number,
): SpanTrace[] {
  const grouped = new Map<string, RawSpanRow[]>();
  for (const row of rows) {
    const existing = grouped.get(row.trace_id);
    if (existing) {
      existing.push(row);
    } else {
      grouped.set(row.trace_id, [row]);
    }
  }

  const traces: SpanTrace[] = [];
  for (const [traceId, spanRows] of grouped.entries()) {
    const sorted = [...spanRows].sort((a, b) => a.start_at - b.start_at);
    let startAt = Number.POSITIVE_INFINITY;
    let endAt = 0;
    let totalTokens = 0;
    let totalInputForCache = 0;
    let cacheReadTotal = 0;
    let totalCostUsd = 0;
    let hasError = false;
    let wakeReason = 'agent';
    let place: string | undefined;

    const spans: SpanNode[] = sorted.map((row) => {
      if (row.start_at < startAt) startAt = row.start_at;
      if (row.end_at > endAt) endAt = row.end_at;
      const attributes = parseSpanAttributes(row.attributes);
      const linkedTraceIds = parseSpanLinkedTraceIds(row.links);
      const status: SpanNode['status'] =
        row.status === 'error' ? 'error' : row.status === 'interrupted' ? 'interrupted' : 'ok';
      if (status === 'error') {
        hasError = true;
      }

      if (row.name === 'wake') {
        const reason = asString(attributes.reason);
        if (reason) wakeReason = reason;
        const wakePlace = asString(attributes.place);
        if (wakePlace) place = wakePlace;
      } else if (row.name === 'pi.durable.submit' && wakeReason === 'agent') {
        const subType = asString(attributes['submission.type']);
        if (subType) wakeReason = `submit:${subType}`;
      } else if (row.name === 'pi.ai.request') {
        const input = asNumber(attributes['usage.input']) ?? 0;
        const output = asNumber(attributes['usage.output']) ?? 0;
        const cacheRead = asNumber(attributes['usage.cache_read']) ?? 0;
        const cacheWrite = asNumber(attributes['usage.cache_write']) ?? 0;
        const cost = asNumber(attributes['cost.total']) ?? 0;
        totalInputForCache += input + cacheRead + cacheWrite;
        cacheReadTotal += cacheRead;
        totalTokens += input + cacheRead + cacheWrite + output;
        totalCostUsd += cost;
      }

      return {
        spanId: row.span_id,
        traceId: row.trace_id,
        parentId: row.parent_id,
        name: row.name,
        category: classifySpanCategory(row.name),
        startAt: row.start_at,
        endAt: Math.max(row.end_at, row.start_at),
        status,
        ...(row.error ? { error: redactText(row.error) } : {}),
        attributes,
        ...(linkedTraceIds.length > 0 ? { linkedTraceIds } : {}),
      };
    });

    const cacheHitRatio =
      totalInputForCache > 0 ? Number((cacheReadTotal / totalInputForCache).toFixed(4)) : 0;

    traces.push({
      traceId,
      botId,
      wakeReason,
      ...(place ? { place } : {}),
      startAt: Number.isFinite(startAt) ? startAt : 0,
      endAt,
      totalTokens,
      cacheHitRatio,
      totalCostUsd,
      hasError,
      spans,
    });
  }

  traces.sort((a, b) => b.startAt - a.startAt);
  return traces.slice(0, limit);
}

function readRecentSpanTraces(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  botId: string,
  limit: number,
): SpanTrace[] {
  if (!tables.has('gw_spans')) {
    return [];
  }
  const traceRows = db
    .prepare(
      'SELECT trace_id, MAX(start_at) AS latest_at FROM gw_spans GROUP BY trace_id ORDER BY latest_at DESC LIMIT ?',
    )
    .all(limit) as { readonly trace_id: string }[];
  if (traceRows.length === 0) {
    return [];
  }
  const placeholders = traceRows.map(() => '?').join(', ');
  const spanRows = db
    .prepare(
      `SELECT span_id, trace_id, parent_id, name, start_at, end_at, status, error, attributes, links FROM gw_spans WHERE trace_id IN (${placeholders}) ORDER BY start_at ASC`,
    )
    .all(...traceRows.map((row) => row.trace_id)) as unknown as RawSpanRow[];
  return buildSpanTracesFromRows(botId, spanRows, limit);
}

function findConversationLinkedTraceIds(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  conversationId: number,
): string[] {
  if (!tables.has('gw_spans')) {
    return [];
  }
  const directRows = db
    .prepare(
      `SELECT trace_id, links FROM gw_spans
       WHERE name = 'pi.durable.submit'
         AND CAST(COALESCE(json_extract(attributes, '$."conversation.id"'), json_extract(attributes, '$.conversation.id')) AS INTEGER) = ?`,
    )
    .all(conversationId) as { readonly trace_id: string; readonly links: string | null }[];

  const traceIds = new Set<string>();
  for (const row of directRows) {
    traceIds.add(row.trace_id);
    for (const linked of parseSpanLinkedTraceIds(row.links)) {
      traceIds.add(linked);
    }
  }

  if (traceIds.size > 0) {
    // 反向查找 links 指向上述 trace 的父级 span（如 wake -> run 关联）
    const linkRows = db
      .prepare("SELECT trace_id, links FROM gw_spans WHERE links IS NOT NULL AND links != '[]'")
      .all() as { readonly trace_id: string; readonly links: string }[];
    for (const row of linkRows) {
      const linked = parseSpanLinkedTraceIds(row.links);
      if (linked.some((id) => traceIds.has(id))) {
        traceIds.add(row.trace_id);
      }
    }
  }
  return [...traceIds];
}

function inferBillingKind(model: string): ModelTokenDistribution['billingKind'] {
  const provider = model.split('/')[0]?.toLowerCase() ?? '';
  if (provider === 'agy' || provider === 'claude-code' || provider === 'codex') {
    return 'subscription';
  }
  if (provider === 'ollama' || provider === 'lmstudio' || provider === 'local' || provider === 'vllm') {
    return 'local';
  }
  return 'api-key';
}

function formatHourBucketLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  return `${hh}:00`;
}

function formatDayBucketLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

interface AssistantUsageSample {
  readonly timestamp: number;
  readonly model: string;
  readonly usage: EntryTokenUsageDetail;
}

function collectAssistantUsageSamples(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  sinceTimestamp: number,
): AssistantUsageSample[] {
  if (!tables.has('pi_entries')) {
    return [];
  }
  const rows = db
    .prepare("SELECT record FROM pi_entries WHERE json_extract(record, '$.kind') = 'pi.assistant'")
    .all() as { readonly record: string }[];

  const samples: AssistantUsageSample[] = [];
  for (const row of rows) {
    const rec = asRecord(safeJsonParse(row.record));
    const modelArr = Array.isArray(rec?.model) ? rec.model : [];
    const model0 = asRecord(modelArr[0]);
    if (!model0) {
      continue;
    }
    const timestamp = asNumber(model0.timestamp) ?? 0;
    if (timestamp > 0 && timestamp < sinceTimestamp) {
      continue;
    }
    const usage = parseUsageDetail(model0.usage);
    if (!usage) {
      continue;
    }
    const provider = asString(model0.provider);
    const modelId = asString(model0.model);
    const model = provider && modelId ? `${provider}/${modelId}` : (modelId ?? 'unknown');
    samples.push({ timestamp, model, usage });
  }
  return samples;
}

function aggregateSamplesIntoBuckets(
  samples: readonly AssistantUsageSample[],
  botId: string | undefined,
  bucketMs: number,
  sinceTimestamp: number,
  labelFormatter: (timestamp: number) => string,
): TokenUsageBucket[] {
  const map = new Map<
    string,
    {
      bucketLabel: string;
      timestamp: number;
      model: string;
      requests: number;
      uncachedInputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      costUsd: number;
      lowCacheRequests: number;
      lowCacheCostUsd: number;
    }
  >();

  for (const sample of samples) {
    if (sample.timestamp < sinceTimestamp) {
      continue;
    }
    const bucketTs = Math.floor(sample.timestamp / bucketMs) * bucketMs;
    const key = `${bucketTs}|${sample.model}`;
    const isLowCache =
      sample.usage.totalInput >= 4000 &&
      sample.usage.cacheRead / sample.usage.totalInput < 0.5;
    const existing = map.get(key);
    if (existing) {
      existing.requests += 1;
      existing.uncachedInputTokens += sample.usage.uncachedInput;
      existing.cacheReadTokens += sample.usage.cacheRead;
      existing.cacheWriteTokens += sample.usage.cacheWrite;
      existing.outputTokens += sample.usage.output;
      existing.costUsd += sample.usage.costUsd;
      if (isLowCache) {
        existing.lowCacheRequests += 1;
        existing.lowCacheCostUsd += sample.usage.costUsd;
      }
    } else {
      map.set(key, {
        bucketLabel: labelFormatter(bucketTs),
        timestamp: bucketTs,
        model: sample.model,
        requests: 1,
        uncachedInputTokens: sample.usage.uncachedInput,
        cacheReadTokens: sample.usage.cacheRead,
        cacheWriteTokens: sample.usage.cacheWrite,
        outputTokens: sample.usage.output,
        costUsd: sample.usage.costUsd,
        lowCacheRequests: isLowCache ? 1 : 0,
        lowCacheCostUsd: isLowCache ? sample.usage.costUsd : 0,
      });
    }
  }

  return [...map.values()]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((bucket) => ({
      ...bucket,
      ...(botId ? { botId } : {}),
    }));
}

function buildTokenUsageMetricFromSamples(
  samples: readonly AssistantUsageSample[],
  botId: string | undefined,
  now: number,
): TokenUsageMetric {
  const hourly24h = aggregateSamplesIntoBuckets(
    samples,
    botId,
    MS_PER_HOUR,
    now - 24 * MS_PER_HOUR,
    formatHourBucketLabel,
  );
  const daily7d = aggregateSamplesIntoBuckets(
    samples,
    botId,
    MS_PER_DAY,
    now - 7 * MS_PER_DAY,
    formatDayBucketLabel,
  );
  const daily30d = aggregateSamplesIntoBuckets(
    samples,
    botId,
    MS_PER_DAY,
    now - 30 * MS_PER_DAY,
    formatDayBucketLabel,
  );

  const byModelMap = new Map<
    string,
    {
      model: string;
      billingKind: ModelTokenDistribution['billingKind'];
      requests: number;
      uncachedInputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      outputTokens: number;
      equivalentCostUsd: number;
    }
  >();

  for (const sample of samples) {
    const existing = byModelMap.get(sample.model);
    if (existing) {
      existing.requests += 1;
      existing.uncachedInputTokens += sample.usage.uncachedInput;
      existing.cacheReadTokens += sample.usage.cacheRead;
      existing.cacheWriteTokens += sample.usage.cacheWrite;
      existing.outputTokens += sample.usage.output;
      existing.equivalentCostUsd += sample.usage.costUsd;
    } else {
      byModelMap.set(sample.model, {
        model: sample.model,
        billingKind: inferBillingKind(sample.model),
        requests: 1,
        uncachedInputTokens: sample.usage.uncachedInput,
        cacheReadTokens: sample.usage.cacheRead,
        cacheWriteTokens: sample.usage.cacheWrite,
        outputTokens: sample.usage.output,
        equivalentCostUsd: sample.usage.costUsd,
      });
    }
  }

  return {
    hourly24h,
    daily7d,
    daily30d,
    byModel: [...byModelMap.values()].sort((a, b) => b.requests - a.requests),
  };
}

export function mergeTokenUsageMetrics(metrics: readonly TokenUsageMetric[]): TokenUsageMetric {
  const mergeBuckets = (lists: readonly (readonly TokenUsageBucket[])[]): TokenUsageBucket[] => {
    const map = new Map<string, TokenUsageBucket>();
    for (const list of lists) {
      for (const item of list) {
        const key = `${item.timestamp}|${item.model}`;
        const prev = map.get(key);
        if (prev) {
          map.set(key, {
            bucketLabel: prev.bucketLabel,
            timestamp: prev.timestamp,
            model: prev.model,
            requests: prev.requests + item.requests,
            uncachedInputTokens: prev.uncachedInputTokens + item.uncachedInputTokens,
            cacheReadTokens: prev.cacheReadTokens + item.cacheReadTokens,
            cacheWriteTokens: prev.cacheWriteTokens + item.cacheWriteTokens,
            outputTokens: prev.outputTokens + item.outputTokens,
            costUsd: prev.costUsd + item.costUsd,
            lowCacheRequests: prev.lowCacheRequests + item.lowCacheRequests,
            lowCacheCostUsd: prev.lowCacheCostUsd + item.lowCacheCostUsd,
          });
        } else {
          map.set(key, { ...item, botId: undefined });
        }
      }
    }
    return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
  };

  const modelMap = new Map<string, ModelTokenDistribution>();
  for (const metric of metrics) {
    for (const entry of metric.byModel) {
      const prev = modelMap.get(entry.model);
      if (prev) {
        modelMap.set(entry.model, {
          model: prev.model,
          billingKind: prev.billingKind,
          requests: prev.requests + entry.requests,
          uncachedInputTokens: prev.uncachedInputTokens + entry.uncachedInputTokens,
          cacheReadTokens: prev.cacheReadTokens + entry.cacheReadTokens,
          cacheWriteTokens: prev.cacheWriteTokens + entry.cacheWriteTokens,
          outputTokens: prev.outputTokens + entry.outputTokens,
          equivalentCostUsd: prev.equivalentCostUsd + entry.equivalentCostUsd,
        });
      } else {
        modelMap.set(entry.model, { ...entry });
      }
    }
  }

  return {
    hourly24h: mergeBuckets(metrics.map((m) => m.hourly24h)),
    daily7d: mergeBuckets(metrics.map((m) => m.daily7d)),
    daily30d: mergeBuckets(metrics.map((m) => m.daily30d)),
    byModel: [...modelMap.values()].sort((a, b) => b.requests - a.requests),
  };
}

function summarizeConversationTokenUsage(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  conversationId: number,
): SubagentTokenUsageSummary {
  let totalInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let requestsCount = 0;
  let toolCallsCount = 0;

  if (tables.has('pi_entries')) {
    const rows = db
      .prepare(
        "SELECT id, conversation_id, head, commit_seq, record FROM pi_entries WHERE conversation_id = ? AND json_extract(record, '$.kind') = 'pi.assistant'",
      )
      .all(conversationId) as unknown as RawEntryRow[];

    for (const row of rows) {
      const rec = asRecord(safeJsonParse(row.record));
      const modelArr = Array.isArray(rec?.model) ? rec.model : [];
      const model0 = asRecord(modelArr[0]);
      if (!model0) {
        continue;
      }
      requestsCount += 1;
      const usage = parseUsageDetail(model0.usage);
      if (usage) {
        totalInputTokens += usage.totalInput;
        cacheReadTokens += usage.cacheRead;
        cacheWriteTokens += usage.cacheWrite;
        outputTokens += usage.output;
        totalTokens += usage.totalTokens;
        costUsd += usage.costUsd;
      }
      const content = Array.isArray(model0.content) ? model0.content : [];
      for (const block of content) {
        const blockRec = asRecord(block);
        if (!blockRec) continue;
        if (blockRec.type === 'toolCall') {
          toolCallsCount += 1;
        } else if (
          blockRec.type === 'thinking' &&
          typeof blockRec.thinking === 'string' &&
          blockRec.thinking.startsWith('[agy] ')
        ) {
          toolCallsCount += 1;
        }
      }
    }
  }

  if (requestsCount === 0) {
    const usageDoc = asRecord(readActiveDocument(db, tables, 'conversation', conversationId, 'pi.usage'));
    const modelsRec = asRecord(usageDoc?.models);
    if (modelsRec) {
      for (const entry of Object.values(modelsRec)) {
        const parsed = parseUsageDetail(entry);
        if (!parsed) continue;
        totalInputTokens += parsed.totalInput;
        cacheReadTokens += parsed.cacheRead;
        cacheWriteTokens += parsed.cacheWrite;
        outputTokens += parsed.output;
        totalTokens += parsed.totalTokens;
        costUsd += parsed.costUsd;
      }
    }
  }

  return {
    totalInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    costUsd,
    requestsCount,
    toolCallsCount,
  };
}

function extractBriefText(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  conversationId: number,
  reporterTaskIds: readonly number[],
  tasksById: ReadonlyMap<number, RawTaskRow>,
): string {
  if (reporterTaskIds.length > 0) {
    const firstReporter = tasksById.get(reporterTaskIds[0]);
    if (firstReporter) {
      const rec = asRecord(safeJsonParse(firstReporter.record));
      const inputRec = asRecord(rec?.input);
      const message = asString(inputRec?.message);
      if (message && message.trim().length > 0) {
        return redactText(message.replace(BRIEF_ENVELOPE_PATTERN, '').trim());
      }
    }
  }

  if (tables.has('pi_entries')) {
    const briefRow = db
      .prepare(
        "SELECT record FROM pi_entries WHERE conversation_id = ? AND json_extract(record, '$.kind') = 'bot.brief' ORDER BY id ASC LIMIT 1",
      )
      .get(conversationId) as { readonly record: string } | undefined;
    if (briefRow) {
      const rec = asRecord(safeJsonParse(briefRow.record));
      const modelArr = Array.isArray(rec?.model) ? rec.model : [];
      const model0 = asRecord(modelArr[0]);
      const text = extractModelContentText(model0?.content);
      if (text.trim().length > 0) {
        return redactText(text.replace(BRIEF_ENVELOPE_PATTERN, '').trim());
      }
    }
  }
  return '';
}

function extractChildResultText(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  conversationId: number,
  reportedEntryIds: readonly number[],
): string | undefined {
  if (!tables.has('pi_entries')) {
    return undefined;
  }
  if (reportedEntryIds.length > 0) {
    const entryId = reportedEntryIds[reportedEntryIds.length - 1];
    const row = db
      .prepare('SELECT record FROM pi_entries WHERE id = ? LIMIT 1')
      .get(entryId) as { readonly record: string } | undefined;
    if (row) {
      const rec = asRecord(safeJsonParse(row.record));
      const modelArr = Array.isArray(rec?.model) ? rec.model : [];
      const model0 = asRecord(modelArr[0]);
      const text = extractModelContentText(model0?.content).trim();
      if (text.length > 0) {
        return redactText(text);
      }
    }
  }
  const latestRows = db
    .prepare(
      "SELECT record FROM pi_entries WHERE conversation_id = ? AND json_extract(record, '$.kind') = 'pi.assistant' ORDER BY id DESC LIMIT 5",
    )
    .all(conversationId) as { readonly record: string }[];
  for (const row of latestRows) {
    const rec = asRecord(safeJsonParse(row.record));
    const modelArr = Array.isArray(rec?.model) ? rec.model : [];
    const model0 = asRecord(modelArr[0]);
    const text = extractModelContentText(model0?.content).trim();
    if (text.length > 0) {
      return redactText(text);
    }
  }
  return undefined;
}

function buildLiveChildCurrentTool(
  liveChild: LiveControlChild | undefined,
): ActiveChildTask['currentTool'] | undefined {
  const firstCall = liveChild?.activity?.calls?.[0];
  if (!firstCall) {
    return undefined;
  }
  const toolName = firstCall.tool ?? firstCall.name ?? 'tool';
  const commandPreview = redactText(firstCall.command ?? firstCall.summary ?? toolName);
  const lastOutputLine = firstCall.lastOutput ?? firstCall.output;
  return {
    toolName,
    commandPreview: truncatePreview(commandPreview, 160),
    runningSince: firstCall.since ?? liveChild?.since ?? Date.now(),
    ...(lastOutputLine ? { lastOutputLine: truncatePreview(redactText(lastOutputLine), 200) } : {}),
    ...(firstCall.lastOutputAt ? { lastOutputAt: firstCall.lastOutputAt } : {}),
  };
}

function buildSubagentTreeInternal(params: {
  readonly db: DatabaseSync;
  readonly tables: ReadonlySet<string>;
  readonly botModel: string;
  readonly botThinking: ThinkingLevel;
  readonly liveChildren?: readonly LiveControlChild[];
  readonly now: number;
}): {
  readonly roots: readonly SubagentTaskNode[];
  readonly flatById: ReadonlyMap<string, SubagentFlatEntry>;
} {
  const liveById = new Map<string, LiveControlChild>();
  for (const child of params.liveChildren ?? []) {
    liveById.set(child.id, child);
  }

  const conversationsById = new Map<number, RawConversationRow>();
  if (params.tables.has('pi_conversations')) {
    const convRows = params.db
      .prepare('SELECT id, owner_conversation_id, owner_task_id, record FROM pi_conversations')
      .all() as unknown as RawConversationRow[];
    for (const row of convRows) {
      conversationsById.set(row.id, row);
    }
  }

  const tasksById = new Map<number, RawTaskRow>();
  const tasksByConvId = new Map<number, RawTaskRow[]>();
  if (params.tables.has('pi_tasks')) {
    const taskRows = params.db
      .prepare(
        'SELECT id, conversation_id, kind, status, abort_requested, background, record FROM pi_tasks ORDER BY id ASC',
      )
      .all() as unknown as RawTaskRow[];
    for (const row of taskRows) {
      tasksById.set(row.id, row);
      const list = tasksByConvId.get(row.conversation_id);
      if (list) {
        list.push(row);
      } else {
        tasksByConvId.set(row.conversation_id, [row]);
      }
    }
  }

  const childrenDoc = asRecord(
    readActiveDocument(params.db, params.tables, 'conversation', ROOT_CONVERSATION_ID, 'bot.children'),
  );
  const childrenDict = asRecord(childrenDoc?.children) ?? {};

  const rawChildrenEntries: { readonly childId: string; readonly raw: Record<string, unknown> }[] = [];
  const coveredConvIds = new Set<number>();

  for (const [childId, value] of Object.entries(childrenDict)) {
    const raw = asRecord(value);
    if (!raw) {
      continue;
    }
    const convId = Number(raw.conversationId);
    if (Number.isInteger(convId) && convId > 0) {
      coveredConvIds.add(convId);
    }
    rawChildrenEntries.push({ childId, raw });
  }

  for (const conv of conversationsById.values()) {
    if (conv.id === ROOT_CONVERSATION_ID || coveredConvIds.has(conv.id)) {
      continue;
    }
    if (conv.owner_task_id === null) {
      continue;
    }
    const ownerTask = tasksById.get(conv.owner_task_id);
    if (!ownerTask || ownerTask.kind !== 'bot.child-anchor') {
      continue;
    }
    const convRec = asRecord(safeJsonParse(conv.record));
    if (convRec?.parent !== undefined) {
      continue;
    }
    rawChildrenEntries.push({
      childId: `conv-${conv.id}`,
      raw: {
        id: `conv-${conv.id}`,
        title: `子会话 #${conv.id}`,
        conversationId: conv.id,
      },
    });
  }

  const preliminaryById = new Map<
    string,
    { readonly node: Omit<SubagentTaskNode, 'depth' | 'children'>; readonly parentChildId?: string }
  >();

  for (const { childId, raw } of rawChildrenEntries) {
    const conversationId = Number(raw.conversationId) || 0;
    const convRow = conversationsById.get(conversationId);
    const ownerConversationId = convRow?.owner_conversation_id ?? ROOT_CONVERSATION_ID;
    const ownerTaskId = convRow?.owner_task_id ?? undefined;
    const parentChildId = asString(raw.parent);
    const liveChild = liveById.get(childId);

    const reporterTaskIds = Array.isArray(raw.reporters)
      ? raw.reporters.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
      : [];
    const reportedEntryIds = Array.isArray(raw.reported)
      ? raw.reported.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
      : [];

    const relatedTasks: RawTaskRow[] = [];
    if (ownerTaskId !== undefined) {
      const anchor = tasksById.get(ownerTaskId);
      if (anchor) relatedTasks.push(anchor);
    }
    for (const repId of reporterTaskIds) {
      const rep = tasksById.get(repId);
      if (rep) relatedTasks.push(rep);
    }
    for (const childTask of tasksByConvId.get(conversationId) ?? []) {
      relatedTasks.push(childTask);
    }

    const latestReporterTask =
      reporterTaskIds.length > 0 ? tasksById.get(reporterTaskIds[reporterTaskIds.length - 1]) : undefined;
    const activeConvTask = (tasksByConvId.get(conversationId) ?? []).find(
      (task) => task.status !== 'terminal',
    );
    const primaryTask = activeConvTask ?? latestReporterTask ?? (ownerTaskId !== undefined ? tasksById.get(ownerTaskId) : undefined);

    const abortRequested = relatedTasks.some((task) => task.abort_requested === 1);
    const background = relatedTasks.some((task) => task.background === 1);
    const rawTaskStatus = normalizeDurableTaskStatus(primaryTask?.status ?? 'terminal');

    const stoppedAt = asNumber(raw.stoppedAt) ?? liveChild?.stoppedAt;
    const endedAt = asNumber(raw.endedAt) ?? liveChild?.endedAt;
    const since = asNumber(raw.since) ?? liveChild?.since;
    const startedAt =
      asNumber(raw.startedAt) ??
      liveChild?.startedAt ??
      asNumber(asRecord(safeJsonParse(primaryTask?.record))?.startedAt) ??
      params.now;
    const resultRec = asRecord(raw.result);
    const failedRaw = asString(resultRec?.failed);

    let status: SubagentStatus;
    let errorText: string | undefined;
    if (stoppedAt !== undefined) {
      status = 'stopped';
    } else if (endedAt === undefined && since !== undefined) {
      if (activeConvTask?.status === 'sleeping') {
        status = 'sleeping';
      } else if (
        activeConvTask?.status === 'waiting' ||
        ((liveChild?.activity?.waiting ?? 0) > 0 &&
          (liveChild?.activity?.calls?.length ?? 0) === 0 &&
          !liveChild?.activity?.model)
      ) {
        status = 'waiting';
      } else {
        status = 'running';
      }
    } else if (failedRaw !== undefined) {
      status = failedRaw.toLowerCase().startsWith('aborted') ? 'aborted' : 'failed';
      errorText = redactText(failedRaw);
    } else {
      status = 'completed';
    }

    const isActive = status === 'running' || status === 'waiting' || status === 'sleeping';
    const brief = extractBriefText(params.db, params.tables, conversationId, reporterTaskIds, tasksById);
    const resultText =
      !isActive && status !== 'failed' && status !== 'aborted'
        ? extractChildResultText(params.db, params.tables, conversationId, reportedEntryIds)
        : undefined;
    const resultPreview = resultText ? truncatePreview(resultText, 200) : undefined;
    const tokenUsage = summarizeConversationTokenUsage(params.db, params.tables, conversationId);
    const linkedTraceIds = findConversationLinkedTraceIds(params.db, params.tables, conversationId);
    const currentTool = isActive ? buildLiveChildCurrentTool(liveChild) : undefined;
    const waitingMessagesCount = isActive ? (liveChild?.activity?.waiting ?? 0) : 0;

    const latestProgressSummary = isActive
      ? currentTool
        ? `执行 ${currentTool.toolName}: ${currentTool.commandPreview}`
        : waitingMessagesCount > 0
          ? `等待 ${waitingMessagesCount} 条后续消息`
          : '模型推理中'
      : errorText
        ? truncatePreview(errorText, 160)
        : resultPreview;

    const endReference = stoppedAt ?? endedAt ?? params.now;
    const durationMs = Math.max(0, endReference - startedAt);
    const title = redactText(asString(raw.title) ?? liveChild?.title ?? childId);
    const model = asString(raw.model) ?? liveChild?.model ?? params.botModel;
    const thinking = normalizeThinkingLevel(raw.thinking ?? liveChild?.thinking, params.botThinking);
    const place = asString(raw.place) ?? liveChild?.place;
    const routine = asString(raw.routine) ?? liveChild?.routine;
    const taskId = latestReporterTask?.id ?? ownerTaskId;
    const kind = primaryTask?.kind ?? 'bot.child-reporter';

    preliminaryById.set(childId, {
      parentChildId,
      node: {
        childId,
        ...(taskId !== undefined ? { taskId } : {}),
        reporterTaskIds,
        conversationId,
        ownerConversationId,
        ...(ownerTaskId !== undefined ? { ownerTaskId } : {}),
        ...(parentChildId ? { parentChildId } : {}),
        title,
        kind,
        status,
        rawTaskStatus,
        isActive,
        abortRequested,
        background,
        model,
        thinking,
        ...(place ? { place } : {}),
        ...(routine ? { routine } : {}),
        startedAt,
        ...(endedAt !== undefined ? { endedAt } : {}),
        ...(stoppedAt !== undefined ? { stoppedAt } : {}),
        durationMs,
        brief,
        followUpMessagesCount: Math.max(0, reporterTaskIds.length - 1),
        waitingMessagesCount,
        ...(currentTool ? { currentTool } : {}),
        ...(latestProgressSummary ? { latestProgressSummary } : {}),
        ...(resultText ? { resultText } : {}),
        ...(resultPreview ? { resultPreview } : {}),
        ...(errorText ? { errorText } : {}),
        tokenUsage,
        linkedTraceIds,
      },
    });
  }

  const childrenMap = new Map<string, string[]>();
  const rootIds: string[] = [];

  for (const [childId, entry] of preliminaryById.entries()) {
    if (entry.parentChildId && entry.parentChildId !== childId && preliminaryById.has(entry.parentChildId)) {
      const siblings = childrenMap.get(entry.parentChildId);
      if (siblings) {
        siblings.push(childId);
      } else {
        childrenMap.set(entry.parentChildId, [childId]);
      }
    } else {
      rootIds.push(childId);
    }
  }

  const flatById = new Map<string, SubagentFlatEntry>();

  const buildNode = (childId: string, depth: number, visiting: Set<string>): SubagentTaskNode | undefined => {
    const entry = preliminaryById.get(childId);
    if (!entry) {
      return undefined;
    }
    const nextVisiting = new Set(visiting);
    nextVisiting.add(childId);

    const childIds = (childrenMap.get(childId) ?? []).filter((id) => !nextVisiting.has(id));
    const childNodes = childIds
      .map((id) => buildNode(id, depth + 1, nextVisiting))
      .filter((item): item is SubagentTaskNode => item !== undefined)
      .sort(compareSubagentNodes);

    const node: SubagentTaskNode = {
      ...entry.node,
      depth,
      children: childNodes,
    };
    flatById.set(childId, { node, parentChildId: entry.parentChildId });
    return node;
  };

  const roots = rootIds
    .map((id) => buildNode(id, 0, new Set()))
    .filter((item): item is SubagentTaskNode => item !== undefined)
    .sort(compareSubagentNodes);

  return { roots, flatById };
}

function compareSubagentNodes(a: SubagentTaskNode, b: SubagentTaskNode): number {
  if (a.isActive !== b.isActive) {
    return a.isActive ? -1 : 1;
  }
  return b.startedAt - a.startedAt;
}

export function filterSubagentTree(
  roots: readonly SubagentTaskNode[],
  filter: SubagentTreeFilter,
): readonly SubagentTaskNode[] {
  const scope = filter.scope ?? 'all';
  const query = filter.searchQuery?.trim().toLowerCase() ?? '';

  const matchesSelf = (node: SubagentTaskNode): boolean => {
    if (scope === 'active' && !node.isActive) {
      return false;
    }
    if (scope === 'history' && node.isActive) {
      return false;
    }
    if (query.length === 0) {
      return true;
    }
    const haystack = [
      node.childId,
      node.title,
      node.brief,
      node.resultText ?? '',
      node.errorText ?? '',
      node.model,
      node.place ?? '',
      node.routine ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  };

  const walk = (nodes: readonly SubagentTaskNode[]): SubagentTaskNode[] => {
    const result: SubagentTaskNode[] = [];
    for (const node of nodes) {
      const filteredChildren = walk(node.children);
      if (matchesSelf(node) || filteredChildren.length > 0) {
        result.push({
          ...node,
          children: filteredChildren,
        });
      }
    }
    return result;
  };

  return walk(roots);
}

function flattenSubagentNodes(nodes: readonly SubagentTaskNode[]): SubagentTaskNode[] {
  const result: SubagentTaskNode[] = [];
  const walk = (items: readonly SubagentTaskNode[]): void => {
    for (const item of items) {
      result.push(item);
      if (item.children.length > 0) {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return result;
}

function toLegacyActiveChildTask(node: SubagentTaskNode): ActiveChildTask {
  const status: ActiveChildTask['status'] =
    node.status === 'running' ||
    node.status === 'waiting' ||
    node.status === 'sleeping' ||
    node.status === 'failed' ||
    node.status === 'stopped'
      ? node.status
      : 'ended';

  return {
    id: node.childId,
    conversationId: String(node.conversationId),
    ...(node.parentChildId ? { parentChildId: node.parentChildId } : {}),
    title: node.title,
    model: node.model,
    thinking: node.thinking,
    status,
    startedAt: node.startedAt,
    ...(node.place ? { place: node.place } : {}),
    ...(node.routine ? { routine: node.routine } : {}),
    ...(node.currentTool ? { currentTool: node.currentTool } : {}),
    waitingMessagesCount: node.waitingMessagesCount,
    ...(node.errorText ? { failureReason: node.errorText } : {}),
  };
}

function readTimers(db: DatabaseSync, tables: ReadonlySet<string>): BotTimerRecord[] {
  if (!tables.has('bot_timers')) {
    return [];
  }
  const rows = db
    .prepare(
      'SELECT id, due_at, note, state, set_by, source, request_id, child, created_at, fired_at FROM bot_timers ORDER BY due_at ASC LIMIT 50',
    )
    .all() as {
      readonly id: number;
      readonly due_at: number;
      readonly note: string;
      readonly state: string;
      readonly set_by: string;
      readonly source: string | null;
      readonly request_id: string | null;
      readonly child: string | null;
      readonly created_at: number;
      readonly fired_at: number | null;
    }[];

  return rows.map((row) => ({
    id: row.id,
    dueAt: row.due_at,
    note: redactText(row.note),
    state:
      row.state === 'pending' || row.state === 'fired' || row.state === 'cancelled' || row.state === 'replaced'
        ? row.state
        : 'pending',
    setBy: row.set_by === 'routine' ? 'routine' : 'agent',
    ...(row.source ? { source: row.source } : {}),
    ...(row.request_id ? { requestId: row.request_id } : {}),
    ...(row.child ? { childId: row.child } : {}),
    createdAt: row.created_at,
    ...(row.fired_at !== null ? { firedAt: row.fired_at } : {}),
  }));
}

function readRoutines(db: DatabaseSync, tables: ReadonlySet<string>): BotRoutineRecord[] {
  if (!tables.has('bot_routines')) {
    return [];
  }
  const routineRows = db
    .prepare(
      'SELECT name, every_ms, cron, note, run, child, timeout_ms, next_at, failing FROM bot_routines ORDER BY name ASC',
    )
    .all() as {
      readonly name: string;
      readonly every_ms: number | null;
      readonly cron: string | null;
      readonly note: string | null;
      readonly run: string | null;
      readonly child: string | null;
      readonly timeout_ms: number;
      readonly next_at: number;
      readonly failing: number;
    }[];

  const runsByRoutine = new Map<string, BotRoutineRunRecord[]>();
  if (tables.has('bot_routine_runs')) {
    const runRows = db
      .prepare(
        'SELECT id, routine, started_at, ended_at, result, exit_code, output FROM bot_routine_runs ORDER BY started_at DESC LIMIT 200',
      )
      .all() as {
        readonly id: number;
        readonly routine: string;
        readonly started_at: number;
        readonly ended_at: number | null;
        readonly result: string;
        readonly exit_code: number | null;
        readonly output: string;
      }[];
    for (const run of runRows) {
      const mapped: BotRoutineRunRecord = {
        id: run.id,
        routine: run.routine,
        startedAt: run.started_at,
        ...(run.ended_at !== null ? { endedAt: run.ended_at } : {}),
        result:
          run.result === 'running' ||
          run.result === 'exit' ||
          run.result === 'timeout' ||
          run.result === 'error' ||
          run.result === 'stopped' ||
          run.result === 'woke' ||
          run.result === 'child'
            ? run.result
            : 'exit',
        ...(run.exit_code !== null ? { exitCode: run.exit_code } : {}),
        outputTail: redactText(run.output.slice(-600)),
      };
      const existing = runsByRoutine.get(run.routine);
      if (existing) {
        if (existing.length < 10) existing.push(mapped);
      } else {
        runsByRoutine.set(run.routine, [mapped]);
      }
    }
  }

  return routineRows.map((row) => {
    const mode: BotRoutineRecord['mode'] = row.child ? 'child' : row.run ? 'run' : 'note';
    const scheduleExpr =
      row.cron ?? (row.every_ms !== null ? `every ${Math.round(row.every_ms / 1000)}s` : 'manual');
    const targetSummary = redactText(
      truncatePreview(row.child ?? row.run ?? row.note ?? row.name, 160),
    );
    return {
      name: row.name,
      scheduleExpr,
      mode,
      targetSummary,
      timeoutMs: row.timeout_ms,
      nextAt: row.next_at,
      failing: row.failing === 1,
      recentRuns: runsByRoutine.get(row.name) ?? [],
    };
  });
}

function readRecentWakes(
  db: DatabaseSync,
  tables: ReadonlySet<string>,
  traces: readonly SpanTrace[],
): BotWakeRecord[] {
  if (!tables.has('bot_wakes')) {
    return [];
  }
  const pendingIds = new Set<string>();
  if (tables.has('gw_pending_wakes')) {
    const pendingRows = db.prepare('SELECT id FROM gw_pending_wakes').all() as { readonly id: string }[];
    for (const row of pendingRows) {
      pendingIds.add(row.id);
    }
  }

  const traceIdBySubmission = new Map<string, string>();
  for (const trace of traces) {
    for (const span of trace.spans) {
      const subId = span.attributes.submission ?? span.attributes['submission.id'];
      if (subId !== undefined) {
        traceIdBySubmission.set(String(subId), trace.traceId);
      }
    }
  }

  const rows = db
    .prepare('SELECT id, at, reason, place, text, submission FROM bot_wakes ORDER BY at DESC LIMIT 40')
    .all() as {
      readonly id: string;
      readonly at: number;
      readonly reason: string;
      readonly place: string | null;
      readonly text: string;
      readonly submission: string | null;
    }[];

  return rows.map((row) => {
    const traceId = row.submission ? traceIdBySubmission.get(row.submission) : undefined;
    return {
      id: row.id,
      at: row.at,
      reason: normalizeWakeReason(row.reason),
      ...(row.place ? { place: row.place } : {}),
      ...(row.submission ? { submissionId: row.submission } : {}),
      pendingDelivery: pendingIds.has(row.id),
      summaryText: truncatePreview(redactText(row.text), 200),
      ...(traceId ? { traceId } : {}),
    };
  });
}

function readChannelPlacesAndMessages(params: {
  readonly db: DatabaseSync;
  readonly tables: ReadonlySet<string>;
  readonly botId: string;
  readonly channelBindings: readonly BotChannelBinding[];
}): {
  readonly channelPlaces: readonly ChannelPlaceItem[];
  readonly channelMessages: readonly ChannelMessage[];
  readonly collaborationEvents: readonly RawChannelEventFact[];
} {
  const platformByChannelId = new Map<string, ChannelPlatform>();
  const wakeFromSet = new Set<string>();
  for (const binding of params.channelBindings) {
    platformByChannelId.set(binding.id, binding.type);
    for (const addr of binding.wakeFrom ?? []) {
      wakeFromSet.add(addr);
    }
  }

  const peopleByAddress = new Map<string, { readonly name: string; readonly isBot: boolean }>();
  if (params.tables.has('gw_people')) {
    const peopleRows = params.db
      .prepare('SELECT address, name, real_name, bot FROM gw_people')
      .all() as {
        readonly address: string;
        readonly name: string | null;
        readonly real_name: string | null;
        readonly bot: number | null;
      }[];
    for (const row of peopleRows) {
      peopleByAddress.set(row.address, {
        name: row.name ?? row.real_name ?? row.address,
        isBot: row.bot === 1,
      });
    }
  }

  const threadsByPrefix = new Map<string, { address: string; name: string; updatedAt: number }[]>();
  if (params.tables.has('gw_threads')) {
    const threadRows = params.db
      .prepare('SELECT address, channel, name, updated_at FROM gw_threads ORDER BY updated_at DESC LIMIT 200')
      .all() as {
        readonly address: string;
        readonly channel: string;
        readonly name: string;
        readonly updated_at: number;
      }[];
    for (const row of threadRows) {
      const slashIdx = row.address.indexOf('/');
      const placePrefix = slashIdx >= 0 ? row.address.slice(0, slashIdx) : row.channel;
      const list = threadsByPrefix.get(placePrefix) ?? [];
      list.push({ address: row.address, name: redactText(row.name), updatedAt: row.updated_at });
      threadsByPrefix.set(placePrefix, list);
    }
  }

  const placeNameByAddress = new Map<string, string>();
  const channelPlaces: ChannelPlaceItem[] = [];
  if (params.tables.has('gw_places')) {
    const placeRows = params.db
      .prepare(
        'SELECT address, channel, name, kind, updated_at, description FROM gw_places ORDER BY updated_at DESC LIMIT 100',
      )
      .all() as {
        readonly address: string;
        readonly channel: string;
        readonly name: string | null;
        readonly kind: string;
        readonly updated_at: number;
        readonly description: string | null;
      }[];

    for (const row of placeRows) {
      const displayName = redactText(row.name ?? row.address);
      placeNameByAddress.set(row.address, displayName);
      const platform = platformByChannelId.get(row.channel) ?? normalizeChannelPlatform(row.channel);
      const kind: ChannelPlaceItem['kind'] =
        row.kind === 'channel' || row.kind === 'group' || row.kind === 'dm' ? row.kind : 'channel';
      channelPlaces.push({
        address: row.address,
        channelId: row.channel,
        platform,
        name: displayName,
        kind,
        ...(row.description ? { description: redactText(row.description) } : {}),
        inWakeFromList: wakeFromSet.has(row.address),
        updatedAt: row.updated_at,
        threads: threadsByPrefix.get(row.address) ?? [],
      });
    }
  }

  const channelMessages: ChannelMessage[] = [];
  const collaborationEvents: RawChannelEventFact[] = [];

  if (params.tables.has('gw_events')) {
    const eventRows = params.db
      .prepare(
        'SELECT id, channel, kind, at, place, thread, message, person, from_me, mentions_me, text, raw, wake FROM gw_events ORDER BY at DESC LIMIT 120',
      )
      .all() as {
        readonly id: number;
        readonly channel: string;
        readonly kind: string;
        readonly at: number;
        readonly place: string | null;
        readonly thread: string | null;
        readonly message: string | null;
        readonly person: string | null;
        readonly from_me: number;
        readonly mentions_me: number;
        readonly text: string | null;
        readonly raw: string | null;
        readonly wake: string | null;
      }[];

    for (const row of eventRows) {
      const platform = platformByChannelId.get(row.channel) ?? normalizeChannelPlatform(row.channel);
      const personAddr = row.person ?? '';
      const personInfo = peopleByAddress.get(personAddr);
      const text = redactText(row.text ?? '');
      const rawJsonPreview = row.raw ? truncatePreview(redactJsonText(row.raw, 0), 500) : '{}';
      const placeAddress = row.place ?? `${row.channel}:unknown`;
      const wakeDecision = normalizeWakeDecision(row.wake);

      channelMessages.push({
        id: `evt-${params.botId}-${row.id}`,
        ...(row.message ? { messageAddress: row.message } : {}),
        botId: params.botId,
        channelId: row.channel,
        platform,
        placeAddress,
        ...(row.thread ? { threadAddress: row.thread } : {}),
        eventKind: normalizeEventKind(row.kind),
        timestamp: row.at,
        senderName: redactText(personInfo?.name ?? (personAddr || 'system')),
        senderAddress: personAddr,
        senderIsBot: personInfo?.isBot ?? false,
        fromMe: row.from_me === 1,
        mentionsMe: row.mentions_me === 1,
        wakeDecision,
        text,
        rawJsonPreview,
      });

      if (row.kind === 'message' && row.from_me === 0 && personAddr.length > 0 && row.place) {
        collaborationEvents.push({
          id: `collab-${params.botId}-${row.id}`,
          channelId: row.channel,
          placeAddress: row.place,
          placeName: placeNameByAddress.get(row.place) ?? row.place,
          senderAddress: personAddr,
          senderName: personInfo?.name ?? personAddr,
          senderIsBot: personInfo?.isBot ?? false,
          fromMe: false,
          mentionsMe: row.mentions_me === 1,
          wakeDecision,
          text,
          timestamp: row.at,
        });
      }
    }
  }

  return { channelPlaces, channelMessages, collaborationEvents };
}

function readWakeSourceFacts(db: DatabaseSync, tables: ReadonlySet<string>): RawWakeSourceFact[] {
  if (!tables.has('bot_timers')) {
    return [];
  }
  const rows = db
    .prepare(
      "SELECT id, source, created_at, note FROM bot_timers WHERE source IS NOT NULL AND source != '' ORDER BY created_at DESC LIMIT 60",
    )
    .all() as {
      readonly id: number;
      readonly source: string;
      readonly created_at: number;
      readonly note: string;
    }[];
  return rows.map((row) => ({
    id: `timer-${row.id}`,
    source: row.source,
    timestamp: row.created_at,
    note: redactText(row.note),
  }));
}

export function readBotSqliteOverview(params: {
  readonly dbPath: string;
  readonly botId: string;
  readonly botModel: string;
  readonly botThinking: ThinkingLevel;
  readonly liveChildren?: readonly LiveControlChild[];
  readonly now: number;
}): BotSqliteOverview {
  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    let promptVersion: string | undefined;
    if (tables.has('bot_state')) {
      const stateRows = db
        .prepare("SELECT key, value FROM bot_state WHERE key IN ('prompt_version', 'look_added')")
        .all() as { readonly key: string; readonly value: string }[];
      const map = new Map(stateRows.map((row) => [row.key, row.value]));
      promptVersion = map.get('prompt_version') ?? map.get('look_added');
    }

    let pageIndex = 1;
    let lastTurnPageAt: number | undefined;
    let estimatedUsedTokens = 0;

    if (tables.has('pi_entries')) {
      const resetRows = db
        .prepare(
          "SELECT record FROM pi_entries WHERE conversation_id = 1 AND (json_extract(record, '$.kind') = 'pi.reset' OR head = id) ORDER BY id ASC",
        )
        .all() as { readonly record: string }[];
      if (resetRows.length > 0) {
        pageIndex = resetRows.length + 1;
        const lastRec = asRecord(safeJsonParse(resetRows[resetRows.length - 1].record));
        const modelArr = Array.isArray(lastRec?.model) ? lastRec.model : [];
        const model0 = asRecord(modelArr[0]);
        lastTurnPageAt = asNumber(model0?.timestamp);
      }

      const lastAssistant = db
        .prepare(
          "SELECT record FROM pi_entries WHERE conversation_id = 1 AND json_extract(record, '$.kind') = 'pi.assistant' ORDER BY id DESC LIMIT 1",
        )
        .get() as { readonly record: string } | undefined;
      if (lastAssistant) {
        const rec = asRecord(safeJsonParse(lastAssistant.record));
        const modelArr = Array.isArray(rec?.model) ? rec.model : [];
        const model0 = asRecord(modelArr[0]);
        const usage = parseUsageDetail(model0?.usage);
        if (usage) {
          estimatedUsedTokens = usage.totalInput > 0 ? usage.totalInput : usage.totalTokens;
        }
      }
    }

    const since24h = params.now - 24 * MS_PER_HOUR;
    const samples24h = collectAssistantUsageSamples(db, tables, since24h);
    let totalInputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    for (const sample of samples24h) {
      totalInputTokens += sample.usage.totalInput;
      cacheReadTokens += sample.usage.cacheRead;
      cacheWriteTokens += sample.usage.cacheWrite;
      outputTokens += sample.usage.output;
      costUsd += sample.usage.costUsd;
    }

    const { roots } = buildSubagentTreeInternal({
      db,
      tables,
      botModel: params.botModel,
      botThinking: params.botThinking,
      liveChildren: params.liveChildren,
      now: params.now,
    });
    const allSubagents = flattenSubagentNodes(roots);
    const activeChildrenCount = allSubagents.filter((node) => node.isActive).length;
    const totalSubagentsCount = allSubagents.length;

    let pendingTimersCount = 0;
    if (tables.has('bot_timers')) {
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM bot_timers WHERE state = 'pending'")
        .get() as { readonly cnt: number } | undefined;
      pendingTimersCount = row?.cnt ?? 0;
    }

    let workingActive = false;
    if (tables.has('bot_working')) {
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM bot_working WHERE wanted = 1').get() as
        | { readonly cnt: number }
        | undefined;
      workingActive = (row?.cnt ?? 0) > 0;
    }

    const since1h = params.now - MS_PER_HOUR;
    const placeFacts: RawPlaceTrafficFact[] = [];
    if (tables.has('gw_places')) {
      const places = db
        .prepare(
          'SELECT address, channel, name, kind, updated_at FROM gw_places ORDER BY updated_at DESC LIMIT 80',
        )
        .all() as {
          readonly address: string;
          readonly channel: string;
          readonly name: string | null;
          readonly kind: string;
          readonly updated_at: number;
        }[];

      const statsByPlace = new Map<
        string,
        { m1h: number; w1h: number; m24h: number; w24h: number; lastAt: number }
      >();
      if (tables.has('gw_events')) {
        const statsRows = db
          .prepare(
            `SELECT place,
                    SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS m1h,
                    SUM(CASE WHEN at >= ? AND wake IN ('mention','dm','relevant','heard','interaction','steer') THEN 1 ELSE 0 END) AS w1h,
                    COUNT(*) AS m24h,
                    SUM(CASE WHEN wake IN ('mention','dm','relevant','heard','interaction','steer') THEN 1 ELSE 0 END) AS w24h,
                    MAX(at) AS last_at
             FROM gw_events
             WHERE place IS NOT NULL AND at >= ?
             GROUP BY place`,
          )
          .all(since1h, since1h, since24h) as {
            readonly place: string;
            readonly m1h: number;
            readonly w1h: number;
            readonly m24h: number;
            readonly w24h: number;
            readonly last_at: number;
          }[];
        for (const stat of statsRows) {
          statsByPlace.set(stat.place, {
            m1h: stat.m1h,
            w1h: stat.w1h,
            m24h: stat.m24h,
            w24h: stat.w24h,
            lastAt: stat.last_at,
          });
        }
      }

      for (const place of places) {
        const stat = statsByPlace.get(place.address);
        const kind: RawPlaceTrafficFact['placeKind'] =
          place.kind === 'channel' || place.kind === 'group' || place.kind === 'dm'
            ? place.kind
            : 'channel';
        placeFacts.push({
          channelId: place.channel,
          placeAddress: place.address,
          placeName: redactText(place.name ?? place.address),
          placeKind: kind,
          updatedAt: place.updated_at,
          messages1h: stat?.m1h ?? 0,
          wakes1h: stat?.w1h ?? 0,
          messages24h: stat?.m24h ?? 0,
          wakes24h: stat?.w24h ?? 0,
          lastActiveAt: stat?.lastAt ?? place.updated_at,
        });
      }
    }

    const { collaborationEvents } = readChannelPlacesAndMessages({
      db,
      tables,
      botId: params.botId,
      channelBindings: [],
    });
    const wakeSources = readWakeSourceFacts(db, tables);

    return {
      exists: true,
      ...(promptVersion ? { promptVersion } : {}),
      pageIndex,
      ...(lastTurnPageAt !== undefined ? { lastTurnPageAt } : {}),
      estimatedUsedTokens,
      activeChildrenCount,
      totalSubagentsCount,
      pendingTimersCount,
      workingActive,
      tokenSummary24h: {
        totalInputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        costUsd,
        requestsCount: samples24h.length,
      },
      placeFacts,
      collaborationEvents,
      wakeSources,
    };
  });

  if (outcome.ok) {
    return outcome.value;
  }

  return {
    exists: outcome.reason !== 'missing',
    ...(outcome.reason !== 'missing'
      ? {
          degradedReason:
            outcome.reason === 'busy'
              ? `SQLITE_BUSY: ${outcome.message}`
              : outcome.reason === 'corrupt'
                ? `SQLITE_CORRUPT: ${outcome.message}`
                : outcome.message,
        }
      : {}),
    pageIndex: 1,
    estimatedUsedTokens: 0,
    activeChildrenCount: 0,
    totalSubagentsCount: 0,
    pendingTimersCount: 0,
    workingActive: false,
    tokenSummary24h: {
      totalInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      requestsCount: 0,
    },
    placeFacts: [],
    collaborationEvents: [],
    wakeSources: [],
  };
}

export function readBotSqliteDetail(params: {
  readonly dbPath: string;
  readonly botId: string;
  readonly botModel: string;
  readonly botThinking: ThinkingLevel;
  readonly channelBindings: readonly BotChannelBinding[];
  readonly currentNotesMd: string;
  readonly liveContext?: LiveControlContext;
  readonly liveChildren?: readonly LiveControlChild[];
  readonly liveModelHold?: LiveSession['modelHold'];
  readonly now: number;
}): BotSqliteDetailData {
  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    const rawRootEntries = tables.has('pi_entries')
      ? (db
          .prepare(
            'SELECT id, conversation_id, head, commit_seq, record FROM pi_entries WHERE conversation_id = 1 ORDER BY id ASC',
          )
          .all() as unknown as RawEntryRow[])
      : [];

    const rawSubmissions = readConversationSubmissions(db, tables, ROOT_CONVERSATION_ID);
    const { entries: parsedEntries, enrichedSubmissions } = parseConversationEntries(
      rawRootEntries,
      rawSubmissions,
    );
    const builtPages = buildConversationPages(parsedEntries, params.currentNotesMd);

    const legacyPages: ConversationPageSegment[] = builtPages.map((page) => ({
      pageIndex: page.meta.pageIndex,
      startedAt: page.meta.startedAt,
      ...(page.meta.endedAt !== undefined ? { endedAt: page.meta.endedAt } : {}),
      isCurrent: page.meta.isCurrent,
      ...(page.meta.handoffNote ? { handoffNote: page.meta.handoffNote } : {}),
      notesChars: page.meta.notesChars,
      entries: page.entries.slice(-40).map(toLegacyEntryItem),
    }));

    const traces = readRecentSpanTraces(db, tables, params.botId, 60);
    const samples30d = collectAssistantUsageSamples(db, tables, params.now - 30 * MS_PER_DAY);
    const tokenUsage = buildTokenUsageMetricFromSamples(samples30d, params.botId, params.now);

    const { roots: subagentTree } = buildSubagentTreeInternal({
      db,
      tables,
      botModel: params.botModel,
      botThinking: params.botThinking,
      liveChildren: params.liveChildren,
      now: params.now,
    });

    const activeChildren = flattenSubagentNodes(subagentTree)
      .filter((node) => node.isActive)
      .map(toLegacyActiveChildTask);

    let workingTyping: LiveSession['workingTyping'];
    if (tables.has('bot_working')) {
      const workRow = db
        .prepare('SELECT submission, place, since FROM bot_working WHERE wanted = 1 ORDER BY event_at DESC LIMIT 1')
        .get() as { readonly submission: string; readonly place: string; readonly since: number | null } | undefined;
      if (workRow) {
        workingTyping = {
          submissionId: workRow.submission,
          place: workRow.place,
          since: workRow.since ?? params.now,
        };
      }
    }

    const currentPage = builtPages.find((page) => page.meta.isCurrent) ?? builtPages[0];
    const promptCachePageStats = params.liveContext?.cache
      ? {
          requests: params.liveContext.cache.requests,
          totalInputTokens: params.liveContext.cache.input,
          cacheReadTokens: params.liveContext.cache.cacheRead,
          costUsd: params.liveContext.cache.cost,
          missedHalfCacheCount: params.liveContext.cache.missed,
          missedHalfCacheCostUsd: params.liveContext.cache.missedCost,
        }
      : computePageCacheStats(currentPage?.entries ?? []);

    const liveSession: LiveSession = {
      botId: params.botId,
      ...(workingTyping ? { workingTyping } : {}),
      ...(params.liveModelHold ? { modelHold: params.liveModelHold } : {}),
      promptCachePageStats,
      activeChildren,
      pendingTimers: readTimers(db, tables),
      routines: readRoutines(db, tables),
      recentWakes: readRecentWakes(db, tables, traces),
    };

    const { channelPlaces, channelMessages, collaborationEvents } = readChannelPlacesAndMessages({
      db,
      tables,
      botId: params.botId,
      channelBindings: params.channelBindings,
    });
    const wakeSources = readWakeSourceFacts(db, tables);

    return {
      liveSession,
      history: {
        botId: params.botId,
        rootConversationId: ROOT_CONVERSATION_ID,
        pages: legacyPages,
      },
      traces,
      tokenUsage,
      channelPlaces,
      channelMessages,
      subagentTree,
      submissions: enrichedSubmissions,
      collaborationEvents,
      wakeSources,
    };
  });

  if (outcome.ok) {
    return outcome.value;
  }

  return {
    liveSession: {
      botId: params.botId,
      ...(params.liveModelHold ? { modelHold: params.liveModelHold } : {}),
      promptCachePageStats: {
        requests: 0,
        totalInputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        missedHalfCacheCount: 0,
        missedHalfCacheCostUsd: 0,
      },
      activeChildren: [],
      pendingTimers: [],
      routines: [],
      recentWakes: [],
    },
    history: {
      botId: params.botId,
      rootConversationId: ROOT_CONVERSATION_ID,
      pages: [],
    },
    traces: [],
    tokenUsage: {
      hourly24h: [],
      daily7d: [],
      daily30d: [],
      byModel: [],
    },
    channelPlaces: [],
    channelMessages: [],
    subagentTree: [],
    submissions: [],
    collaborationEvents: [],
    wakeSources: [],
  };
}

function computePageCacheStats(
  entries: readonly ConversationEntryDetail[],
): LiveSession['promptCachePageStats'] {
  let requests = 0;
  let totalInputTokens = 0;
  let cacheReadTokens = 0;
  let costUsd = 0;
  let missedHalfCacheCount = 0;
  let missedHalfCacheCostUsd = 0;

  for (const entry of entries) {
    if (entry.kind !== 'pi.assistant' || !entry.usage) {
      continue;
    }
    requests += 1;
    totalInputTokens += entry.usage.totalInput;
    cacheReadTokens += entry.usage.cacheRead;
    costUsd += entry.usage.costUsd;
    if (entry.usage.totalInput >= 4000 && entry.usage.cacheRead / entry.usage.totalInput < 0.5) {
      missedHalfCacheCount += 1;
      missedHalfCacheCostUsd += entry.usage.costUsd;
    }
  }

  return {
    requests,
    totalInputTokens,
    cacheReadTokens,
    costUsd,
    missedHalfCacheCount,
    missedHalfCacheCostUsd,
  };
}

export function readBotConversationPage(params: {
  readonly dbPath: string;
  readonly botId: string;
  readonly currentNotesMd: string;
  readonly liveContext?: LiveControlContext;
  readonly query: ConversationPageQuery;
}): ConversationPageDetail {
  const conversationId = params.query.conversationId ?? ROOT_CONVERSATION_ID;
  const filterKind = params.query.filterKind ?? 'all';
  const searchQuery = params.query.searchQuery?.trim().toLowerCase() ?? '';
  const limit = Math.max(
    1,
    Math.min(MAX_PAGE_ENTRIES_LIMIT, params.query.limit ?? DEFAULT_PAGE_ENTRIES_LIMIT),
  );
  const cursor = Math.max(0, params.query.cursor ?? 0);

  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    const rawRows = tables.has('pi_entries')
      ? (db
          .prepare(
            'SELECT id, conversation_id, head, commit_seq, record FROM pi_entries WHERE conversation_id = ? ORDER BY id ASC',
          )
          .all(conversationId) as unknown as RawEntryRow[])
      : [];

    const rawSubmissions = readConversationSubmissions(db, tables, conversationId);
    const { entries: allEntries, enrichedSubmissions } = parseConversationEntries(
      rawRows,
      rawSubmissions,
    );
    const builtPages = buildConversationPages(allEntries, params.currentNotesMd);
    const pagesMeta = builtPages.map((page) => page.meta);

    const targetPage =
      params.query.pageIndex !== undefined
        ? builtPages.find((page) => page.meta.pageIndex === params.query.pageIndex)
        : (builtPages.find((page) => page.meta.isCurrent) ?? builtPages[0]);

    if (!targetPage) {
      throw createIpcError(
        'ERR_NOT_FOUND',
        `未找到 Bot ${params.botId} 会话 #${conversationId} 的分页 #${params.query.pageIndex}`,
      );
    }

    const filteredEntries = targetPage.entries.filter((entry) => {
      if (filterKind !== 'all' && !entry.filterCategories.includes(filterKind)) {
        return false;
      }
      if (searchQuery.length === 0) {
        return true;
      }
      const haystack = [
        entry.kind,
        entry.summary,
        entry.fullText,
        entry.thinkingText ?? '',
        entry.wakeMeta?.reason ?? '',
        entry.wakeMeta?.place ?? '',
        entry.errorText ?? '',
        entry.model ?? '',
        ...entry.toolCalls.flatMap((call) => [call.toolName, call.argsJson, call.resultText]),
      ]
        .join('\n')
        .toLowerCase();
      return haystack.includes(searchQuery);
    });

    const sliced = filteredEntries.slice(cursor, cursor + limit);
    const nextCursor = cursor + limit < filteredEntries.length ? cursor + limit : undefined;

    const pageEntryIdSet = new Set(targetPage.entries.map((entry) => entry.id));
    const pageSubmissions = enrichedSubmissions.filter(
      (sub) => sub.entryId === undefined || pageEntryIdSet.has(sub.entryId),
    );

    const lastAssistantWithUsage = [...targetPage.entries]
      .reverse()
      .find((entry) => entry.usage !== undefined);
    const fallbackUsed =
      lastAssistantWithUsage?.usage?.totalInput && lastAssistantWithUsage.usage.totalInput > 0
        ? lastAssistantWithUsage.usage.totalInput
        : (lastAssistantWithUsage?.usage?.totalTokens ?? 0);
    const windowTokens = params.liveContext?.window ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
    const compactAtTokens =
      params.liveContext?.compactAt ?? Math.round(windowTokens * DEFAULT_COMPACT_RATIO);
    const usedTokens = params.liveContext?.used ?? fallbackUsed;

    return {
      botId: params.botId,
      conversationId,
      pages: pagesMeta,
      activePage: targetPage.meta,
      contextWindow: {
        usedTokens,
        windowTokens,
        compactAtTokens,
        turnPageRecommendedTokens: computeTurnPageRecommendedTokens(compactAtTokens),
      },
      currentNotesMd: redactText(params.currentNotesMd),
      submissions: pageSubmissions,
      entries: sliced,
      totalMatchedEntries: filteredEntries.length,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
    };
  });

  if (outcome.ok) {
    return outcome.value;
  }
  if (outcome.reason === 'busy') {
    throw createIpcError('ERR_SQLITE_BUSY', `读取 ${params.botId} 会话数据库忙: ${outcome.message}`);
  }
  if (outcome.reason === 'corrupt') {
    throw createIpcError('ERR_SQLITE_CORRUPT', `读取 ${params.botId} 会话数据库损坏: ${outcome.message}`);
  }
  if (outcome.reason === 'error' && outcome.message.includes('[ERR_NOT_FOUND]')) {
    throw createIpcError('ERR_NOT_FOUND', outcome.message.replace(/^\[ERR_NOT_FOUND\]\s*/, ''));
  }

  const emptyMeta: ConversationPageMeta = {
    pageIndex: 1,
    startEntryId: 0,
    startedAt: 0,
    isCurrent: true,
    notesChars: params.currentNotesMd.length,
    entryCount: 0,
    toolCallCount: 0,
    totalInputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  };
  return {
    botId: params.botId,
    conversationId,
    pages: [emptyMeta],
    activePage: emptyMeta,
    contextWindow: {
      usedTokens: params.liveContext?.used ?? 0,
      windowTokens: params.liveContext?.window ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
      compactAtTokens:
        params.liveContext?.compactAt ??
        Math.round(DEFAULT_CONTEXT_WINDOW_TOKENS * DEFAULT_COMPACT_RATIO),
      turnPageRecommendedTokens: computeTurnPageRecommendedTokens(
        params.liveContext?.compactAt ??
          Math.round(DEFAULT_CONTEXT_WINDOW_TOKENS * DEFAULT_COMPACT_RATIO),
      ),
    },
    currentNotesMd: redactText(params.currentNotesMd),
    submissions: [],
    entries: [],
    totalMatchedEntries: 0,
  };
}

export function readBotSubagentTree(params: {
  readonly dbPath: string;
  readonly botModel: string;
  readonly botThinking: ThinkingLevel;
  readonly liveChildren?: readonly LiveControlChild[];
  readonly filter: SubagentTreeFilter;
  readonly now: number;
}): readonly SubagentTaskNode[] {
  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    const { roots } = buildSubagentTreeInternal({
      db,
      tables,
      botModel: params.botModel,
      botThinking: params.botThinking,
      liveChildren: params.liveChildren,
      now: params.now,
    });
    return filterSubagentTree(roots, params.filter);
  });

  if (outcome.ok) {
    return outcome.value;
  }
  return [];
}

export function readBotSubagentSession(params: {
  readonly dbPath: string;
  readonly botId: string;
  readonly childId: string;
  readonly botModel: string;
  readonly botThinking: ThinkingLevel;
  readonly liveChildren?: readonly LiveControlChild[];
  readonly now: number;
}): SubagentSessionDetail {
  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    const { flatById } = buildSubagentTreeInternal({
      db,
      tables,
      botModel: params.botModel,
      botThinking: params.botThinking,
      liveChildren: params.liveChildren,
      now: params.now,
    });

    const target = flatById.get(params.childId);
    if (!target) {
      throw createIpcError('ERR_NOT_FOUND', `未找到 Bot ${params.botId} 的子 Agent ${params.childId}`);
    }

    const ancestryChain: SubagentBreadcrumbItem[] = [];
    const visited = new Set<string>();
    let cursor: SubagentFlatEntry | undefined = target;
    while (cursor && !visited.has(cursor.node.childId)) {
      visited.add(cursor.node.childId);
      ancestryChain.push({
        label: `${cursor.node.childId} "${cursor.node.title}"`,
        childId: cursor.node.childId,
        conversationId: cursor.node.conversationId,
      });
      cursor = cursor.parentChildId ? flatById.get(cursor.parentChildId) : undefined;
    }
    ancestryChain.reverse();
    const ancestryBreadcrumbs: SubagentBreadcrumbItem[] = [
      { label: '主会话 #1', conversationId: ROOT_CONVERSATION_ID },
      ...ancestryChain,
    ];

    const convId = target.node.conversationId;
    const rawEntries = tables.has('pi_entries')
      ? (db
          .prepare(
            'SELECT id, conversation_id, head, commit_seq, record FROM pi_entries WHERE conversation_id = ? ORDER BY id ASC',
          )
          .all(convId) as unknown as RawEntryRow[])
      : [];
    const rawSubmissions = readConversationSubmissions(db, tables, convId);
    const { entries, enrichedSubmissions } = parseConversationEntries(rawEntries, rawSubmissions);

    const tasks: DurableTaskRecordItem[] = [];
    if (tables.has('pi_tasks')) {
      const taskRows = db
        .prepare(
          'SELECT id, conversation_id, kind, status, abort_requested, background, record FROM pi_tasks WHERE conversation_id = ? ORDER BY id ASC',
        )
        .all(convId) as unknown as RawTaskRow[];

      for (const row of taskRows) {
        const rec = asRecord(safeJsonParse(row.record));
        const stateRec = asRecord(rec?.state);
        const outcomeRec = asRecord(stateRec?.outcome) ?? asRecord(rec?.outcome);
        const outcomeStatusRaw = asString(outcomeRec?.status);
        const outcomeStatus: DurableTaskRecordItem['outcomeStatus'] =
          outcomeStatusRaw === 'completed' ||
          outcomeStatusRaw === 'failed' ||
          outcomeStatusRaw === 'aborted' ||
          outcomeStatusRaw === 'orphaned' ||
          outcomeStatusRaw === 'faulted'
            ? outcomeStatusRaw
            : undefined;
        const rawErr = asString(outcomeRec?.error) ?? asString(outcomeRec?.message);
        const startedAt = asNumber(rec?.startedAt);
        const endedAt = asNumber(rec?.endedAt);

        tasks.push({
          id: row.id,
          conversationId: row.conversation_id,
          ...(target.node.ownerTaskId !== undefined ? { ownerTaskId: target.node.ownerTaskId } : {}),
          kind: row.kind,
          status: normalizeDurableTaskStatus(row.status),
          abortRequested: row.abort_requested === 1,
          background: row.background === 1,
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(endedAt !== undefined ? { endedAt } : {}),
          ...(outcomeStatus ? { outcomeStatus } : {}),
          ...(rawErr ? { errorText: redactText(rawErr) } : {}),
        });
      }
    }

    let traces: SpanTrace[] = [];
    const traceIds = target.node.linkedTraceIds;
    if (tables.has('gw_spans') && traceIds.length > 0) {
      const placeholders = traceIds.map(() => '?').join(', ');
      const spanRows = db
        .prepare(
          `SELECT span_id, trace_id, parent_id, name, start_at, end_at, status, error, attributes, links FROM gw_spans WHERE trace_id IN (${placeholders}) ORDER BY start_at ASC`,
        )
        .all(...traceIds) as unknown as RawSpanRow[];
      traces = buildSpanTracesFromRows(params.botId, spanRows, 50);
    }

    return {
      botId: params.botId,
      node: target.node,
      ancestryBreadcrumbs,
      entries,
      submissions: enrichedSubmissions,
      tasks,
      traces,
    };
  });

  if (outcome.ok) {
    return outcome.value;
  }
  if (outcome.reason === 'busy') {
    throw createIpcError('ERR_SQLITE_BUSY', `读取子 Agent ${params.childId} 数据库忙: ${outcome.message}`);
  }
  if (outcome.reason === 'corrupt') {
    throw createIpcError('ERR_SQLITE_CORRUPT', `读取子 Agent ${params.childId} 数据库损坏: ${outcome.message}`);
  }
  throw createIpcError('ERR_NOT_FOUND', outcome.message.replace(/^\[ERR_NOT_FOUND\]\s*/, ''));
}

export function readBotTokensMetric(params: {
  readonly dbPath: string;
  readonly botId: string;
  readonly now: number;
}): TokenUsageMetric {
  const outcome = withReadOnlyDb(params.dbPath, (db, tables) => {
    const samples = collectAssistantUsageSamples(db, tables, params.now - 30 * MS_PER_DAY);
    return buildTokenUsageMetricFromSamples(samples, params.botId, params.now);
  });

  if (outcome.ok) {
    return outcome.value;
  }
  return {
    hourly24h: [],
    daily7d: [],
    daily30d: [],
    byModel: [],
  };
}
