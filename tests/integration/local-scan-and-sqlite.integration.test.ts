import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveControlSocketPath } from '../../src/main/collectors/localCollector.js';
import { replayChordDocument } from '../../src/main/collectors/sqliteReader.js';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import { createPotsFixture, type PotsFixtureHandle } from '../fixtures/createPotsFixture.js';

describe('local-scan-and-sqlite integration', () => {
  const handles: PotsFixtureHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.cleanup();
      }
    }
  });

  it('scans single and multiple POTS_HOME instances, validates gateway.pid, deep socket fallback, and offline degradation', async () => {
    const deepFixture = await createPotsFixture({
      prefix: 'pots-deep-',
      deepPath: true,
      withGateway: true,
    });
    handles.push(deepFixture);

    const secondFixture = await createPotsFixture({
      prefix: 'pots-second-',
      withGateway: false,
    });
    handles.push(secondFixture);

    const resolvedSocket = resolveControlSocketPath(deepFixture.primaryBotDir);
    expect(Buffer.byteLength(path.join(deepFixture.primaryBotDir, 'control.sock'))).toBeGreaterThanOrEqual(100);
    expect(resolvedSocket.startsWith(os.tmpdir())).toBe(true);
    expect(fs.existsSync(resolvedSocket)).toBe(true);

    const service = new PotsBackendService({
      userDataDir: deepFixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: JSON.stringify([deepFixture.potsHome, secondFixture.potsHome]),
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const runtimeCfg = await service.getRuntimeConfig();
    expect(runtimeCfg.effectiveLocalHomes).toHaveLength(2);
    expect(runtimeCfg.effectiveLocalHomes[0].gatewayRunning).toBe(true);
    expect(runtimeCfg.effectiveLocalHomes[1].gatewayRunning).toBe(false);

    const snapshot = await service.getClusterSnapshot();
    expect(snapshot.hosts).toHaveLength(2);
    expect(snapshot.hosts[0].id).toBe('local');
    expect(snapshot.hosts[0].gateway.running).toBe(true);
    expect(snapshot.hosts[0].gateway.version).toBe('0.9.3');
    expect(snapshot.hosts[1].id).toBe('local-2');
    expect(snapshot.hosts[1].gateway.running).toBe(false);

    // 跨主机同名目录第二台自动编码为 `${hostId}:${folderId}`
    const botIds = snapshot.bots.map((b) => b.id);
    expect(botIds).toContain('alpha-bot');
    expect(botIds).toContain('local-2:alpha-bot');

    const onlineBot = snapshot.bots.find((b) => b.id === 'alpha-bot');
    const offlineBot = snapshot.bots.find((b) => b.id === 'local-2:alpha-bot');
    expect(onlineBot?.status).toBe('working');
    expect(offlineBot?.status).toBe('offline');
    expect(snapshot.channels.some((c) => c.placeAddress === 'discord:#1000001')).toBe(true);
    expect(snapshot.edges.some((e) => e.kind === 'bot-to-bot' && e.interactionMode === 'shared-channel-mention')).toBe(true);
    expect(snapshot.edges.some((e) => e.kind === 'bot-to-bot' && e.interactionMode === 'pots-wake')).toBe(true);
  });

  it('reads WAL bot.sqlite concurrently under active writer without SQLITE_BUSY and parses Turn Page, submissions, dual-source tools, Chord Delta subagents, and session drilldown', async () => {
    const fixture = await createPotsFixture({ withGateway: true });
    handles.push(fixture);

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    // 验证原型污染零影响及 7 类 Chord Delta 语义
    const replayed = replayChordDocument(
      { old: 1 },
      [
        [
          ['r', { text: '00abc', list: ['x', 'y', 'z'] }],
          ['s', ['__proto__', 'hacked'], true],
          ['t', ['text'], 2],
          ['a', ['text'], 'def'],
          ['p', ['list'], 1, 1, ['Y1', 'Y2']],
          ['d', ['list', 0]],
          ['m', ['list'], [2, 0, 1]],
        ],
      ],
    ) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).hacked).toBeUndefined();
    expect(replayed.text).toBe('abcdef');
    expect(replayed.list).toEqual(['z', 'Y1', 'Y2']);

    // 在独立写连接持续向 WAL 写入期间并发只读查询
    const writerDb = new DatabaseSync(fixture.primaryDbPath);
    let writeCycles = 0;
    const writerTimer = setInterval(() => {
      writeCycles += 1;
      try {
        writerDb
          .prepare('INSERT OR REPLACE INTO gw_state (key, value) VALUES (?, ?)')
          .run('wal_heartbeat', String(writeCycles));
      } catch {
        // 忽略关闭竞争
      }
    }, 10);

    try {
      const detail = await service.getBotDetail('alpha-bot');
      expect(detail.submissions).toHaveLength(5);
      const uiStatuses = new Set(detail.submissions.map((s) => s.uiStatus));
      expect(uiStatuses).toEqual(new Set(['queued', 'running', 'completed', 'aborted', 'failed']));

      const page2 = await service.getConversationPageDetail('alpha-bot', { pageIndex: 2 });
      expect(page2.pages).toHaveLength(2);
      expect(page2.pages.map((p) => p.pageIndex)).toEqual([2, 1]);
      expect(detail.history.pages.map((p) => p.pageIndex)).toEqual([2, 1]);
      expect(page2.activePage.pageIndex).toBe(2);
      expect(page2.activePage.isCurrent).toBe(true);

      const defaultActivePage = await service.getConversationPageDetail('alpha-bot');
      expect(defaultActivePage.activePage.pageIndex).toBe(2);
      expect(defaultActivePage.activePage.isCurrent).toBe(true);
      expect(defaultActivePage.pages.map((p) => p.pageIndex)).toEqual([2, 1]);
      expect(page2.activePage.handoffNote).toContain('Completed phase 1 health verification');
      expect(page2.activePage.handoffNotesMd).toContain('Alpha Bot Handoff Snapshot');
      expect(page2.currentNotesMd).toContain('Active working context on page 2');
      expect(page2.contextWindow.windowTokens).toBe(1_048_576);
      expect(page2.contextWindow.turnPageRecommendedTokens).toBe(400_000);

      const errorFiltered = await service.getConversationPageDetail('alpha-bot', {
        pageIndex: 2,
        filterKind: 'error',
      });
      expect(errorFiltered.entries).toHaveLength(1);
      expect(errorFiltered.entries[0].toolCalls[0].source).toBe('agy-native');
      expect(errorFiltered.entries[0].toolCalls[0].exitCode).toBe(1);
      expect(errorFiltered.entries[0].toolCalls[0].isError).toBe(true);

      const page1 = await service.getConversationPageDetail('alpha-bot', { pageIndex: 1 });
      const assistantP1 = page1.entries.find((e) => e.kind === 'pi.assistant');
      expect(assistantP1).toBeDefined();
      expect(assistantP1?.thinkingText).toContain('inspect status via both pi-tool and agy');
      expect(assistantP1?.thinkingText).not.toContain('[agy]');
      expect(assistantP1?.toolCalls).toHaveLength(2);
      const agyCall = assistantP1?.toolCalls.find((c) => c.source === 'agy-native');
      const piCall = assistantP1?.toolCalls.find((c) => c.source === 'pi-tool');
      expect(agyCall?.toolName).toBe('run_command');
      expect(agyCall?.exitCode).toBe(0);
      expect(agyCall?.durationMs).toBe(1250);
      expect(piCall?.toolName).toBe('send');
      expect(piCall?.status).toBe('completed');
      expect(piCall?.resultText).toContain('Sent message ok');

      // 验证多级嵌套子 Agent 树 c1 -> c2 -> c3 与 c4（含 control.sock 返回历史已完成节点 c1 的回归）
      const fullTree = await service.getSubagentTree('alpha-bot', { scope: 'all' });
      const c1 = fullTree.find((n) => n.childId === 'c1');
      const c4 = fullTree.find((n) => n.childId === 'c4');
      expect(c1?.isActive).toBe(false);
      expect(c1?.status).toBe('completed');
      expect(c1?.depth).toBe(0);
      expect(c1?.followUpMessagesCount).toBe(1);
      expect(c1?.brief).toBe('Audit cluster topology and gather latency metrics.');
      expect(c1?.resultText).toContain('Topology audit finished');
      expect(c1?.resultPreview).toContain('Topology audit finished');
      expect(c1?.currentTool).toBeUndefined();
      const c1Session = await service.getSubagentSessionDetail('alpha-bot', 'c1');
      expect(c1Session.node.isActive).toBe(false);
      expect(c1Session.node.status).toBe('completed');
      expect(c1Session.node.durationMs).toBe(c1?.durationMs);
      expect(c4?.status).toBe('stopped');

      const c2 = c1?.children.find((n) => n.childId === 'c2');
      expect(c2?.status).toBe('failed');
      expect(c2?.depth).toBe(1);
      expect(c2?.errorText).toContain('Schema mismatch on table x');

      const c3 = c2?.children.find((n) => n.childId === 'c3');
      expect(c3?.status).toBe('running');
      expect(c3?.depth).toBe(2);
      expect(c3?.isActive).toBe(true);
      expect(c3?.abortRequested).toBe(true);
      expect(c3?.background).toBe(true);
      expect(c3?.currentTool?.toolName).toBe('run_command');

      // 验证子 Agent c3 独立会话下钻与 gw_spans 关联
      const c3Session = await service.getSubagentSessionDetail('alpha-bot', 'c3');
      expect(c3Session.ancestryBreadcrumbs.map((b) => b.conversationId)).toEqual([1, 101, 202, 303]);
      expect(c3Session.entries.length).toBeGreaterThanOrEqual(2);
      expect(c3Session.traces.some((t) => t.traceId === 'trace-c3-1')).toBe(true);
    } finally {
      clearInterval(writerTimer);
      writerDb.close();
    }
  });

  it('extracts truncated [agy] tool calls without closing brace, orders multi-page history descending with >100 entry full-page search, and includes self in siblingEndpoints for 2 and 3+ endpoints', async () => {
    const fixture = await createPotsFixture({ prefix: 'pots-r1-fixes-', withGateway: false });
    handles.push(fixture);

    const alphaBotJsonPath = path.join(fixture.primaryBotDir, 'bot.json');
    const alphaDef = JSON.parse(fs.readFileSync(alphaBotJsonPath, 'utf8')) as {
      channels: Record<string, unknown>[];
    };
    alphaDef.channels = [
      { id: 'terminal', type: 'terminal' },
      {
        id: 'discord',
        type: 'discord',
        secrets: 'discord-alpha.env',
        wakeFrom: ['discord:#1000001', 'discord:#1000002', 'discord:#1000003'],
      },
      {
        id: 'slack',
        type: 'slack',
        wakeFrom: ['slack:#eng-alpha', 'slack:#eng-beta'],
      },
    ];
    fs.writeFileSync(alphaBotJsonPath, `${JSON.stringify(alphaDef, null, 2)}\n`, 'utf8');

    const db = new DatabaseSync(fixture.primaryDbPath);
    try {
      const now = Date.now();
      const maxIdRow = db
        .prepare('SELECT MAX(id) AS maxId, MAX(commit_seq) AS maxSeq FROM pi_entries')
        .get() as { readonly maxId: number; readonly maxSeq: number };
      let nextId = (maxIdRow?.maxId ?? 100) + 1;
      let nextSeq = (maxIdRow?.maxSeq ?? 100) + 1;

      const insertEntry = db.prepare(
        'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
      );

      const resetId = nextId++;
      insertEntry.run(
        resetId,
        1,
        resetId,
        nextSeq++,
        JSON.stringify({
          kind: 'pi.reset',
          timestamp: now - 30_000,
          model: [
            {
              role: 'user',
              timestamp: now - 30_000,
              content:
                '## What you wrote to yourself when you turned the page\nMoving into page 3 large session.\n\n## Full notes (live)\nPage 3 snapshot.',
            },
          ],
        }),
      );

      for (let i = 1; i <= 218; i += 1) {
        insertEntry.run(
          nextId++,
          1,
          resetId,
          nextSeq++,
          JSON.stringify({
            kind: 'bot.wake',
            timestamp: now - 29_000 + i * 50,
            reason: 'message',
            place: 'discord:#1000001',
            model: [
              {
                role: 'user',
                timestamp: now - 29_000 + i * 50,
                content: `Page 3 routine message #${i}`,
              },
            ],
          }),
        );
      }

      const truncatedCompletedBlock =
        '[agy] run_command {"CommandLine":"npm run verify -- --verbose --filter=LONG_ARGS_NEEDLE_220...… (816 characters) → completed in 0.3 s\nCommand exited with code 0\nAll checks ok';
      const truncatedFailedBlock =
        '[agy] write_file {"Path":"/tmp/demo.txt","Content":"large payload...… (1240 characters) → FAILED in 1.25 s\nPermission denied on target file';

      insertEntry.run(
        nextId++,
        1,
        resetId,
        nextSeq++,
        JSON.stringify({
          kind: 'pi.assistant',
          timestamp: now - 1000,
          model: [
            {
              role: 'assistant',
              provider: 'agy',
              model: 'gemini-4-neon',
              stopReason: 'stop',
              durationMs: 1550,
              timestamp: now - 1000,
              usage: {
                input: 1200,
                cacheRead: 8000,
                cacheWrite: 0,
                output: 300,
                totalTokens: 9500,
                cost: { total: 0.01 },
              },
              content: [
                { type: 'thinking', thinking: 'Pure reasoning step before invoking tools.' },
                { type: 'thinking', thinking: truncatedCompletedBlock },
                { type: 'thinking', thinking: truncatedFailedBlock },
                { type: 'text', text: 'Finished inspecting TAIL_SEARCH_NEEDLE_220.' },
              ],
            },
          ],
        }),
      );
    } finally {
      db.close();
    }

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const snapshot = await service.getClusterSnapshot();

    const slackEndpoints = snapshot.channels.filter((c) => c.platform === 'slack');
    expect(slackEndpoints).toHaveLength(2);
    for (const ep of slackEndpoints) {
      const overview = await service.getChannelOverview(ep.id);
      expect(overview.siblingEndpoints).toHaveLength(2);
      expect(overview.siblingEndpoints.some((s) => s.id === ep.id)).toBe(true);
    }

    const discordEndpoints = snapshot.channels.filter((c) => c.platform === 'discord');
    expect(discordEndpoints).toHaveLength(3);
    for (const ep of discordEndpoints) {
      const overview = await service.getChannelOverview(ep.id);
      expect(overview.siblingEndpoints).toHaveLength(3);
      expect(overview.siblingEndpoints.some((s) => s.id === ep.id)).toBe(true);
    }

    const detail = await service.getBotDetail('alpha-bot');
    expect(detail.history.pages.map((p) => p.pageIndex)).toEqual([3, 2, 1]);
    expect(detail.history.pages[0].isCurrent).toBe(true);

    const defaultPage = await service.getConversationPageDetail('alpha-bot');
    expect(defaultPage.pages.map((p) => p.pageIndex)).toEqual([3, 2, 1]);
    expect(defaultPage.activePage.pageIndex).toBe(3);
    expect(defaultPage.activePage.isCurrent).toBe(true);
    expect(defaultPage.entries.length).toBe(220);
    expect(defaultPage.totalMatchedEntries).toBe(220);
    expect(defaultPage.nextCursor).toBeUndefined();

    const searchTail = await service.getConversationPageDetail('alpha-bot', {
      searchQuery: 'LONG_ARGS_NEEDLE_220',
      filterKind: 'error',
    });
    expect(searchTail.totalMatchedEntries).toBe(1);
    expect(searchTail.entries).toHaveLength(1);

    const pagedSlice = await service.getConversationPageDetail('alpha-bot', {
      limit: 50,
    });
    expect(pagedSlice.entries).toHaveLength(50);
    expect(pagedSlice.totalMatchedEntries).toBe(220);
    expect(pagedSlice.nextCursor).toBe(50);

    const agyEntry = searchTail.entries[0];
    expect(agyEntry.thinkingText).toBe('Pure reasoning step before invoking tools.');
    expect(agyEntry.thinkingText).not.toContain('[agy]');
    expect(agyEntry.toolCalls).toHaveLength(2);

    const completedCall = agyEntry.toolCalls[0];
    expect(completedCall.source).toBe('agy-native');
    expect(completedCall.toolName).toBe('run_command');
    expect(completedCall.status).toBe('completed');
    expect(completedCall.isError).toBe(false);
    expect(completedCall.durationMs).toBe(300);
    expect(completedCall.exitCode).toBe(0);
    expect(completedCall.argsJson).toContain('… (816 characters)');

    const failedCall = agyEntry.toolCalls[1];
    expect(failedCall.source).toBe('agy-native');
    expect(failedCall.toolName).toBe('write_file');
    expect(failedCall.status).toBe('failed');
    expect(failedCall.isError).toBe(true);
    expect(failedCall.durationMs).toBe(1250);
    expect(failedCall.argsJson).toContain('… (1240 characters)');
  });
});
