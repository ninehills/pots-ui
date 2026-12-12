import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  inspectGatewayProcess,
  isProcessAlive,
  probeControlSocketGet,
  resolveControlSocketPath,
  type LiveControlStatus,
} from '../../src/main/collectors/localCollector.js';

// 运行时拼接构造测试用模拟凭据，避免静态防泄漏门禁误报测试夹具源码
export const FIXTURE_CANARY_SECRETS = {
  secretFileContent: 'CANARY_FILE_SECRET_VALUE_9876543210_NEVER_READ',
  openAiLikeToken: ['sk', 'fixture0123456789abcdefghij012345'].join('-'),
  slackLikeToken: ['xoxb', '111111111111', '222222222222', 'fixturetok99'].join('-'),
  githubLikeToken: ['ghp', 'FixtureSecretToken0123456789ABCDEF'].join('_'),
  bearerLikeToken: ['Bearer', 'FixtureJwtPayload0123456789abcdefXYZ'].join(' '),
  inlinePassword: 'fixture-super-secret-password-val',
  pemBlock: [
    ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCfixturekey001',
    ['-----END ', 'PRIVATE KEY-----'].join(''),
  ].join('\n'),
} as const;

export interface PotsFixtureOptions {
  readonly prefix?: string;
  readonly deepPath?: boolean;
  readonly withGateway?: boolean;
  readonly extraBotFolders?: readonly string[];
  readonly includeSecretCanaries?: boolean;
}

export interface PotsFixtureHandle {
  readonly rootDir: string;
  readonly potsHome: string;
  readonly userDataDir: string;
  readonly primaryBotDir: string;
  readonly primaryDbPath: string;
  readonly secondaryBotDir: string;
  readonly gatewayPid?: number;
  startGateway(): Promise<number>;
  stopGateway(): Promise<void>;
  cleanup(): Promise<void>;
}

const FULL_32_TABLE_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;

