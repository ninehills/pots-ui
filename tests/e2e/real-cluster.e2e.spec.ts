import os from 'node:os';
import path from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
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

async function clickSidebarBot(sidebar: Locator, preferredNames: readonly string[]): Promise<string> {
  for (const name of preferredNames) {
    const btn = sidebar.locator(`button:has([title="${name}"])`).first();
    if ((await btn.count()) > 0 && (await btn.isVisible())) {
      await btn.click();
      return name;
    }
  }
  const fallback = sidebar.locator('button').filter({ hasText: '%' }).first();
  await expect(fallback).toBeVisible();
  const label = ((await fallback.textContent()) ?? '').trim();
  await fallback.click();
  return label;
}

test.describe('Real local ~/.pots cluster read-only click E2E', () => {
  test('walks full read-only observability flows, subagent drill-down, filters, config redaction, and restart cancel', async () => {
    const shotDir = getScreenshotDir();
    const session = await launchPotsElectron({
      env: { POTS_UI_MODE: 'real' },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { app, page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(header.getByRole('button', { name: '真实数据' })).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('.react-flow__node-botCard').first()).toBeVisible({ timeout: 20_000 });
      const botCardCount = await page.locator('.react-flow__node-botCard').count();
      expect(botCardCount).toBeGreaterThanOrEqual(1);

      // 1. 1440x900 light and dark topology
      await waitForLayoutSettled(page, 600);
      const groupNodesText = ((await page.locator('.react-flow__node-channelGroup').allTextContents()) ?? []).join('\n');
      expect(groupNodesText).not.toContain('Ninehills Lab');
      expect(groupNodesText).not.toContain('产研协作');
      await page.screenshot({ path: path.join(shotDir, 'real-01-topology-light-1440.png') });

      await header.getByRole('button', { name: '切换至暗色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'real-02-topology-dark-1440.png') });

      await header.getByRole('button', { name: '切换至亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await waitForLayoutSettled(page, 300);

      // 2. 1280x800 responsive viewport verification
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1280, 800);
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForLayoutSettled(page, 600);

      const layoutAudit1280 = await page.evaluate(() => {
        const headerEl = document.querySelector('header');
        const asideEl = document.querySelector('aside');
        const flowEl = document.querySelector('.react-flow');
        if (!headerEl || !asideEl || !flowEl) {
          return { ok: false, reason: 'missing primary landmarks' };
        }
        const headerRect = headerEl.getBoundingClientRect();
        const clippedButtons: string[] = [];
        for (const btn of headerEl.querySelectorAll('button')) {
          const rect = btn.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.right > headerRect.right + 1 || rect.bottom > headerRect.bottom + 1 || rect.height > 40) {
            clippedButtons.push(`${btn.textContent?.trim() ?? ''}(${Math.round(rect.width)}x${Math.round(rect.height)})`);
          }
        }
        const asideRect = asideEl.getBoundingClientRect();
        const flowRect = flowEl.getBoundingClientRect();
        const sidebarOverlapsCanvas = asideRect.right > flowRect.left + 2;
        return {
          ok: clippedButtons.length === 0 && !sidebarOverlapsCanvas && headerEl.scrollWidth <= headerEl.clientWidth + 1,
          clippedButtons,
          sidebarOverlapsCanvas,
          headerOverflow: headerEl.scrollWidth - headerEl.clientWidth,
        };
      });
      expect(layoutAudit1280.ok, JSON.stringify(layoutAudit1280)).toBe(true);
      await page.screenshot({ path: path.join(shotDir, 'real-03-topology-1280.png') });

      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1440, 900);
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitForLayoutSettled(page, 500);

      // 3. Host / status / channel / keyword filter interactions
      const channelSelect = page.getByLabel('按频道筛选');
      await channelSelect.selectOption('discord');
      await waitForLayoutSettled(page, 300);
      await expect(page.getByRole('button', { name: '清除筛选' })).toBeVisible();

      const statusSelect = page.getByLabel('按运行状态筛选');
      await statusSelect.selectOption('idle');
      await waitForLayoutSettled(page, 250);

      const sidebarSearch = page.getByLabel('检索 Bot 名称或模型');
      await sidebarSearch.fill('architect');
      await waitForLayoutSettled(page, 200);
      await expect(sidebar.getByText('architect-mba')).toBeVisible();
      await sidebarSearch.fill('');
      await page.getByRole('button', { name: '清除筛选' }).click();
      await waitForLayoutSettled(page, 350);

      // 4. Click named channel endpoint & verify sibling switcher + jump to bound bot
      const channelNodes = page.locator('.react-flow__node-channel');
      const channelCount = await channelNodes.count();
      expect(channelCount).toBeGreaterThanOrEqual(1);
      const preferredDiscordChannel = channelNodes.filter({ hasText: '#develop-mba' }).first();
      if ((await preferredDiscordChannel.count()) > 0) {
        await preferredDiscordChannel.click({ force: true });
      } else {
        await channelNodes.first().click({ force: true });
      }

      const channelPanel = page.locator('section[aria-label="频道端点接入概览面板"]');
      await expect(channelPanel).toBeVisible({ timeout: 10_000 });
      await expect(channelPanel.getByText('绑定 Bot 实例')).toBeVisible();
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'real-04-channel-overview.png') });

      const siblingRow = channelPanel.locator('header').filter({ hasText: '同平台端点' });
      if ((await siblingRow.count()) > 0) {
        const siblingButtons = channelPanel.locator('header button[title*=":"]');
        const sibCount = await siblingButtons.count();
        expect(sibCount).toBeGreaterThanOrEqual(2);
        const initialHeading = (await channelPanel.locator('header h2').textContent()) ?? '';
        for (let i = 0; i < sibCount; i += 1) {
          const btn = siblingButtons.nth(i);
          const title = (await btn.getAttribute('title')) ?? '';
          if (!initialHeading.includes(title.split(' (')[0])) {
            await btn.click();
            await waitForLayoutSettled(page, 300);
            const switchedHeading = (await channelPanel.locator('header h2').textContent()) ?? '';
            expect(switchedHeading).not.toEqual(initialHeading);
            break;
          }
        }
      }

      const firstMsgJumpBtn = channelPanel.getByRole('button', { name: '消息流' }).first();
      await expect(firstMsgJumpBtn).toBeVisible();
      await firstMsgJumpBtn.click();
      await expect(page.locator('section[aria-label$="详情工作区"]')).toBeVisible({ timeout: 10_000 });

      // 5. Select mba -> Live Session -> Subagent tree scopes + brief expansion
      await clickSidebarBot(sidebar, ['mba', 'developer-mba']);
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible();
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await expect(detailSection.getByText('子 Agent 任务树')).toBeVisible({ timeout: 10_000 });

      const scopeTablist = detailSection.getByRole('tablist', { name: '子 Agent 状态范围筛选' });
      const activeScopeText = (await scopeTablist.getByRole('tab', { name: /^活跃中/ }).textContent()) ?? '';
      const historyScopeText = (await scopeTablist.getByRole('tab', { name: /^历史已结束/ }).textContent()) ?? '';
      const botHeaderText = (await detailSection.locator('header').first().textContent()) ?? '';
      if (botHeaderText.includes('休眠')) {
        const activeCountMatch = /\((\d+)\)/.exec(activeScopeText);
        const historyCountMatch = /\((\d+)\)/.exec(historyScopeText);
        expect(
          Number(activeCountMatch?.[1] ?? -1),
          `Idle bot should not misclassify completed subagents as active (got ${activeScopeText}, ${historyScopeText})`,
        ).toBe(0);
        expect(
          Number(historyCountMatch?.[1] ?? 0),
          `Expected completed historical subagents under 历史已结束 tab (got ${historyScopeText})`,
        ).toBeGreaterThanOrEqual(1);
      }
      await scopeTablist.getByRole('tab', { name: /^活跃中/ }).click();
      await waitForLayoutSettled(page, 200);
      await scopeTablist.getByRole('tab', { name: /^历史已结束/ }).click();
      await waitForLayoutSettled(page, 200);
      await scopeTablist.getByRole('tab', { name: /^全部/ }).click();
      await waitForLayoutSettled(page, 250);

      const briefToggle = detailSection.locator('button[aria-expanded]').filter({ hasText: 'brief:' }).first();
      if ((await briefToggle.count()) > 0) {
        await briefToggle.click();
        await expect(briefToggle).toHaveAttribute('aria-expanded', 'true');
      }
      await waitForLayoutSettled(page, 350);
      await page.screenshot({ path: path.join(shotDir, 'real-05-live-session-subagents.png') });

      // 6. Drill down into historical subagent session -> entries, thinking/tool copy, traces, breadcrumb back
      const inspectSubagentBtn = detailSection.getByRole('button', { name: '查看独立会话' }).first();
      await expect(inspectSubagentBtn).toBeVisible({ timeout: 10_000 });
      await inspectSubagentBtn.click();

      await expect(detailSection.getByRole('button', { name: '返回实时 Session' })).toBeVisible({ timeout: 10_000 });
      const breadcrumbNav = detailSection.getByRole('navigation', { name: '子 Agent 祖先路径' });
      await expect(breadcrumbNav).toBeVisible({ timeout: 10_000 });
      await expect(breadcrumbNav).toContainText('主会话 #1');
      await expect(detailSection.getByText('完整任务指令（brief）')).toBeVisible();

      const subThinkingBtn = detailSection.locator('button[aria-expanded]').filter({ hasText: '思考推理' }).first();
      if ((await subThinkingBtn.count()) > 0 && (await subThinkingBtn.getAttribute('aria-expanded')) === 'false') {
        await subThinkingBtn.click();
        await expect(subThinkingBtn).toHaveAttribute('aria-expanded', 'true');
      }
      const expandToolOutBtn = detailSection.getByRole('button', { name: /^展开全部/ }).first();
      if ((await expandToolOutBtn.count()) > 0) {
        await expandToolOutBtn.click();
      }
      const firstCopyBtn = detailSection.getByRole('button', { name: /^复制/ }).first();
      if ((await firstCopyBtn.count()) > 0) {
        await firstCopyBtn.click();
        await expect(detailSection.getByText('已复制').first()).toBeVisible({ timeout: 3_000 });
      }
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'real-06-subagent-session-entries.png') });

      const subTraceTab = detailSection.getByRole('tab', { name: /^关联执行追踪/ });
      await subTraceTab.click();
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'real-07-subagent-session-traces.png') });

      await breadcrumbNav.getByRole('button', { name: '主会话 #1' }).click();
      await expect(detailSection.getByRole('tab', { name: '主会话与分页' })).toHaveAttribute('aria-selected', 'true');

      // 7. Switch to architect-mba -> verify descending Turn Page order, notes.md, pi_submissions, filters & search
      await clickSidebarBot(sidebar, ['architect-mba', 'ui-mba', 'verifier-mba']);
      await detailSection.getByRole('tab', { name: '会话历史与追踪' }).click();
      await detailSection.getByRole('tab', { name: '主会话与分页' }).click();

      const pageButtons = detailSection.locator('button').filter({ hasText: /^Page #\d+/ });
      await expect(pageButtons.first()).toBeVisible({ timeout: 15_000 });
      const pageCount = await pageButtons.count();
      expect(pageCount).toBeGreaterThanOrEqual(2);

      const pageIndices: number[] = [];
      for (let i = 0; i < pageCount; i += 1) {
        const text = (await pageButtons.nth(i).textContent()) ?? '';
        const match = /Page #(\d+)/.exec(text);
        if (match) pageIndices.push(Number(match[1]));
      }
      for (let i = 1; i < pageIndices.length; i += 1) {
        expect(pageIndices[i]).toBeLessThan(pageIndices[i - 1]);
      }
      await expect(pageButtons.first()).toContainText('当前活跃页');

      const expandNotesBtn = detailSection.getByRole('button', { name: '展开 notes.md' });
      if ((await expandNotesBtn.count()) > 0) {
        await expandNotesBtn.click();
        await expect(detailSection.getByRole('button', { name: '收起 notes.md' })).toBeVisible();
      }
      await expect(detailSection.getByText('提交队列状态（pi_submissions）')).toBeVisible();
      await expect(detailSection).toContainText('推荐翻页 400k');

      // Switch to historical page and verify entries reload
      await pageButtons.nth(1).click();
      await waitForLayoutSettled(page, 500);
      await pageButtons.first().click();
      await waitForLayoutSettled(page, 500);

      for (const filterLabel of ['用户输入', '思考', '工具调用', '系统/唤醒', '报错', '全部']) {
        const filterBtn = detailSection.locator('button').filter({ hasText: new RegExp(`^${filterLabel}(?:\\s*\\(\\d+\\))?$`) }).first();
        await expect(filterBtn).toBeVisible();
        await filterBtn.click();
        await waitForLayoutSettled(page, 250);
      }

      const historySearch = detailSection.getByPlaceholder('搜索唤醒、思考、正文、工具入参/输出...');
      await historySearch.fill('architect');
      await waitForLayoutSettled(page, 400);
      await detailSection.getByLabel('清空搜索词').click();
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'real-08-history-pages-and-tools.png') });

      // 8. 7-day gw_spans trace waterfall: click multiple traces and spans without lockup
      await detailSection.getByRole('tab', { name: /^7 日 gw_spans 追踪/ }).click();
      await expect(detailSection.getByText('Span 层级树')).toBeVisible({ timeout: 10_000 });

      const traceCards = detailSection.locator('button').filter({ hasText: /tok · cache/ });
      const traceCount = await traceCards.count();
      expect(traceCount).toBeGreaterThanOrEqual(2);

      const firstSpanHeader = (await detailSection.getByText(/^Span 明细：/).textContent()) ?? '';
      await traceCards.nth(1).click();
      await waitForLayoutSettled(page, 300);
      const secondSpanHeader = (await detailSection.getByText(/^Span 明细：/).textContent()) ?? '';
      expect(secondSpanHeader).not.toEqual(firstSpanHeader);

      if (traceCount >= 3) {
        await traceCards.nth(2).click();
        await waitForLayoutSettled(page, 250);
      }
      const spanRows = detailSection.locator('button.grid.grid-cols-12');
      if ((await spanRows.count()) >= 2) {
        const beforeSpanClick = (await detailSection.getByText(/^Span 明细：/).textContent()) ?? '';
        await spanRows.nth(0).click();
        await waitForLayoutSettled(page, 150);
        const span0Text = (await detailSection.getByText(/^Span 明细：/).textContent()) ?? '';
        await spanRows.nth(1).click();
        await waitForLayoutSettled(page, 150);
        const span1Text = (await detailSection.getByText(/^Span 明细：/).textContent()) ?? '';
        expect(span0Text !== span1Text || span1Text !== beforeSpanClick).toBe(true);
      }
      await page.screenshot({ path: path.join(shotDir, 'real-09-trace-waterfall.png') });

      // 9. Single Bot Tokens tab + Global Tokens dashboard
      await detailSection.getByRole('tab', { name: 'Tokens 统计' }).click();
      await waitForLayoutSettled(page, 350);
      await header.getByRole('tab', { name: '全局 Tokens' }).click();
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(shotDir, 'real-10-global-tokens.png') });
      await header.getByRole('tab', { name: '拓扑工作台' }).click();
      await waitForLayoutSettled(page, 350);

      // 10. Read-only config: switch all 5 files + assert [secret] redaction and zero plaintext secrets
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      const configTablist = detailSection.getByRole('tablist', { name: '只读配置文件切换' });
      for (const tabName of ['bot.json', 'AGENTS.md', 'responsibilities.md', 'notes.md', 'memory/MEMORY.md']) {
        await configTablist.getByRole('tab', { name: tabName }).click();
        await waitForLayoutSettled(page, 200);
        const bodyText = (await detailSection.textContent()) ?? '';
        for (const leakPattern of SECRET_LEAK_PATTERNS) {
          expect(leakPattern.test(bodyText), `Secret leak matched ${leakPattern} in ${tabName}`).toBe(false);
        }
      }
      await configTablist.getByRole('tab', { name: 'bot.json' }).click();
      await waitForLayoutSettled(page, 250);
      await page.screenshot({ path: path.join(shotDir, 'real-11-readonly-config.png') });

      const botJsonCardText = (await detailSection.textContent()) ?? '';
      await detailSection.getByRole('button', { name: '原始 JSON' }).click();
      await waitForLayoutSettled(page, 200);
      const botJsonRawText = (await detailSection.textContent()) ?? '';
      await detailSection.getByRole('button', { name: '结构化卡片' }).click();

      const homeDir = os.homedir();
      expect(
        botJsonCardText.includes('[secret]') || botJsonRawText.includes('[secret]'),
        `Expected [secret] redaction indicator in readonly bot.json view, got card snippet: ${botJsonCardText.slice(0, 600)}`,
      ).toBe(true);
      expect(botJsonCardText).not.toContain('secrets//');
      expect(botJsonRawText).not.toContain('secrets//');
      expect(botJsonCardText).not.toContain(homeDir);
      expect(botJsonRawText).not.toContain(homeDir);

      // 11. Messages & events tab: inter-bot collaboration & external channel views + filters
      await detailSection.getByRole('tab', { name: '消息与事件流' }).click();
      await waitForLayoutSettled(page, 300);
      const interBotKeyword = detailSection.getByLabel('搜索跨 Bot 消息正文');
      await interBotKeyword.fill('DISPATCH');
      await waitForLayoutSettled(page, 200);
      await interBotKeyword.fill('');

      await detailSection.getByRole('button', { name: /^外部频道与原始事件/ }).click();
      await waitForLayoutSettled(page, 300);
      await detailSection.getByRole('button', { name: '消息视图 (gw_messages)' }).click();
      await waitForLayoutSettled(page, 200);
      await detailSection.getByRole('button', { name: '全量网关事件 (gw_events)' }).click();
      await waitForLayoutSettled(page, 250);
      await page.screenshot({ path: path.join(shotDir, 'real-12-messages-events.png') });

      // 12. Host Manager modal: data source section, local $POTS_HOME, ~/.ssh/config candidates
      await header.getByRole('button', { name: '主机管理' }).click();
      const hostDialog = page.locator('dialog[open]').filter({ hasText: '主机接入与受限宿主运维管理' });
      await expect(hostDialog).toBeVisible();
      await expect(hostDialog.getByText('数据源与本地 $POTS_HOME 路径')).toBeVisible();
      await expect(hostDialog.getByText('已接入主机列表')).toBeVisible();
      await expect(hostDialog.getByText('添加 SSH 远端主机')).toBeVisible();
      await waitForLayoutSettled(page, 350);
      const hostDialogText = (await hostDialog.textContent()) ?? '';
      expect(hostDialogText).not.toContain(homeDir);
      await page.screenshot({ path: path.join(shotDir, 'real-13-host-manager.png') });
      await hostDialog.getByLabel('关闭主机管理弹窗').click();
      await expect(hostDialog).toBeHidden();

      // 13. Click Restart Bot on real bot -> verify modal -> click Cancel (NEVER confirm)
      await detailSection.getByRole('button', { name: '重启 Bot' }).click();
      const confirmDialog = page.locator('dialog[open]').filter({ hasText: '确认重启 Bot' });
      await expect(confirmDialog).toBeVisible();
      await waitForLayoutSettled(page, 250);
      await page.screenshot({ path: path.join(shotDir, 'real-14-restart-cancel-modal.png') });
      await confirmDialog.getByRole('button', { name: '取消' }).click();
      await expect(confirmDialog).toBeHidden();

      session.assertNoErrors();
    } finally {
      await session.close();
    }
  });
});
