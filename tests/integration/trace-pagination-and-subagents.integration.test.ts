import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import {
  createShowcaseClusterFixture,
  type ShowcaseClusterFixtureHandle,
} from '../fixtures/createPotsFixture.js';

describe('trace-pagination-and-subagents integration', () => {
  const handles: ShowcaseClusterFixtureHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) {
        await h.cleanup();
      }
    }
  });

  it('paginates 7-day gw_spans in two phases, filters by reason/status/search, and locates cross-page focusTraceId', async () => {
    const fixture = await createShowcaseClusterFixture({ withGateway: true });
    handles.push(fixture);

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: JSON.stringify(fixture.potsHomes),
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    try {
      const detail = await service.getBotDetail('coordinator');
      expect(detail.traceSummary.totalTraces).toBe(36);
      expect(detail.traceSummary.errorTraces).toBe(5);
      expect(detail.traces).toHaveLength(20);
      expect(detail.traces.every((t) => t.totalCostUsd > 0)).toBe(true);

      const reasons = detail.traceSummary.availableReasons.map((r) => r.reason);
      expect(reasons).toContain('mention');
      expect(reasons).toContain('timer');
      expect(reasons).toContain('judge_no');
      expect(reasons).toContain('submit');
      expect(reasons).not.toContain('relevant');

      const page2 = await service.getBotTracePage('coordinator', { page: 2, pageSize: 20 });
      expect(page2.page).toBe(2);
      expect(page2.totalPages).toBe(2);
      expect(page2.items).toHaveLength(16);

      const errOnly = await service.getBotTracePage('coordinator', { status: 'error', pageSize: 20 });
      expect(errOnly.total).toBe(5);
      expect(errOnly.items.every((item) => item.hasError)).toBe(true);

      const submitOnly = await service.getBotTracePage('coordinator', { reason: 'submit', pageSize: 20 });
      expect(submitOnly.total).toBe(9);
      expect(submitOnly.items.every((item) => item.wakeReason === 'submit')).toBe(true);

      const searchRes = await service.getBotTracePage('coordinator', { searchQuery: 'tr-showcase-033' });
      expect(searchRes.total).toBe(1);
      expect(searchRes.items[0].traceId).toBe('tr-showcase-033');

      const focused = await service.getBotTracePage('coordinator', {
        page: 1,
        pageSize: 20,
        focusTraceId: 'tr-showcase-030',
      });
      expect(focused.page).toBe(2);
      expect(focused.focusedTrace?.traceId).toBe('tr-showcase-030');
      expect(focused.items.some((item) => item.traceId === 'tr-showcase-030')).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('accurately derives 7 subagent states with live /children, follow-up endedAt, object call.output, and offline stale since fallback', async () => {
    const onlineFixture = await createShowcaseClusterFixture({ withGateway: true });
    handles.push(onlineFixture);

    const onlineSvc = new PotsBackendService({
      userDataDir: onlineFixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: JSON.stringify(onlineFixture.potsHomes),
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    try {
      const snapshot = await onlineSvc.getClusterSnapshot();
      const coordinator = snapshot.bots.find((b) => b.id === 'coordinator');
      expect(coordinator?.activeChildrenCount).toBe(2);

      const tree = await onlineSvc.getSubagentTree('coordinator');
      const byId = new Map<string, (typeof tree)[number]>();
      const walk = (nodes: typeof tree): void => {
        for (const n of nodes) {
          byId.set(n.childId, n);
          walk(n.children);
        }
      };
      walk(tree);

      const activeFollowup = byId.get('sc-active-followup');
      expect(activeFollowup?.status).toBe('running');
      expect(activeFollowup?.isActive).toBe(true);
      expect(activeFollowup?.currentTool?.toolName).toBe('bash');
      expect(activeFollowup?.currentTool?.lastOutputLine).toContain('PASS 16/16 checks');
      expect(activeFollowup?.lastActivityAt).toBeGreaterThan(0);

      expect(byId.get('sc-waiting-child')?.status).toBe('waiting');
      expect(byId.get('sc-waiting-child')?.isActive).toBe(true);

      expect(byId.get('sc-grandchild-done')?.status).toBe('completed');
      expect(byId.get('sc-grandchild-done')?.isActive).toBe(false);
      expect(byId.get('sc-grandchild-done')?.tokenUsage.costUsd).toBeGreaterThan(0);

      expect(byId.get('sc-failed-child')?.status).toBe('failed');
      expect(byId.get('sc-aborted-child')?.status).toBe('aborted');
      expect(byId.get('sc-stopped-child')?.status).toBe('stopped');
    } finally {
      onlineSvc.dispose();
    }

    // Offline mode (no gateway): completed/aborted children with stale `since` in bot.children doc must NOT be marked running
    const offlineFixture = await createShowcaseClusterFixture({ withGateway: false });
    handles.push(offlineFixture);

    const offlineSvc = new PotsBackendService({
      userDataDir: offlineFixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: JSON.stringify(offlineFixture.potsHomes),
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    try {
      const tree = await offlineSvc.getSubagentTree('coordinator');
      const byId = new Map<string, (typeof tree)[number]>();
      const walk = (nodes: typeof tree): void => {
        for (const n of nodes) {
          byId.set(n.childId, n);
          walk(n.children);
        }
      };
      walk(tree);

      expect(byId.get('sc-grandchild-done')?.status).toBe('completed');
      expect(byId.get('sc-grandchild-done')?.isActive).toBe(false);
      expect(byId.get('sc-aborted-child')?.status).toBe('aborted');
      expect(byId.get('sc-aborted-child')?.isActive).toBe(false);
      expect(byId.get('sc-stopped-child')?.status).toBe('stopped');
    } finally {
      offlineSvc.dispose();
    }
  });
});