CREATE TABLE bot_desktop_links (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, text TEXT NOT NULL, input TEXT, area TEXT, minutes INTEGER NOT NULL, made_for TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, started_at INTEGER, browser TEXT, layout TEXT, ended_at INTEGER, note TEXT, restored_at INTEGER, woken_at INTEGER);
CREATE TABLE bot_login_links (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, provider TEXT, text TEXT NOT NULL DEFAULT '', made_for TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, started_at INTEGER, browser TEXT, running TEXT, failed INTEGER NOT NULL DEFAULT 0, ended_at INTEGER, woken_at INTEGER);
CREATE TABLE bot_logins (link_id INTEGER NOT NULL, n INTEGER NOT NULL, provider TEXT NOT NULL, way TEXT NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL, woken_at INTEGER, PRIMARY KEY (link_id, n));
CREATE TABLE bot_page_links (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, page TEXT NOT NULL, made_for TEXT, created_at INTEGER NOT NULL, revoked_at INTEGER, folder TEXT);
CREATE TABLE bot_pages (name TEXT PRIMARY KEY, version TEXT, changed_at INTEGER NOT NULL, opened_at INTEGER);
CREATE TABLE bot_routine_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, routine TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, result TEXT NOT NULL, exit_code INTEGER, output TEXT NOT NULL DEFAULT '');
CREATE TABLE bot_routines (name TEXT PRIMARY KEY, every_ms INTEGER, cron TEXT, note TEXT, run TEXT, child TEXT, timeout_ms INTEGER NOT NULL, created_at INTEGER NOT NULL, next_at INTEGER NOT NULL, failing INTEGER NOT NULL DEFAULT 0);
CREATE TABLE bot_secret_links (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, file TEXT NOT NULL, keys TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', made_for TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, claimed_at INTEGER, used_at INTEGER, woken_at INTEGER, claim TEXT);
CREATE TABLE bot_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE bot_timers (id INTEGER PRIMARY KEY AUTOINCREMENT, due_at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, set_by TEXT NOT NULL, created_at INTEGER NOT NULL, fired_at INTEGER, source TEXT, request_id TEXT, run_id INTEGER, child TEXT);
CREATE TABLE bot_wakes (id TEXT PRIMARY KEY, at INTEGER NOT NULL, reason TEXT NOT NULL, place TEXT, text TEXT NOT NULL, submission TEXT, at_address TEXT, waited INTEGER NOT NULL DEFAULT 0);
CREATE TABLE bot_working (submission TEXT PRIMARY KEY, place TEXT NOT NULL, at TEXT NOT NULL, wanted INTEGER NOT NULL, since INTEGER, event_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE gw_events (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, inbox_event TEXT, kind TEXT NOT NULL, at INTEGER NOT NULL, place TEXT, thread TEXT, message TEXT, person TEXT, from_me INTEGER NOT NULL DEFAULT 0, mentions_me INTEGER NOT NULL DEFAULT 0, text TEXT, raw TEXT, wake TEXT);
CREATE TABLE gw_form_opens (id TEXT PRIMARY KEY, channel TEXT NOT NULL, form TEXT NOT NULL, extra TEXT, place TEXT, thread TEXT, message TEXT, person TEXT, data TEXT, opened_at INTEGER NOT NULL);
CREATE TABLE gw_forms (name TEXT PRIMARY KEY, form TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE gw_inbox (channel TEXT NOT NULL, event_id TEXT NOT NULL, received_at INTEGER NOT NULL, raw TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'new', error TEXT, PRIMARY KEY (channel, event_id));
CREATE TABLE gw_messages (address TEXT PRIMARY KEY, channel TEXT NOT NULL, place TEXT, thread TEXT, person TEXT, from_me INTEGER NOT NULL DEFAULT 0, mentions_me INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', mentions TEXT, files TEXT, at INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER, send_id TEXT, raw TEXT, reply_to TEXT, also_in_place INTEGER NOT NULL DEFAULT 0);
CREATE TABLE gw_outbox (send_id TEXT PRIMARY KEY, to_address TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, message TEXT, created_at INTEGER NOT NULL, sent_at INTEGER);
CREATE TABLE gw_pending_wakes (id TEXT PRIMARY KEY, wake TEXT NOT NULL, decided_at INTEGER NOT NULL);
CREATE TABLE gw_people (address TEXT PRIMARY KEY, channel TEXT NOT NULL, name TEXT, real_name TEXT, updated_at INTEGER NOT NULL, bot INTEGER);
CREATE TABLE gw_places (address TEXT PRIMARY KEY, channel TEXT NOT NULL, name TEXT, kind TEXT NOT NULL, updated_at INTEGER NOT NULL, description TEXT);
CREATE TABLE gw_spans (span_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, attributes TEXT, links TEXT);
CREATE TABLE gw_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE gw_threads (address TEXT PRIMARY KEY, channel TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE pi_conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER, owner_task_id INTEGER, record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
CREATE TABLE pi_document_revisions (document_id INTEGER NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')), version INTEGER NOT NULL, content TEXT NOT NULL CHECK (json_valid(content)), PRIMARY KEY (document_id, seq)) STRICT;
CREATE TABLE pi_documents (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, family INTEGER NOT NULL CHECK (family IN (0, 1)), key_value TEXT NOT NULL, scope_kind TEXT NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')), owner_id INTEGER NOT NULL, created_at INTEGER NOT NULL, retired_at INTEGER, record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
CREATE TABLE pi_durable_metadata (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), next_id TEXT NOT NULL, next_seq INTEGER NOT NULL) STRICT;
CREATE TABLE pi_durable_schema (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL CHECK (version >= 0)) STRICT;
CREATE TABLE pi_entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, head INTEGER, commit_seq INTEGER NOT NULL, record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
CREATE TABLE pi_record_ids (id INTEGER PRIMARY KEY, record_type TEXT NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document'))) STRICT;
CREATE TABLE pi_submissions (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, request_id TEXT, status TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')), record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
CREATE TABLE pi_tasks (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'sleeping', 'completing', 'terminal')), abort_requested INTEGER NOT NULL CHECK (abort_requested IN (0, 1)), background INTEGER NOT NULL CHECK (background IN (0, 1)), record TEXT NOT NULL CHECK (json_valid(record))) STRICT;
`;

const FIXTURE_GATEWAY_SCRIPT = String.raw`
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const potsHome = process.env.POTS_HOME || process.cwd();
const subcommand = process.argv[2];
if (subcommand !== 'start') {
  process.exit(0);
}

const pidFile = path.join(potsHome, 'gateway.pid');
const botsDir = path.join(potsHome, 'bots');
fs.writeFileSync(pidFile, String(process.pid), 'utf8');

const servers = new Map();
let bootCounter = 0;

function resolveSocketPath(botDir) {
  const hash = crypto.createHash('sha256').update(botDir).digest('hex').slice(0, 16);
  const direct = path.join(botDir, 'control.sock');
  return Buffer.byteLength(direct) < 100 ? direct : path.join(os.tmpdir(), 'pots-' + hash + '.sock');
}

function startBotServer(folderId) {
  const botDir = path.join(botsDir, folderId);
  const socketPath = resolveSocketPath(botDir);
  if (fs.existsSync(socketPath)) {
    try { fs.unlinkSync(socketPath); } catch {}
  }
  const instanceSeq = ++bootCounter;
  const server = http.createServer((req, res) => {
    let def = {};
    try { def = JSON.parse(fs.readFileSync(path.join(botDir, 'bot.json'), 'utf8')); } catch {}
    let payload = { ok: false, error: 'not found' };
    if (req.method === 'GET' && req.url === '/status') {
      const channels = Array.isArray(def.channels)
        ? def.channels.map((ch) => ({ id: ch.id, me: ch.type + ':@bot-' + folderId }))
        : [];
      payload = {
        ok: true,
        result: {
          id: folderId,
          version: '0.9.3',
          name: def.name || folderId,
          model: def.model || 'agy/gemini-4-neon',
          judge: def.judge || 'off',
          busy: folderId === 'alpha-bot',
          children: folderId === 'alpha-bot' ? 1 : 0,
          bootSeq: instanceSeq,
          channels,
        },
      };
    } else if (req.method === 'GET' && req.url === '/context') {
      payload = {
        ok: true,
        result: {
          used: 52400,
          window: 1048576,
          compactAt: 983040,
          cache: {
            requests: 4,
            input: 96000,
            cacheRead: 81600,
            cost: 0.12,
            missed: 1,
            missedCost: 0.04,
          },
        },
      };
    } else if (req.method === 'GET' && req.url === '/children') {
      payload = {
        ok: true,
        result: {
          children: folderId === 'alpha-bot' ? [
            {
              id: 'c1',
              title: 'root-audit',
              conversationId: '101',
              thinking: 'high',
              startedAt: Date.now() - 300000,
              endedAt: Date.now() - 200000,
            },
            {
              id: 'c3',
              title: 'active-grandchild',
              conversationId: '303',
              parent: 'c2',
              thinking: 'xhigh',
              startedAt: Date.now() - 45000,
              since: Date.now() - 45000,
              activity: {
                calls: [{ tool: 'run_command', command: 'npm run verify', since: Date.now() - 12000, lastOutput: 'Running step 3/4' }],
                waiting: 2,
              },
            },
          ] : [],
        },
      };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  server.listen(socketPath);
  servers.set(folderId, { server, socketPath });
}

function stopBotServer(folderId) {
  const entry = servers.get(folderId);
  if (!entry) return;
  servers.delete(folderId);
  try { entry.server.closeAllConnections(); } catch {}
  try { entry.server.close(); } catch {}
  if (fs.existsSync(entry.socketPath)) {
    try { fs.unlinkSync(entry.socketPath); } catch {}
  }
}

function scanBots() {
  if (!fs.existsSync(botsDir)) return;
  const activeNames = new Set(
    fs.readdirSync(botsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/.test(d.name))
      .map((d) => d.name),
  );
  for (const name of activeNames) {
    if (!servers.has(name)) {
      startBotServer(name);
    }
  }
  for (const existing of [...servers.keys()]) {
    if (!activeNames.has(existing)) {
      stopBotServer(existing);
    }
  }
}

scanBots();
const interval = setInterval(scanBots, 180);

function shutdown() {
  clearInterval(interval);
  for (const name of [...servers.keys()]) {
    stopBotServer(name);
  }
  if (fs.existsSync(pidFile)) {
    try {
      if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(pidFile);
      }
    } catch {}
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;

function seedPrimaryBotDatabase(dbPath: string, includeSecretCanaries: boolean, now: number): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(FULL_32_TABLE_SCHEMA_SQL);
    db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?)').run('prompt_version', '0.9.3');
    db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?)').run('look_added', '0.9.3');

    db.prepare('INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)')
      .run(1, null, null, JSON.stringify({ id: 1 }));
    db.prepare('INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)')
      .run(101, 1, 1001, JSON.stringify({ id: 101, owner: { conversationId: 1, taskId: 1001 } }));
    db.prepare('INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)')
      .run(202, 101, 2001, JSON.stringify({ id: 202, owner: { conversationId: 101, taskId: 2001 } }));
    db.prepare('INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)')
      .run(303, 202, 3001, JSON.stringify({ id: 303, owner: { conversationId: 202, taskId: 3001 } }));
    db.prepare('INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)')
      .run(404, 1, 4001, JSON.stringify({ id: 404, owner: { conversationId: 1, taskId: 4001 } }));

    const insertTask = db.prepare(
      'INSERT INTO pi_tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insertTask.run(1001, 1, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 1001, startedAt: now - 300_000, endedAt: now - 200_000 }));
    insertTask.run(1002, 1, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 1002,
      input: {
        child: 'c1',
        conversationId: 101,
        message: '[brief from the main agent; you are child c1]\nAudit cluster topology and gather latency metrics.',
      },
      startedAt: now - 300_000,
      endedAt: now - 200_000,
      state: { status: 'terminal', outcome: { status: 'completed' } },
    }));
    insertTask.run(1003, 1, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 1003,
      input: { child: 'c1', conversationId: 101, message: 'Follow-up check on channel edges.' },
      startedAt: now - 240_000,
      endedAt: now - 200_000,
      state: { status: 'terminal', outcome: { status: 'completed' } },
    }));
    insertTask.run(2001, 101, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 2001, startedAt: now - 180_000, endedAt: now - 120_000 }));
    insertTask.run(2002, 101, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 2002,
      input: {
        child: 'c2',
        conversationId: 202,
        message: '[brief from c1; you are child c2]\nInspect SQLite schema compatibility.',
      },
      startedAt: now - 180_000,
      endedAt: now - 120_000,
      state: { status: 'terminal', outcome: { status: 'failed', error: 'Schema mismatch on table x' } },
    }));
    insertTask.run(3001, 202, 'bot.child-anchor', 'running', 1, 1, JSON.stringify({ id: 3001, startedAt: now - 60_000 }));
    insertTask.run(3002, 303, 'pi.generation', 'running', 1, 1, JSON.stringify({ id: 3002, startedAt: now - 45_000 }));
    insertTask.run(3003, 202, 'bot.child-reporter', 'running', 1, 1, JSON.stringify({
      id: 3003,
      input: {
        child: 'c3',
        conversationId: 303,
        message: '[brief from c2; you are child c3]\nVerify WAL concurrent reader stability.',
      },
      startedAt: now - 60_000,
    }));
    insertTask.run(4001, 1, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 4001, startedAt: now - 500_000, endedAt: now - 480_000 }));
    insertTask.run(4002, 1, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 4002,
      input: { child: 'c4', conversationId: 404, message: '[brief from the main agent; you are child c4]\nStopped background audit.' },
      startedAt: now - 500_000,
      endedAt: now - 480_000,
    }));

    // 写入 bot.children 文档并使用全部 7 类 Chord Delta (r/s/d/a/t/p/m) + 原型污染防护用例
    db.prepare(
      'INSERT INTO pi_documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(7, 'bot.children', 0, 'bot.children', 'conversation', 1, now - 600_000, null, JSON.stringify({ id: 7 }));

    const insertRev = db.prepare(
      'INSERT INTO pi_document_revisions (document_id, seq, kind, version, content) VALUES (?, ?, ?, ?, ?)',
    );
    insertRev.run(7, 1, 'base', 1, JSON.stringify({ next: 1, children: {}, live: {} }));
    insertRev.run(7, 2, 'delta', 1, JSON.stringify([
      ['r', { next: 2, children: {}, live: {}, tags: ['b', 'a', 'c'], banner: 'XXHello' }],
      ['s', ['__proto__', 'polluted'], true],
      ['s', ['constructor', 'prototype', 'polluted'], true],
      ['t', ['banner'], 2],
      ['a', ['banner'], ' World'],
      ['m', ['tags'], [1, 0, 2]],
      ['s', ['children', 'c1'], {
        id: 'c1',
        title: 'root-audit',
        conversationId: 101,
        place: 'discord:#1000001',
        model: 'agy/gemini-4-neon',
        thinking: 'high',
        startedAt: now - 300_000,
        since: now - 300_000,
        reporters: ['1002'],
        reported: [],
      }],
    ]));
    insertRev.run(7, 3, 'delta', 1, JSON.stringify([
      ['p', ['children', 'c1', 'reporters'], 1, 0, ['1003']],
      ['p', ['children', 'c1', 'reported'], 0, 0, [502]],
      ['s', ['children', 'c1', 'endedAt'], now - 200_000],
      ['d', ['children', 'c1', 'since']],
      ['s', ['children', 'c2'], {
        id: 'c2',
        title: 'child-schema-check',
        parent: 'c1',
        conversationId: 202,
        model: 'agy/claude-opus-5-5',
        thinking: 'xhigh',
        startedAt: now - 180_000,
        endedAt: now - 120_000,
        reporters: ['2002'],
        reported: [],
        result: { failed: 'Schema mismatch on table x' },
      }],
      ['s', ['children', 'c3'], {
        id: 'c3',
        title: 'active-grandchild',
        parent: 'c2',
        conversationId: 303,
        model: 'agy/gemini-4-neon',
        thinking: 'xhigh',
        startedAt: now - 60_000,
        since: now - 60_000,
        reporters: ['3003'],
        reported: [],
      }],
      ['s', ['children', 'c4'], {
        id: 'c4',
        title: 'stopped-job',
        conversationId: 404,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'medium',
        startedAt: now - 500_000,
        stoppedAt: now - 480_000,
        reporters: ['4002'],
        reported: [],
      }],
    ]));

    const insertEntry = db.prepare(
      'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
    );
    const toolSecretTail = includeSecretCanaries
      ? `\nLeaked token ${FIXTURE_CANARY_SECRETS.openAiLikeToken} and ${FIXTURE_CANARY_SECRETS.bearerLikeToken}`
      : '';

    // Page #1 entries (conversation 1)
    insertEntry.run(1, 1, null, 1, JSON.stringify({
      id: 1,
      conversationId: 1,
      kind: 'pi.system',
      model: [{ role: 'system', content: 'System prompt for alpha-bot fixture.', timestamp: now - 400_000 }],
    }));
    insertEntry.run(2, 1, null, 2, JSON.stringify({
      id: 2,
      conversationId: 1,
      kind: 'bot.wake',
      data: { reason: 'mention', place: 'discord:#1000001' },
      model: [{ role: 'user', content: '@alpha-bot please check system health', timestamp: now - 390_000 }],
    }));
    insertEntry.run(3, 1, null, 3, JSON.stringify({
      id: 3,
      conversationId: 1,
      kind: 'pi.assistant',
      model: [{
        role: 'assistant',
        provider: 'agy',
        model: 'gemini-4-neon',
        thinkingLevel: 'high',
        stopReason: 'toolUse',
        durationMs: 1450,
        timestamp: now - 388_000,
        usage: { input: 2400, cacheRead: 12000, cacheWrite: 600, output: 380, totalTokens: 15380, cost: { total: 0.021 } },
        content: [
          { type: 'thinking', thinking: 'Need to inspect status via both pi-tool and agy native command.' },
          {
            type: 'thinking',
            thinking: `[agy] run_command {"CommandLine":"echo ok","apiKey":"${FIXTURE_CANARY_SECRETS.inlinePassword}"} → completed in 1.25 s\nCommand exited with code 0\nHealth OK${toolSecretTail}`,
          },
          {
            type: 'toolCall',
            id: 'call-pi-1',
            name: 'send',
            arguments: { to: 'discord:#1000001', text: 'Checking cluster now', token: FIXTURE_CANARY_SECRETS.slackLikeToken },
          },
        ],
      }],
    }));
    insertEntry.run(4, 1, null, 4, JSON.stringify({
      id: 4,
      conversationId: 1,
      kind: 'pi.tool-result',
      model: [{
        role: 'toolResult',
        toolCallId: 'call-pi-1',
        toolName: 'send',
        isError: false,
        durationMs: 180,
        timestamp: now - 387_000,
        content: [{ type: 'text', text: `Sent message ok ${includeSecretCanaries ? FIXTURE_CANARY_SECRETS.githubLikeToken : ''}` }],
      }],
    }));

    // Page #2 turn-page entry (pi.reset) + entries
    const handoffText = [
      '[turned the page] A new context starts here. You ended the previous context yourself.',
      'Now: 2026-12-12 20:00:00',
      '',
      '## What you wrote to yourself when you turned the page',
      'Completed phase 1 health verification; ready for phase 2.',
      '',
      '## Full notes (/tmp/fixture/notes.md)',
      '# Alpha Bot Handoff Snapshot',
      '- Page 1 completed with zero regressions.',
    ].join('\n');

    insertEntry.run(5, 1, 5, 5, JSON.stringify({
      id: 5,
      conversationId: 1,
      head: 5,
      kind: 'pi.reset',
      model: [{ role: 'user', content: handoffText, timestamp: now - 100_000 }],
    }));
    insertEntry.run(6, 1, null, 6, JSON.stringify({
      id: 6,
      conversationId: 1,
      kind: 'bot.wake',
      data: { reason: 'timer' },
      model: [{ role: 'user', content: 'Periodic check wake on page 2', timestamp: now - 50_000 }],
    }));
    insertEntry.run(7, 1, null, 7, JSON.stringify({
      id: 7,
      conversationId: 1,
      kind: 'pi.assistant',
      model: [{
        role: 'assistant',
        provider: 'agy',
        model: 'gemini-4-neon',
        thinkingLevel: 'high',
        stopReason: 'stop',
        durationMs: 920,
        timestamp: now - 49_000,
        usage: { input: 1100, cacheRead: 18000, cacheWrite: 0, output: 240, totalTokens: 19340, cost: { total: 0.014 } },
        content: [
          { type: 'thinking', thinking: 'Running failing command check to test error classification.' },
          {
            type: 'thinking',
            thinking: '[agy] run_command {"CommandLine":"false"} → failed in 0.4 s\nCommand exited with code 1\nSimulated diagnostic failure',
          },
          { type: 'text', text: 'Page 2 diagnostic report completed.' },
        ],
      }],
    }));

    // Subagent c1 (conv 101) entries
    insertEntry.run(501, 101, null, 20, JSON.stringify({
      id: 501,
      conversationId: 101,
      kind: 'bot.brief',
      model: [{ role: 'user', content: '[brief from the main agent; you are child c1]\nAudit cluster topology and gather latency metrics.', timestamp: now - 299_000 }],
    }));
    insertEntry.run(502, 101, null, 21, JSON.stringify({
      id: 502,
      conversationId: 101,
      kind: 'pi.assistant',
      model: [{
        role: 'assistant',
        provider: 'agy',
        model: 'gemini-4-neon',
        stopReason: 'stop',
        durationMs: 1100,
        timestamp: now - 205_000,
        usage: { input: 1500, cacheRead: 5000, cacheWrite: 200, output: 300, totalTokens: 7000, cost: { total: 0.011 } },
        content: [
          { type: 'thinking', thinking: 'Analyzing topology graph edges.' },
          { type: 'text', text: 'Topology audit finished: all 2 bots reachable with p95 latency 18ms.' },
        ],
      }],
    }));

    // Subagent c3 (conv 303) entries
    insertEntry.run(601, 303, null, 30, JSON.stringify({
      id: 601,
      conversationId: 303,
      kind: 'bot.brief',
      model: [{ role: 'user', content: '[brief from c2; you are child c3]\nVerify WAL concurrent reader stability.', timestamp: now - 59_000 }],
    }));
    insertEntry.run(602, 303, null, 31, JSON.stringify({
      id: 602,
      conversationId: 303,
      kind: 'pi.assistant',
      model: [{
        role: 'assistant',
        provider: 'agy',
        model: 'gemini-4-neon',
        stopReason: 'toolUse',
        durationMs: 700,
        timestamp: now - 30_000,
        usage: { input: 900, cacheRead: 3100, cacheWrite: 100, output: 180, totalTokens: 4280, cost: { total: 0.008 } },
        content: [
          { type: 'thinking', thinking: '[agy] read_file {"Path":"notes.md"} → completed in 0.1 s\nRead ok' },
          { type: 'text', text: 'Checking WAL read frames now.' },
        ],
      }],
    }));

    // pi_submissions 全部 5 态样本
    const insertSub = db.prepare(
      'INSERT INTO pi_submissions (id, conversation_id, request_id, status, record) VALUES (?, ?, ?, ?, ?)',
    );
    insertSub.run(11, 1, 'mention:1', 'done', JSON.stringify({ id: 11, conversationId: 1, type: 'input', status: 'done', entry: 2, answer: 3 }));
    insertSub.run(12, 1, 'timer:2', 'placed', JSON.stringify({ id: 12, conversationId: 1, type: 'input', status: 'placed', entry: 6 }));
    insertSub.run(13, 1, 'queued:3', 'queued', JSON.stringify({ id: 13, conversationId: 1, type: 'input', status: 'queued' }));
    insertSub.run(14, 1, 'abort:4', 'unanswered', JSON.stringify({ id: 14, conversationId: 1, type: 'input', status: 'unanswered', reason: 'aborted' }));
    insertSub.run(15, 1, 'err:5', 'unanswered', JSON.stringify({ id: 15, conversationId: 1, type: 'input', status: 'unanswered', reason: 'model_error', detail: 'Upstream 503' }));

    // gw_spans 包含主会话与子 Agent c3 关联 Trace
    const insertSpan = db.prepare(
      'INSERT INTO gw_spans (span_id, trace_id, parent_id, name, start_at, end_at, status, error, attributes, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertSpan.run('sp-wake-1', 'trace-main-1', null, 'wake', now - 390_000, now - 389_500, 'ok', null, JSON.stringify({ reason: 'mention', place: 'discord:#1000001', submission: '11' }), JSON.stringify([{ trace_id: 'trace-run-1', span_id: 'sp-sub-1' }]));
    insertSpan.run('sp-sub-1', 'trace-run-1', null, 'pi.durable.submit', now - 389_400, now - 386_000, 'ok', null, JSON.stringify({ 'conversation.id': 1, 'submission.type': 'input' }), '[]');
    insertSpan.run('sp-ai-1', 'trace-run-1', 'sp-sub-1', 'pi.ai.request', now - 389_000, now - 387_500, 'ok', null, JSON.stringify({ provider: 'agy', model: 'gemini-4-neon', 'usage.input': 2400, 'usage.cache_read': 12000, 'usage.output': 380, 'cost.total': 0.021 }), '[]');

    insertSpan.run('sp-c3-sub', 'trace-c3-1', null, 'pi.durable.submit', now - 58_000, now - 25_000, 'ok', null, JSON.stringify({ 'conversation.id': 303, 'submission.type': 'input' }), '[]');
    insertSpan.run('sp-c3-tool', 'trace-c3-1', 'sp-c3-sub', 'agy.tool', now - 40_000, now - 39_500, 'ok', null, JSON.stringify({ 'tool.name': 'read_file', 'tool.status': 'completed' }), '[]');

    // Channel places, people, events, timers, routines, wakes
    db.prepare('INSERT INTO gw_places (address, channel, name, kind, updated_at, description) VALUES (?, ?, ?, ?, ?, ?)')
      .run('discord:#1000001', 'discord', '#dev-collab', 'channel', now - 10_000, 'Integration test channel');
    db.prepare('INSERT INTO gw_people (address, channel, name, real_name, updated_at, bot) VALUES (?, ?, ?, ?, ?, ?)')
      .run('discord:@bot-beta-bot', 'discord', 'beta-bot', 'Beta Bot', now - 10_000, 1);
    db.prepare(
      'INSERT INTO gw_events (channel, kind, at, place, message, person, from_me, mentions_me, text, raw, wake) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'discord',
      'message',
      now - 15_000,
      'discord:#1000001',
      'discord:#1000001/m1',
      'discord:@bot-beta-bot',
      0,
      1,
      '[DISPATCH] @alpha-bot please verify build',
      JSON.stringify({
        id: 'm1',
        authorization: FIXTURE_CANARY_SECRETS.bearerLikeToken,
        privateKey: FIXTURE_CANARY_SECRETS.pemBlock,
      }),
      'mention',
    );

    db.prepare('INSERT INTO bot_timers (due_at, note, state, set_by, created_at, source) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now + 60_000, 'Check beta-bot report', 'pending', 'agent', now - 20_000, 'beta-bot');
    db.prepare('INSERT INTO bot_routines (name, every_ms, note, timeout_ms, created_at, next_at, failing) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('health-check', 300_000, 'Verify service health', 60_000, now - 500_000, now + 120_000, 0);
    db.prepare('INSERT INTO bot_routine_runs (routine, started_at, ended_at, result, exit_code, output) VALUES (?, ?, ?, ?, ?, ?)')
      .run('health-check', now - 180_000, now - 179_000, 'exit', 0, 'OK');
    db.prepare('INSERT INTO bot_wakes (id, at, reason, place, text, submission) VALUES (?, ?, ?, ?, ?, ?)')
      .run('w1', now - 390_000, 'mention', 'discord:#1000001', '@alpha-bot please check system health', '11');
  } finally {
    db.close();
  }
}

function seedSecondaryBotDatabase(dbPath: string, now: number): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(FULL_32_TABLE_SCHEMA_SQL);
    db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?)').run('prompt_version', '0.9.3');
    db.prepare('INSERT INTO gw_places (address, channel, name, kind, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('discord:#1000001', 'discord', '#dev-collab', 'channel', now - 12_000);
  } finally {
    db.close();
  }
}

