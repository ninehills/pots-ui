import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { auditTopologyDom, auditViewportHeader } from './helpers/domAudit.js';
import {
  getScreenshotDir,
  launchPotsElectron,
  waitForLayoutSettled,
} from './helpers/electronApp.js';

const SECRET_LEAK_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}/,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/,
];

function hasLocalPotsBots(): boolean {
  const botsDir = path.join(os.homedir(), '.pots', 'bots');
  if (!fs.existsSync(botsDir)) return false;
  try {
    const entries = fs.readdirSync(botsDir, { withFileTypes: true });
    return entries.some(
      (entry) =>
        entry.isDirectory() && fs.existsSync(path.join(botsDir, entry.name, 'bot.json')),
    );
  } catch {
    return false;
  }
}

function parseUsdValue(text: string): number {
  const match = /\$([0-9]+(?:\.[0-9]+)?)/.exec(text);
  return match ? Number(match[1]) : 0;
}

test.describe('Real local ~/.pots cluster read-only click E2E', () => {
  test('dynamically verifies local cluster topology recency, trace pagination, terminal subagents, pricing, and secret redaction', async () => {
    test.skip(!hasLocalPotsBots(), 'No local ~/.pots/bots/*/bot.json found on this machine');

    const shotDir = getScreenshotDir();
    const session = await launchPotsElectron({
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { app, page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(page.locator('.react-flow__node-botCard').first()).toBeVisible({ timeout: 25_000 });

      // 1. Zero Demo Mode residue in TopBar
      await expect(header.getByRole('button', { name: /演示模式|Demo|真实数据/ })).toHaveCount(0);
      const headerText = (await header.textContent()) ?? '';
      expect(headerText).not.toMatch(/演示模式|Demo/i);

      // 2. Topology light/dark 1440x900 + DOM BoundingBox collision audit
      await expect
        .poll(
          async () => {
            const first = await auditTopologyDom(page);
            await page.waitForTimeout(350);
            const second = await auditTopologyDom(page);
            const activeReady =
              second.pulsePathCount === 0 || (second.recencyCounts.active ?? 0) > 0;
            return first.badgeCount > 0 && first.badgeCount === second.badgeCount && activeReady
              ? second.badgeCount
              : -1;
          },
          { timeout: 10_000 },
        )
        .toBeGreaterThanOrEqual(1);
      await waitForLayoutSettled(page, 400);
      const topoLightAudit = await auditTopologyDom(page);
      console.log('[REAL-E2E] topoLightAudit:', JSON.stringify({
        badgeCount: topoLightAudit.badgeCount,
        recencyCounts: topoLightAudit.recencyCounts,
        pulsePathCount: topoLightAudit.pulsePathCount,
        solidEdgeCount: topoLightAudit.solidEdgeCount,
        dormantDashedEdgeCount: topoLightAudit.dormantDashedEdgeCount,
        idleDottedEdgeCount: topoLightAudit.idleDottedEdgeCount,
        mentionSolidArrowCount: topoLightAudit.mentionSolidArrowCount,
        collisions: topoLightAudit.collisions.length,
      }));
      expect(topoLightAudit.legendPresent, JSON.stringify(topoLightAudit)).toBe(true);
      expect(topoLightAudit.legendOverlapsControls, JSON.stringify(topoLightAudit)).toBe(false);
      expect(topoLightAudit.collisions, JSON.stringify(topoLightAudit.collisions)).toEqual([]);
      expect(topoLightAudit.badgeCount, JSON.stringify(topoLightAudit)).toBeGreaterThanOrEqual(1);
      await page.screenshot({ path: path.join(shotDir, '11-real-topology-light-1440.png') });

      await header.getByRole('button', { name: '切换至暗色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await waitForLayoutSettled(page, 450);
      const topoDarkAudit = await auditTopologyDom(page);
      console.log('[REAL-E2E] topoDarkAudit:', JSON.stringify({
        badgeCount: topoDarkAudit.badgeCount,
        recencyCounts: topoDarkAudit.recencyCounts,
        pulsePathCount: topoDarkAudit.pulsePathCount,
        collisions: topoDarkAudit.collisions.length,
      }));
      expect(topoDarkAudit.ok, JSON.stringify(topoDarkAudit)).toBe(true);
      await page.screenshot({ path: path.join(shotDir, '12-real-topology-dark-1440.png') });

      await header.getByRole('button', { name: '切换至亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await waitForLayoutSettled(page, 300);
      const topoLightAfterToggle = await auditTopologyDom(page);
      console.log('[REAL-E2E] topoLightAfterToggle:', JSON.stringify({
        badgeCount: topoLightAfterToggle.badgeCount,
        recencyCounts: topoLightAfterToggle.recencyCounts,
        collisions: topoLightAfterToggle.collisions.length,
      }));

      // 3. 1280x800 responsive check
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1280, 800);
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForLayoutSettled(page, 500);
      const headerAudit1280 = await auditViewportHeader(page);
      expect(headerAudit1280.ok, JSON.stringify(headerAudit1280)).toBe(true);
      const topoAudit1280 = await auditTopologyDom(page);
      expect(topoAudit1280.ok, JSON.stringify(topoAudit1280)).toBe(true);

      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1440, 900);
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitForLayoutSettled(page, 450);

      // 4. Dynamically pick the highest-activity bot (most subagents, then most traces) via read-only API
      const candidateMeta = await page.evaluate(async () => {
        const snapshot = await window.potsApi.getClusterSnapshot();
        const stats: {
          botId: string;
          botName: string;
          botStatus: string;
          totalTraces: number;
          totalSubagents: number;
          activeSubagents: number;
          terminalSubagents: number;
          pageCount: number;
          wakeWithTraceCount: number;
        }[] = [];

        const flatten = <T extends { isActive: boolean; children: readonly T[] }>(nodes: readonly T[]): T[] => {
          const out: T[] = [];
          for (const n of nodes) {
            out.push(n);
            out.push(...flatten(n.children));
          }
          return out;
        };

        for (const bot of snapshot.bots) {
          const detail = await window.potsApi.getBotDetail(bot.id);
          const allSubs = flatten(detail.subagentTree);
          const activeSubagents = allSubs.filter((s) => s.isActive).length;
          stats.push({
            botId: bot.id,
            botName: bot.name,
            botStatus: bot.status,
            totalTraces: detail.traceSummary.totalTraces,
            totalSubagents: allSubs.length,
            activeSubagents,
            terminalSubagents: allSubs.length - activeSubagents,
            pageCount: detail.history.pages.length,
            wakeWithTraceCount: detail.liveSession.recentWakes.filter((w) => Boolean(w.traceId)).length,
          });
        }
        return {
          botCount: snapshot.bots.length,
          stats,
        };
      });

      expect(candidateMeta.botCount).toBeGreaterThanOrEqual(1);
      const highTraceBot = [...candidateMeta.stats].sort(
        (a, b) => b.totalSubagents - a.totalSubagents || b.totalTraces - a.totalTraces,
      )[0];
      expect(highTraceBot).toBeDefined();

      // 5. Inspect high-activity bot: verify terminal subagent status accuracy (zero false 'running')
      await sidebar.locator(`button:has([title="${highTraceBot.botName}"])`).first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await expect(detailSection.getByText('子 Agent 任务树')).toBeVisible({ timeout: 10_000 });

      if (highTraceBot.totalSubagents > 0) {
        const scopeTablist = detailSection.getByRole('tablist', { name: '子 Agent 状态范围筛选' });
        const activeScopeText = (await scopeTablist.getByRole('tab', { name: /^活跃中/ }).textContent()) ?? '';
        const historyScopeText = (await scopeTablist.getByRole('tab', { name: /^历史已结束/ }).textContent()) ?? '';
        const activeMatch = /\((\d+)\)/.exec(activeScopeText);
        const historyMatch = /\((\d+)\)/.exec(historyScopeText);
        const activeCount = Number(activeMatch?.[1] ?? -1);
        const historyCount = Number(historyMatch?.[1] ?? -1);

        if (highTraceBot.botStatus === 'idle' || highTraceBot.botStatus === 'offline') {
          expect(
            activeCount,
            `Idle/offline bot must have 0 active subagents (got ${activeScopeText}, ${historyScopeText})`,
          ).toBe(0);
        }
        expect(historyCount).toBe(highTraceBot.terminalSubagents);
        await scopeTablist.getByRole('tab', { name: /^历史已结束/ }).click();
        await waitForLayoutSettled(page, 250);
        await expect(detailSection.locator('[title^="子 Agent 状态："]').first()).toBeVisible();
        await expect(detailSection.locator('[title^="子 Agent 状态：运行中"]')).toHaveCount(0);
      }

      console.log('[REAL-E2E] highTraceBot:', JSON.stringify(highTraceBot));

      await detailSection.getByLabel('展开全宽沉浸模式').click();
      await waitForLayoutSettled(page, 350);
      await page.screenshot({ path: path.join(shotDir, '14-real-subagents-terminal.png') });

      // 6. Paginated 7-day gw_spans traces & cross-page wake jump
      await detailSection.getByRole('tab', { name: '会话历史与追踪' }).click();
      await detailSection.getByRole('tab', { name: /^7 日 gw_spans 追踪/ }).click();
      await expect(detailSection.getByText('Span 层级树')).toBeVisible({ timeout: 15_000 });

      const traceCards = detailSection.locator('button').filter({ hasText: /tok · cache/ });
      const page1Count = await traceCards.count();
      expect(page1Count).toBeGreaterThanOrEqual(1);
      expect(page1Count).toBeLessThanOrEqual(20);

      if (highTraceBot.totalTraces > 20) {
        const expectedTotalPages = Math.ceil(highTraceBot.totalTraces / 20);
        await expect(detailSection.getByText(new RegExp(`第 1 / ${expectedTotalPages} 页`))).toBeVisible({
          timeout: 10_000,
        });
        await detailSection.getByRole('button', { name: '下一页' }).first().click();
        await expect(detailSection.getByText(new RegExp(`第 2 / ${expectedTotalPages} 页`))).toBeVisible({
          timeout: 10_000,
        });
        const page2Count = await traceCards.count();
        expect(page2Count).toBeGreaterThanOrEqual(1);
        expect(page2Count).toBeLessThanOrEqual(20);
        await waitForLayoutSettled(page, 350);
        await page.screenshot({ path: path.join(shotDir, '13-real-traces-paginated.png') });
      } else {
        await page.screenshot({ path: path.join(shotDir, '13-real-traces-paginated.png') });
      }

      // Jump from recent wakes Trace button -> verify focus & freedom
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      const wakeTraceButtons = detailSection.getByRole('button', { name: 'Trace' });
      const wakeBtnCount = await wakeTraceButtons.count();
      if (wakeBtnCount > 0) {
        await wakeTraceButtons.last().click();
        await expect(detailSection.getByText('Span 明细：')).toBeVisible({ timeout: 10_000 });
        const traceCardsAfterJump = detailSection.locator('button').filter({ hasText: /tok · cache/ });
        if ((await traceCardsAfterJump.count()) >= 2) {
          await traceCardsAfterJump.nth(1).click();
          await waitForLayoutSettled(page, 200);
        }
      }

      // 7. Single Bot & Global Tokens pricing verification (non-zero equivalent cost)
      await detailSection.getByRole('tab', { name: 'Tokens 统计' }).click();
      await expect(detailSection.getByText('等效 API 成本总额')).toBeVisible({ timeout: 10_000 });

      await header.getByRole('tab', { name: '全局 Tokens' }).click();
      await expect(page.getByText('等效 API 成本总额')).toBeVisible({ timeout: 10_000 });
      await waitForLayoutSettled(page, 450);
      const globalCostCardText =
        (await page.locator('div.rounded-lg').filter({ hasText: '等效 API 成本总额' }).first().textContent()) ?? '';
      console.log('[REAL-E2E] globalCostCardText:', globalCostCardText.trim());
      expect(
        parseUsdValue(globalCostCardText),
        `Global equivalent cost should be > $0.00 on real cluster, got: ${globalCostCardText}`,
      ).toBeGreaterThan(0);
      await page.screenshot({ path: path.join(shotDir, '15-real-tokens-global.png') });

      // 8. Secret redaction & read-only config + Restart Bot Cancel (NEVER confirm)
      await header.getByRole('tab', { name: '拓扑工作台' }).click();
      await waitForLayoutSettled(page, 300);
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      const configTablist = detailSection.getByRole('tablist', { name: '只读配置文件切换' });
      for (const tabName of ['bot.json', 'AGENTS.md', 'responsibilities.md', 'notes.md', 'memory/MEMORY.md']) {
        await configTablist.getByRole('tab', { name: tabName }).click();
        await waitForLayoutSettled(page, 180);
        const bodyText = (await detailSection.textContent()) ?? '';
        for (const pattern of SECRET_LEAK_PATTERNS) {
          expect(pattern.test(bodyText), `Secret leak matched ${pattern} in ${tabName}`).toBe(false);
        }
      }

      const homeDir = os.homedir();
      await configTablist.getByRole('tab', { name: 'bot.json' }).click();
      await waitForLayoutSettled(page, 200);
      const botJsonText = (await detailSection.textContent()) ?? '';
      expect(botJsonText).not.toContain(homeDir);

      // Click Restart Bot -> verify confirmation modal -> click Cancel (NEVER confirm on real ~/.pots)
      await detailSection.getByRole('button', { name: '重启 Bot' }).click();
      const confirmDialog = page.locator('dialog[open]').filter({ hasText: '确认重启 Bot' });
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole('button', { name: '取消' }).click();
      await expect(confirmDialog).toBeHidden();

      session.assertNoErrors();
    } finally {
      await session.close();
    }
  });
});