async function waitForGatewayAndBots(potsHome: string, expectedFolders: readonly string[]): Promise<number> {
  const deadline = Date.now() + 10_000;
  let pid: number | undefined;
  while (Date.now() < deadline) {
    const gw = inspectGatewayProcess(potsHome);
    if (gw.running && gw.pid !== undefined) {
      pid = gw.pid;
      let allReady = true;
      for (const folder of expectedFolders) {
        const sock = resolveControlSocketPath(path.join(potsHome, 'bots', folder));
        const status = await probeControlSocketGet<LiveControlStatus>(sock, '/status', 500);
        if (!status) {
          allReady = false;
          break;
        }
      }
      if (allReady) {
        return pid;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`夹具 Gateway 未在超时内就绪 (pid=${String(pid)})`);
}

export async function createPotsFixture(options?: PotsFixtureOptions): Promise<PotsFixtureHandle> {
  const prefix = options?.prefix ?? 'pots-ui-fixture-';
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const potsHome = options?.deepPath
    ? path.join(
        rootDir,
        'nested-segment-alpha-0123456789',
        'nested-segment-beta-0123456789',
        'nested-segment-gamma-0123456789',
        'pots-home',
      )
    : path.join(rootDir, 'pots-home');
  const userDataDir = path.join(rootDir, 'user-data');
  const now = Date.now();

  fs.mkdirSync(path.join(potsHome, 'bots', 'alpha-bot', 'memory'), { recursive: true });
  fs.mkdirSync(path.join(potsHome, 'bots', 'beta-bot', 'memory'), { recursive: true });
  fs.mkdirSync(path.join(potsHome, 'secrets'), { recursive: true });
  fs.mkdirSync(path.join(potsHome, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(potsHome, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(potsHome, 'logs'), { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  fs.writeFileSync(path.join(potsHome, 'package.json'), JSON.stringify({ name: 'fixture-pots', version: '0.9.3' }), 'utf8');
  fs.writeFileSync(path.join(potsHome, 'settings.json'), JSON.stringify({ pagePort: 18149 }), 'utf8');
  fs.writeFileSync(
    path.join(potsHome, 'memory', 'MEMORY.md'),
    '- [Fixture Owner](owner.md) — Shared memory entry for integration test.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(potsHome, 'secrets', 'discord-alpha.env'),
    `DISCORD_TOKEN=${FIXTURE_CANARY_SECRETS.secretFileContent}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(potsHome, 'secrets', 'vnc.env'),
    `VNC_PASS=${FIXTURE_CANARY_SECRETS.secretFileContent}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );

  const primaryBotDir = path.join(potsHome, 'bots', 'alpha-bot');
  const secondaryBotDir = path.join(potsHome, 'bots', 'beta-bot');
  const includeCanaries = options?.includeSecretCanaries ?? true;

  const alphaBotJson: Record<string, unknown> = {
    name: 'alpha-bot',
    model: 'agy/gemini-4-neon',
    thinking: 'high',
    judge: 'google-decisions/gemini-decision-1',
    channels: [
      { id: 'terminal', type: 'terminal' },
      {
        id: 'discord',
        type: 'discord',
        secrets: 'discord-alpha.env',
        wakeFrom: ['discord:#1000001'],
        ...(includeCanaries
          ? {
              webhook_secret: FIXTURE_CANARY_SECRETS.inlinePassword,
              api_key: FIXTURE_CANARY_SECRETS.openAiLikeToken,
            }
          : {}),
      },
    ],
    vnc: {
      port: 5901,
      passwordFile: 'vnc.env',
    },
    settings: {
      maxChildren: 20,
      autoMemory: true,
    },
  };

  fs.writeFileSync(path.join(primaryBotDir, 'bot.json'), `${JSON.stringify(alphaBotJson, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(primaryBotDir, 'AGENTS.md'), '# alpha-bot\nPrimary fixture bot.\n', 'utf8');
  fs.writeFileSync(path.join(primaryBotDir, 'responsibilities.md'), 'Handle integration verification.\n', 'utf8');
  fs.writeFileSync(path.join(primaryBotDir, 'notes.md'), '# Live Notes\nActive working context on page 2.\n', 'utf8');
  fs.writeFileSync(
    path.join(primaryBotDir, 'memory', 'MEMORY.md'),
    '- [Runbook](runbook.md) — Keep read-only SQLite snapshots brief (expires: 2027-01-01).\n',
    'utf8',
  );

  const betaBotJson = {
    name: 'beta-bot',
    model: 'agy/claude-opus-5-5',
    thinking: 'medium',
    judge: 'off',
    channels: [
      { id: 'discord', type: 'discord', secrets: 'missing-beta.env', wakeFrom: ['discord:#1000001'] },
    ],
  };
  fs.writeFileSync(path.join(secondaryBotDir, 'bot.json'), `${JSON.stringify(betaBotJson, null, 2)}\n`, 'utf8');

  for (const extraFolder of options?.extraBotFolders ?? []) {
    const dir = path.join(potsHome, 'bots', extraFolder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ name: extraFolder, model: 'agy/gemini-4-hydrogen', thinking: 'low', judge: 'off', channels: [] }, null, 2),
      'utf8',
    );
  }

  const primaryDbPath = path.join(primaryBotDir, 'bot.sqlite');
  seedPrimaryBotDatabase(primaryDbPath, includeCanaries, now);
  seedSecondaryBotDatabase(path.join(secondaryBotDir, 'bot.sqlite'), now);

  // 写入与真实 pi-durable-bot 同构的 bin/pots 与 bin/pots.js
  const gatewayJsPath = path.join(potsHome, 'bin', 'pots.js');
  const gatewayShimPath = path.join(potsHome, 'bin', 'pots');
  fs.writeFileSync(gatewayJsPath, FIXTURE_GATEWAY_SCRIPT, 'utf8');
  fs.writeFileSync(
    gatewayShimPath,
    `#!/bin/sh\nexec "${process.execPath}" "${gatewayJsPath}" "$@"\n`,
    { encoding: 'utf8', mode: 0o755 },
  );

  let spawnedChild: ChildProcess | undefined;
  const expectedFolders = ['alpha-bot', 'beta-bot', ...(options?.extraBotFolders ?? [])];

  const startGateway = async (): Promise<number> => {
    const logFd = fs.openSync(path.join(potsHome, 'logs', 'gateway.log'), 'a');
    try {
      spawnedChild = spawn(process.execPath, [gatewayJsPath, 'start'], {
        cwd: potsHome,
        env: { ...process.env, POTS_HOME: potsHome },
        detached: true,
        stdio: ['ignore', logFd, logFd],
      });
      spawnedChild.unref();
    } finally {
      fs.closeSync(logFd);
    }
    return waitForGatewayAndBots(potsHome, expectedFolders);
  };

  const stopGateway = async (): Promise<void> => {
    const gw = inspectGatewayProcess(potsHome);
    const pids = new Set<number>();
    if (gw.pid !== undefined) pids.add(gw.pid);
    if (spawnedChild?.pid !== undefined) pids.add(spawnedChild.pid);

    for (const pid of pids) {
      if (isProcessAlive(pid)) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // 忽略已退出进程
        }
      }
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if ([...pids].every((pid) => !isProcessAlive(pid))) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    for (const folder of expectedFolders) {
      const sock = resolveControlSocketPath(path.join(potsHome, 'bots', folder));
      if (fs.existsSync(sock)) {
        try { fs.unlinkSync(sock); } catch {}
      }
    }
  };

  let gatewayPid: number | undefined;
  if (options?.withGateway) {
    gatewayPid = await startGateway();
  }

  return {
    rootDir,
    potsHome,
    userDataDir,
    primaryBotDir,
    primaryDbPath,
    secondaryBotDir,
    ...(gatewayPid !== undefined ? { gatewayPid } : {}),
    startGateway,
    stopGateway,
    cleanup: async () => {
      await stopGateway();
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

export interface ShowcaseClusterFixtureHandle {
  readonly rootDir: string;
  readonly virtualHomeDir: string;
  readonly primaryPotsHome: string;
  readonly secondaryPotsHome: string;
  readonly potsHomes: readonly string[];
  readonly hostAliases: readonly string[];
  readonly userDataDir: string;
  readonly coordinatorDbPath: string;
  cleanup(): Promise<void>;
}

const SHOWCASE_GATEWAY_SCRIPT = String.raw`
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const potsHome = process.env.POTS_HOME || process.cwd();
if (process.argv[2] !== 'start') process.exit(0);

const pidFile = path.join(potsHome, 'gateway.pid');
const botsDir = path.join(potsHome, 'bots');
fs.writeFileSync(pidFile, String(process.pid), 'utf8');

const servers = new Map();
const startedEpoch = Date.now();

function resolveSocketPath(botDir) {
  const hash = crypto.createHash('sha256').update(botDir).digest('hex').slice(0, 16);
  const direct = path.join(botDir, 'control.sock');
  return Buffer.byteLength(direct) < 100 ? direct : path.join(os.tmpdir(), 'pots-' + hash + '.sock');
}

function startBotServer(folderId) {
  const botDir = path.join(botsDir, folderId);
  const socketPath = resolveSocketPath(botDir);
  if (fs.existsSync(socketPath)) {
    try { fs.unlinkSync(socketPath); } catch {}
  }
  const server = http.createServer((req, res) => {
    let def = {};
    try { def = JSON.parse(fs.readFileSync(path.join(botDir, 'bot.json'), 'utf8')); } catch {}
    let payload = { ok: false, error: 'not found' };
    if (req.method === 'GET' && req.url === '/status') {
      const channels = Array.isArray(def.channels)
        ? def.channels.map((ch) => ({ id: ch.id, me: ch.type + ':@bot-' + folderId }))
        : [];
      payload = {
        ok: true,
        result: {
          id: folderId,
          version: '0.9.4',
          name: def.name || folderId,
          model: def.model || 'agy/gemini-4-neon',
          judge: def.judge || 'off',
          busy: folderId === 'coordinator' || folderId === 'backend-worker',
          children: folderId === 'coordinator' ? 2 : 0,
          channels,
        },
      };
    } else if (req.method === 'GET' && req.url === '/context') {
      payload = {
        ok: true,
        result: {
          used: folderId === 'coordinator' ? 186000 : 42000,
          window: 1048576,
          compactAt: 983040,
          cache: {
            requests: 12,
            input: 320000,
            cacheRead: 272000,
            cost: 0,
            missed: 1,
            missedCost: 0,
          },
        },
      };
    } else if (req.method === 'GET' && req.url === '/children') {
      const children = folderId === 'coordinator' ? [
        {
          id: 'sc-active-followup',
          title: 'active-followup-runner',
          conversationId: 101,
          thinking: 'xhigh',
          startedAt: startedEpoch - 180000,
          endedAt: startedEpoch - 90000,
          since: startedEpoch - 25000,
          waitingMessages: 1,
          activity: {
            calls: [
              {
                id: 'call-outer',
                name: 'codemode',
                preview: 'verify cluster state',
                since: startedEpoch - 12000,
                output: { line: 'outer script executing', at: startedEpoch - 4000 },
                inner: {
                  calls: [
                    {
                      id: 'call-inner',
                      name: 'bash',
                      preview: 'npm run test:integration',
                      since: startedEpoch - 8000,
                      output: { line: 'PASS 16/16 checks', at: startedEpoch - 2000 },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          id: 'sc-waiting-child',
          title: 'waiting-for-siblings',
          parent: 'sc-active-followup',
          conversationId: 102,
          thinking: 'high',
          startedAt: startedEpoch - 50000,
          since: startedEpoch - 50000,
          activity: {
            waiting: { children: ['sc-grandchild-done'], any: false, until: startedEpoch + 60000 },
          },
        },
        {
          id: 'sc-grandchild-done',
          title: 'completed-grandchild',
          parent: 'sc-waiting-child',
          conversationId: 103,
          thinking: 'medium',
          startedAt: startedEpoch - 400000,
          endedAt: startedEpoch - 350000,
        },
        {
          id: 'sc-failed-child',
          title: 'failed-migration-check',
          conversationId: 104,
          thinking: 'high',
          startedAt: startedEpoch - 600000,
          endedAt: startedEpoch - 580000,
          failed: 'Migration checksum mismatch',
        },
        {
          id: 'sc-aborted-child',
          title: 'aborted-probe',
          conversationId: 105,
          thinking: 'medium',
          startedAt: startedEpoch - 700000,
          endedAt: startedEpoch - 690000,
        },
        {
          id: 'sc-stopped-child',
          title: 'stopped-watcher',
          conversationId: 106,
          thinking: 'low',
          startedAt: startedEpoch - 800000,
          stoppedAt: startedEpoch - 790000,
        },
      ] : [];
      payload = { ok: true, result: { children } };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  server.listen(socketPath);
  servers.set(folderId, { server, socketPath });
}

function scanBots() {
  if (!fs.existsSync(botsDir)) return;
  const activeNames = new Set(
    fs.readdirSync(botsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/.test(d.name))
      .map((d) => d.name),
  );
  for (const name of activeNames) {
    if (!servers.has(name)) startBotServer(name);
  }
}

scanBots();
const interval = setInterval(scanBots, 250);
function shutdown() {
  clearInterval(interval);
  for (const [, entry] of servers) {
    try { entry.server.closeAllConnections(); } catch {}
    try { entry.server.close(); } catch {}
    if (fs.existsSync(entry.socketPath)) {
      try { fs.unlinkSync(entry.socketPath); } catch {}
    }
  }
  if (fs.existsSync(pidFile)) {
    try {
      if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(pidFile);
    } catch {}
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;

function seedCoordinatorShowcaseDb(dbPath: string, now: number): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(FULL_32_TABLE_SCHEMA_SQL);
    db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?)').run('prompt_version', '0.9.4');

    const insertConv = db.prepare(
      'INSERT INTO pi_conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, ?, ?, ?)',
    );
    insertConv.run(1, null, null, JSON.stringify({ id: 1 }));
    insertConv.run(101, 1, 1001, JSON.stringify({ id: 101 }));
    insertConv.run(102, 101, 1002, JSON.stringify({ id: 102 }));
    insertConv.run(103, 102, 1003, JSON.stringify({ id: 103 }));
    insertConv.run(104, 1, 1004, JSON.stringify({ id: 104 }));
    insertConv.run(105, 1, 1005, JSON.stringify({ id: 105 }));
    insertConv.run(106, 1, 1006, JSON.stringify({ id: 106 }));

    const insertTask = db.prepare(
      'INSERT INTO pi_tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insertTask.run(1001, 1, 'bot.child-anchor', 'running', 0, 1, JSON.stringify({ id: 1001, startedAt: now - 180_000 }));
    insertTask.run(1011, 1, 'bot.child-reporter', 'running', 0, 1, JSON.stringify({
      id: 1011,
      input: { child: 'sc-active-followup', conversationId: 101, message: '[brief from main; you are child sc-active-followup]\nRun follow-up verification.' },
      startedAt: now - 25_000,
    }));
    insertTask.run(1012, 101, 'pi.tool', 'running', 0, 1, JSON.stringify({ id: 1012, startedAt: now - 12_000 }));

    insertTask.run(1002, 101, 'bot.child-anchor', 'waiting', 0, 1, JSON.stringify({ id: 1002, startedAt: now - 50_000 }));
    insertTask.run(1021, 101, 'bot.child-reporter', 'waiting', 0, 1, JSON.stringify({
      id: 1021,
      input: { child: 'sc-waiting-child', conversationId: 102, message: 'Await sibling completion.' },
      startedAt: now - 50_000,
    }));

    insertTask.run(1003, 102, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 1003, startedAt: now - 400_000, endedAt: now - 350_000 }));
    insertTask.run(1031, 102, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 1031,
      input: { child: 'sc-grandchild-done', conversationId: 103, message: 'Inspect schema.' },
      startedAt: now - 400_000,
      endedAt: now - 350_000,
      state: { status: 'terminal', outcome: { status: 'completed' } },
    }));

    insertTask.run(1004, 1, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 1004, startedAt: now - 600_000, endedAt: now - 580_000 }));
    insertTask.run(1041, 1, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 1041,
      input: { child: 'sc-failed-child', conversationId: 104, message: 'Check migration.' },
      startedAt: now - 600_000,
      endedAt: now - 580_000,
      state: { status: 'terminal', outcome: { status: 'failed', error: 'Migration checksum mismatch' } },
    }));

    insertTask.run(1005, 1, 'bot.child-anchor', 'terminal', 1, 0, JSON.stringify({ id: 1005, startedAt: now - 700_000, endedAt: now - 690_000 }));
    insertTask.run(1051, 1, 'bot.child-reporter', 'terminal', 1, 0, JSON.stringify({
      id: 1051,
      input: { child: 'sc-aborted-child', conversationId: 105, message: 'Aborted probe.' },
      startedAt: now - 700_000,
      endedAt: now - 690_000,
      state: { status: 'terminal', outcome: { status: 'aborted' } },
    }));

    insertTask.run(1006, 1, 'bot.child-anchor', 'terminal', 0, 0, JSON.stringify({ id: 1006, startedAt: now - 800_000, endedAt: now - 790_000 }));
    insertTask.run(1061, 1, 'bot.child-reporter', 'terminal', 0, 0, JSON.stringify({
      id: 1061,
      input: { child: 'sc-stopped-child', conversationId: 106, message: 'Stopped watcher.' },
      startedAt: now - 800_000,
      endedAt: now - 790_000,
      state: { status: 'terminal', outcome: { status: 'completed' } },
    }));

    // bot.children document with stale since on completed/aborted children to test state machine robustness
    db.prepare(
      'INSERT INTO pi_documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(1, 'bot.children', 0, 'bot.children', 'conversation', 1, now - 900_000, null, JSON.stringify({ id: 1 }));
    db.prepare(
      'INSERT INTO pi_document_revisions (document_id, seq, kind, version, content) VALUES (?, ?, ?, ?, ?)',
    ).run(1, 1, 'base', 1, JSON.stringify({
      next: 7,
      children: {
        'sc-active-followup': {
          id: 'sc-active-followup',
          title: 'active-followup-runner',
          conversationId: 101,
          model: 'agy/gemini-4-neon',
          thinking: 'xhigh',
          startedAt: now - 180_000,
          endedAt: now - 90_000,
          since: now - 25_000,
          reporters: ['1011'],
          reported: [],
        },
        'sc-waiting-child': {
          id: 'sc-waiting-child',
          title: 'waiting-for-siblings',
          parent: 'sc-active-followup',
          conversationId: 102,
          model: 'agy/gemini-4-carbon',
          thinking: 'high',
          startedAt: now - 50_000,
          since: now - 50_000,
          reporters: ['1021'],
          reported: [],
        },
        'sc-grandchild-done': {
          id: 'sc-grandchild-done',
          title: 'completed-grandchild',
          parent: 'sc-waiting-child',
          conversationId: 103,
          model: 'magpie/google/models/gemini-4-hydrogen',
          thinking: 'medium',
          startedAt: now - 400_000,
          since: now - 400_000,
          endedAt: now - 350_000,
          reporters: ['1031'],
          reported: [2003],
        },
        'sc-failed-child': {
          id: 'sc-failed-child',
          title: 'failed-migration-check',
          conversationId: 104,
          model: 'agy/claude-opus-5-5',
          thinking: 'high',
          startedAt: now - 600_000,
          endedAt: now - 580_000,
          reporters: ['1041'],
          reported: [],
          result: { failed: 'Migration checksum mismatch' },
        },
        'sc-aborted-child': {
          id: 'sc-aborted-child',
          title: 'aborted-probe',
          conversationId: 105,
          model: 'agy/gemini-4-neon',
          thinking: 'medium',
          startedAt: now - 700_000,
          since: now - 700_000,
          endedAt: now - 690_000,
          reporters: ['1051'],
          reported: [],
        },
        'sc-stopped-child': {
          id: 'sc-stopped-child',
          title: 'stopped-watcher',
          conversationId: 106,
          model: 'ollama/qwen3:32b',
          thinking: 'low',
          startedAt: now - 800_000,
          stoppedAt: now - 790_000,
          reporters: ['1061'],
          reported: [],
        },
      },
    }));

    // Multi-prefix zero-cost subscription & local models in pi_entries
    const insertEntry = db.prepare(
      'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
    );
    const modelSamples: readonly { readonly id: number; readonly provider: string; readonly model: string; readonly input: number; readonly cacheRead: number; readonly output: number; readonly offsetMs: number }[] = [
      { id: 1, provider: 'agy', model: 'gemini-4-neon', input: 45_000, cacheRead: 220_000, output: 6_200, offsetMs: 10 * 60_000 },
      { id: 2, provider: 'agy', model: 'gemini-4-carbon', input: 32_000, cacheRead: 160_000, output: 4_800, offsetMs: 45 * 60_000 },
      { id: 3, provider: 'magpie/google/models', model: 'gemini-4-hydrogen', input: 18_000, cacheRead: 90_000, output: 2_500, offsetMs: 2 * 3_600_000 },
      { id: 4, provider: 'agy', model: 'claude-opus-5-5', input: 24_000, cacheRead: 110_000, output: 3_400, offsetMs: 4 * 3_600_000 },
      { id: 5, provider: 'google-decisions', model: 'gemini-decision-1', input: 120_000, cacheRead: 0, output: 0, offsetMs: 5 * 3_600_000 },
      { id: 6, provider: 'ollama', model: 'qwen3:32b', input: 60_000, cacheRead: 0, output: 8_000, offsetMs: 6 * 3_600_000 },
    ];
    for (const s of modelSamples) {
      insertEntry.run(s.id, 1, null, s.id, JSON.stringify({
        id: s.id,
        conversationId: 1,
        kind: 'pi.assistant',
        model: [{
          role: 'assistant',
          provider: s.provider,
          model: s.model,
          stopReason: 'stop',
          timestamp: now - s.offsetMs,
          usage: {
            input: s.input,
            cacheRead: s.cacheRead,
            cacheWrite: 0,
            output: s.output,
            totalTokens: s.input + s.cacheRead + s.output,
            cost: { total: 0 },
          },
          content: [{ type: 'text', text: `Showcase response from ${s.provider}/${s.model}` }],
        }],
      }));
    }
    insertEntry.run(2003, 103, null, 20, JSON.stringify({
      id: 2003,
      conversationId: 103,
      kind: 'pi.assistant',
      model: [{
        role: 'assistant',
        provider: 'magpie/google/models',
        model: 'gemini-4-hydrogen',
        stopReason: 'stop',
        timestamp: now - 355_000,
        usage: { input: 6000, cacheRead: 12000, cacheWrite: 0, output: 900, totalTokens: 18900, cost: { total: 0 } },
        content: [{ type: 'text', text: 'Grandchild schema audit completed.' }],
      }],
    }));

    // 36 distinct 7-day gw_spans traces (2 pages at pageSize=20)
    const insertSpan = db.prepare(
      'INSERT INTO gw_spans (span_id, trace_id, parent_id, name, start_at, end_at, status, error, attributes, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const reasons = ['mention', 'timer', 'judge_no', 'submit'] as const;
    for (let i = 1; i <= 36; i += 1) {
      const traceId = `tr-showcase-${String(i).padStart(3, '0')}`;
      const reason = reasons[(i - 1) % reasons.length];
      const isErr = i % 7 === 0;
      const startAt = now - i * 3_600_000;
      if (reason === 'submit') {
        insertSpan.run(`sp-${i}-root`, traceId, null, 'pi.durable.submit', startAt, startAt + 1500, isErr ? 'error' : 'ok', isErr ? 'Simulated submit failure' : null, JSON.stringify({ 'conversation.id': 1, 'submission.type': 'input' }), '[]');
      } else {
        insertSpan.run(`sp-${i}-root`, traceId, null, 'wake', startAt, startAt + 2000, isErr ? 'error' : 'ok', isErr ? `Simulated ${reason} failure` : null, JSON.stringify({ reason, place: 'discord:#2000001' }), '[]');
      }
      insertSpan.run(`sp-${i}-ai`, traceId, `sp-${i}-root`, 'pi.ai.request', startAt + 100, startAt + 1200, isErr ? 'error' : 'ok', null, JSON.stringify({
        provider: 'agy',
        model: i % 2 === 0 ? 'gemini-4-neon' : 'gemini-4-carbon',
        'usage.input': 10_000,
        'usage.cache_read': 40_000,
        'usage.output': 1_200,
        'cost.total': 0,
      }), '[]');
    }

    // 4 recency tiers of external channels + cross-bot mentions
    const insertPlace = db.prepare(
      'INSERT INTO gw_places (address, channel, name, kind, updated_at, description) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertPlace.run('discord:#2000001', 'discord', '#eng-dispatch', 'channel', now - 4 * 60_000, 'Active engineering channel');
    insertPlace.run('slack:#C200002', 'slack', '#ops-alerts', 'channel', now - 3 * 3_600_000, 'Recent alerts channel');
    insertPlace.run('telegram:-1002003', 'telegram', 'Release Sync', 'group', now - 2 * 86_400_000, 'Dormant release group');
    insertPlace.run('email:triage@example.com', 'email', 'triage@example.com', 'dm', now - 10 * 86_400_000, 'Idle mailbox');

    const insertPerson = db.prepare(
      'INSERT INTO gw_people (address, channel, name, real_name, updated_at, bot) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertPerson.run('discord:@bot-architect', 'discord', 'architect', 'Architect Bot', now - 4 * 60_000, 1);
    insertPerson.run('discord:@bot-backend-worker', 'discord', 'backend-worker', 'Backend Worker', now - 3 * 3_600_000, 1);
    insertPerson.run('discord:@bot-qa-runner', 'discord', 'qa-runner', 'QA Runner', now - 2 * 86_400_000, 1);

    const insertMsg = db.prepare(
      'INSERT INTO gw_messages (address, channel, place, person, from_me, mentions_me, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertMsg.run('discord:#2000001/m1', 'discord', 'discord:#2000001', 'discord:@bot-architect', 0, 1, '[DISPATCH] @coordinator sync release status', now - 4 * 60_000);
    insertMsg.run('discord:#2000001/m2', 'discord', 'discord:#2000001', 'discord:@bot-backend-worker', 0, 1, '[DONE] @coordinator backend migration finished', now - 22 * 60_000);
    insertMsg.run('slack:#C200002/m1', 'slack', 'slack:#C200002', 'slack:@user-1', 0, 1, 'Latency check passed', now - 3 * 3_600_000);
    insertMsg.run('telegram:-1002003/m1', 'telegram', 'telegram:-1002003', 'telegram:@user-2', 0, 0, 'Weekly sync notes', now - 2 * 86_400_000);

    const insertEvt = db.prepare(
      'INSERT INTO gw_events (channel, kind, at, place, message, person, from_me, mentions_me, text, raw, wake) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertEvt.run('discord', 'message', now - 4 * 60_000, 'discord:#2000001', 'discord:#2000001/m1', 'discord:@bot-architect', 0, 1, '[DISPATCH] @coordinator sync release status', '{}', 'mention');
    insertEvt.run('discord', 'message', now - 3 * 3_600_000, 'discord:#2000001', 'discord:#2000001/m2', 'discord:@bot-backend-worker', 0, 1, '[DONE] @coordinator backend migration finished', '{}', 'mention');
    insertEvt.run('discord', 'message', now - 2 * 86_400_000, 'discord:#2000001', 'discord:#2000001/m3', 'discord:@bot-qa-runner', 0, 1, '[PASS] @coordinator previous run passed', '{}', 'mention');
    insertEvt.run('slack', 'message', now - 3 * 3_600_000, 'slack:#C200002', 'slack:#C200002/m1', 'slack:@user-1', 0, 1, 'Latency check passed', '{}', 'relevant');
    insertEvt.run('telegram', 'message', now - 2 * 86_400_000, 'telegram:-1002003', 'telegram:-1002003/m1', 'telegram:@user-2', 0, 0, 'Weekly sync notes', '{}', 'log');

    db.prepare('INSERT INTO bot_timers (due_at, note, state, set_by, created_at, source) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now + 180_000, 'Check ops-agent rollout', 'pending', 'agent', now - 15 * 60_000, 'ops-agent');
  } finally {
    db.close();
  }
}

export async function createShowcaseClusterFixture(options?: {
  readonly prefix?: string;
  readonly withGateway?: boolean;
  readonly hostAliases?: readonly string[];
}): Promise<ShowcaseClusterFixtureHandle> {
  const prefix = options?.prefix ?? 'pots-ui-showcase-';
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const virtualHomeDir = path.join(rootDir, 'home');
  const primaryPotsHome = path.join(virtualHomeDir, '.pots');
  const secondaryPotsHome = path.join(virtualHomeDir, '.pots-edge');
  const hostAliases = options?.hostAliases ?? ['studio-alpha', 'edge-beta'];
  const userDataDir = path.join(rootDir, 'user-data');
  const now = Date.now();

  fs.mkdirSync(virtualHomeDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const primaryBots: readonly { readonly id: string; readonly model: string; readonly channels: readonly Record<string, unknown>[]; readonly hasError?: boolean }[] = [
    {
      id: 'coordinator',
      model: 'agy/gemini-4-neon',
      channels: [
        { id: 'discord', type: 'discord', wakeFrom: ['discord:#2000001'] },
        { id: 'slack', type: 'slack', wakeFrom: ['slack:#C200002'] },
        { id: 'telegram', type: 'telegram', wakeFrom: ['telegram:-1002003'] },
        { id: 'email', type: 'email', wakeFrom: ['email:triage@example.com'] },
      ],
    },
    {
      id: 'architect',
      model: 'agy/gemini-4-carbon',
      channels: [{ id: 'discord', type: 'discord', wakeFrom: ['discord:#2000001'] }],
    },
    {
      id: 'backend-worker',
      model: 'agy/gemini-4-neon',
      channels: [{ id: 'discord', type: 'discord', wakeFrom: ['discord:#2000001'] }],
    },
    {
      id: 'ui-builder',
      model: 'agy/claude-opus-5-5',
      channels: [{ id: 'discord', type: 'discord', wakeFrom: ['discord:#2000001'] }],
    },
    {
      id: 'qa-runner',
      model: 'magpie/google/models/gemini-4-hydrogen',
      channels: [{ id: 'discord', type: 'discord', wakeFrom: ['discord:#2000001'] }],
    },
  ];

  const secondaryBots: readonly { readonly id: string; readonly model: string; readonly channels: readonly Record<string, unknown>[]; readonly hasError?: boolean }[] = [
    {
      id: 'ops-agent',
      model: 'agy/gemini-4-hydrogen',
      channels: [{ id: 'slack', type: 'slack', wakeFrom: ['slack:#C200002'] }],
    },
    {
      id: 'mail-triage',
      model: 'ollama/qwen3:32b',
      channels: [{ id: 'email', type: 'email', wakeFrom: ['email:triage@example.com'] }],
    },
    {
      id: 'alert-watcher',
      model: 'agy/gemini-4-neon',
      channels: [{ id: 'slack', type: 'slack', wakeFrom: ['slack:#C200002'] }],
      hasError: true,
    },
  ];

  const setupHome = (
    potsHome: string,
    bots: readonly { readonly id: string; readonly model: string; readonly channels: readonly Record<string, unknown>[]; readonly hasError?: boolean }[],
  ): void => {
    fs.mkdirSync(path.join(potsHome, 'bots'), { recursive: true });
    fs.mkdirSync(path.join(potsHome, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(potsHome, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(potsHome, 'secrets'), { recursive: true });
    fs.writeFileSync(path.join(potsHome, 'package.json'), JSON.stringify({ name: 'fixture-pots', version: '0.9.4' }), 'utf8');
    const gwJs = path.join(potsHome, 'bin', 'pots.js');
    fs.writeFileSync(gwJs, SHOWCASE_GATEWAY_SCRIPT, 'utf8');
    fs.writeFileSync(path.join(potsHome, 'bin', 'pots'), `#!/bin/sh\nexec "${process.execPath}" "${gwJs}" "$@"\n`, { encoding: 'utf8', mode: 0o755 });

    for (const bot of bots) {
      const botDir = path.join(potsHome, 'bots', bot.id);
      fs.mkdirSync(botDir, { recursive: true });
      fs.writeFileSync(
        path.join(botDir, 'bot.json'),
        JSON.stringify({ name: bot.id, model: bot.model, thinking: 'high', judge: 'off', channels: bot.channels }, null, 2),
        'utf8',
      );
      if (bot.hasError) {
        fs.writeFileSync(path.join(botDir, 'bot.json.error'), 'Simulated config validation error', 'utf8');
      }
      const dbPath = path.join(botDir, 'bot.sqlite');
      if (bot.id === 'coordinator') {
        seedCoordinatorShowcaseDb(dbPath, now);
      } else {
        const db = new DatabaseSync(dbPath);
        try {
          db.exec(FULL_32_TABLE_SCHEMA_SQL);
          db.prepare('INSERT INTO bot_state (key, value) VALUES (?, ?)').run('prompt_version', '0.9.4');
          db.prepare('INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)').run(
            1,
            1,
            null,
            1,
            JSON.stringify({
              id: 1,
              conversationId: 1,
              kind: 'pi.assistant',
              model: [{
                role: 'assistant',
                provider: bot.model.split('/')[0],
                model: bot.model.split('/').slice(1).join('/'),
                stopReason: 'stop',
                timestamp: now - 30 * 60_000,
                usage: { input: 5000, cacheRead: 15000, cacheWrite: 0, output: 600, totalTokens: 20600, cost: { total: 0 } },
                content: [{ type: 'text', text: `Ready (${bot.id})` }],
              }],
            }),
          );
        } finally {
          db.close();
        }
      }
    }
  };

  setupHome(primaryPotsHome, primaryBots);
  setupHome(secondaryPotsHome, secondaryBots);

  const spawned: ChildProcess[] = [];
  if (options?.withGateway) {
    const logFd = fs.openSync(path.join(primaryPotsHome, 'logs', 'gateway.log'), 'a');
    try {
      const child = spawn(process.execPath, [path.join(primaryPotsHome, 'bin', 'pots.js'), 'start'], {
        cwd: primaryPotsHome,
        env: { ...process.env, POTS_HOME: primaryPotsHome },
        detached: true,
        stdio: ['ignore', logFd, logFd],
      });
      child.unref();
      spawned.push(child);
    } finally {
      fs.closeSync(logFd);
    }
    await waitForGatewayAndBots(primaryPotsHome, primaryBots.map((b) => b.id));
  }

  return {
    rootDir,
    virtualHomeDir,
    primaryPotsHome,
    secondaryPotsHome,
    potsHomes: [primaryPotsHome, secondaryPotsHome],
    hostAliases,
    userDataDir,
    coordinatorDbPath: path.join(primaryPotsHome, 'bots', 'coordinator', 'bot.sqlite'),
    cleanup: async () => {
      for (const child of spawned) {
        if (child.pid && isProcessAlive(child.pid)) {
          try { process.kill(child.pid, 'SIGTERM'); } catch {}
        }
      }
      const gw = inspectGatewayProcess(primaryPotsHome);
      if (gw.pid && isProcessAlive(gw.pid)) {
        try { process.kill(gw.pid, 'SIGTERM'); } catch {}
      }
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const alive = spawned.some((c) => c.pid !== undefined && isProcessAlive(c.pid));
        if (!alive) break;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      for (const bot of primaryBots) {
        const sock = resolveControlSocketPath(path.join(primaryPotsHome, 'bots', bot.id));
        if (fs.existsSync(sock)) {
          try { fs.unlinkSync(sock); } catch {}
        }
      }
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}
