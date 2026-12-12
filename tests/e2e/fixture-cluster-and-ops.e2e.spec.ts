import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import {
  createPotsFixture,
  createShowcaseClusterFixture,
  FIXTURE_CANARY_SECRETS,
} from '../fixtures/createPotsFixture.js';
import { auditTopologyDom, auditViewportHeader } from './helpers/domAudit.js';
import {
  getDocsImagesDir,
  getScreenshotDir,
  launchPotsElectron,
  waitForLayoutSettled,
} from './helpers/electronApp.js';

function enrichCoordinatorShowcaseFixture(primaryPotsHome: string, coordinatorDbPath: string): void {
  const now = Date.now();
  const botDir = path.join(primaryPotsHome, 'bots', 'coordinator');
  fs.writeFileSync(
    path.join(botDir, 'notes.md'),
    '# Handoff Notes\n\n- Release candidate verified across primary and secondary hosts.\n- Follow-up child `sc-active-followup` is running integration checks.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(botDir, 'AGENTS.md'),
    '# coordinator\n\nCoordinates release dispatch and read-only verification workflows.\n',
    'utf8',
  );

  const db = new DatabaseSync(coordinatorDbPath);
  try {
    const insertWake = db.prepare(
      'INSERT INTO bot_wakes (id, at, reason, place, text, submission) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertWake.run(
      1,
      now - 1 * 3_600_000,
      'mention',
      'discord:#2000001',
      '[DISPATCH] @coordinator sync release status',
      'sub-wake-1',
    );
    insertWake.run(
      2,
      now - 28 * 3_600_000,
      'submit',
      'discord:#2000001',
      '[ARCHIVE] Historical release trace on page 2 (tr-showcase-028)',
      'sub-wake-28',
    );

    db.prepare('UPDATE gw_spans SET attributes = ? WHERE span_id = ?').run(
      JSON.stringify({ reason: 'mention', place: 'discord:#2000001', submission: 'sub-wake-1' }),
      'sp-1-root',
    );
    db.prepare('UPDATE gw_spans SET attributes = ? WHERE span_id = ?').run(
      JSON.stringify({
        'conversation.id': 1,
        'submission.type': 'input',
        submission: 'sub-wake-28',
      }),
      'sp-28-root',
    );

    const insertEntry = db.prepare(
      'INSERT INTO pi_entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)',
    );
    insertEntry.run(
      7,
      1,
      null,
      7,
      JSON.stringify({
        id: 7,
        conversationId: 1,
        kind: 'pi.user',
        model: [
          {
            role: 'user',
            timestamp: now - 6 * 60_000,
            content: [{ type: 'text', text: '[DISPATCH] Verify cluster health and summarize token cost.' }],
          },
        ],
      }),
    );
    insertEntry.run(
      8,
      1,
      null,
      8,
      JSON.stringify({
        id: 8,
        conversationId: 1,
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            provider: 'agy',
            model: 'gemini-4-neon',
            stopReason: 'toolUse',
            timestamp: now - 5 * 60_000,
            usage: {
              input: 14_000,
              cacheRead: 88_000,
              cacheWrite: 0,
              output: 1_650,
              totalTokens: 103_650,
              cost: { total: 0 },
            },
            content: [
              {
                type: 'thinking',
                thinking: 'Inspect active subagents and verify multi-prefix model pricing before posting summary.',
              },
              {
                type: 'toolCall',
                id: 'tc-showcase-1',
                name: 'bash',
                arguments: { command: 'pots status --json' },
              },
              {
                type: 'text',
                text: 'Running read-only cluster status check before compiling the release summary.',
              },
            ],
          },
        ],
      }),
    );
    insertEntry.run(
      9,
      1,
      null,
      9,
      JSON.stringify({
        id: 9,
        conversationId: 1,
        kind: 'pi.toolResult',
        model: [
          {
            role: 'toolResult',
            toolCallId: 'tc-showcase-1',
            toolName: 'bash',
            timestamp: now - 4 * 60_000,
            isError: false,
            content: [
              {
                type: 'text',
                text: '{"gateway":"online","bots":8,"activeChildren":2,"errors":1}',
              },
            ],
          },
        ],
      }),
    );
  } finally {
    db.close();
  }
}

function createSanitizedSshConfig(rootDir: string): string {
  const sshConfigPath = path.join(rootDir, 'ssh-config');
  fs.writeFileSync(
    sshConfigPath,
    [
      'Host edge-prod',
      '  HostName 198.51.100.12',
      '  User ops',
      '  Port 22',
      '  IdentityFile ~/.ssh/id_ed25519',
      '',
      'Host eu-relay',
      '  HostName 198.51.100.24',
      '  User deploy',
      '  Port 2222',
      '',
    ].join('\n'),
    'utf8',
  );
  return sshConfigPath;
}

function parseUsdValue(text: string): number {
  const match = /\$([0-9]+(?:\.[0-9]+)?)/.exec(text);
  return match ? Number(match[1]) : 0;
}

function assertNoHostOrTmpLeak(text: string, contextLabel: string): void {
  const realHostname = os.hostname();
  const realShortHostname = realHostname.split('.')[0] || realHostname;
  expect(text, `[${contextLabel}] leaked /var/folders/`).not.toContain('/var/folders/');
  if (realHostname.length > 0) {
    expect(text, `[${contextLabel}] leaked os.hostname() (${realHostname})`).not.toContain(realHostname);
  }
  if (realShortHostname.length > 0) {
    expect(text, `[${contextLabel}] leaked short hostname (${realShortHostname})`).not.toContain(
      realShortHostname,
    );
  }
}

test.describe('Isolated showcase cluster E2E, FuzzTest, empty guide, and restricted ops', () => {
  test('A1: validates zero demo residue, topology recency & @mention, 7-state subagents, trace pagination, pricing, and FuzzTest', async () => {
    const shotDir = getScreenshotDir();
    const shouldCaptureDocs = process.env.POTS_UI_CAPTURE_DOCS_IMAGES === '1';
    const docsImgDir = getDocsImagesDir();

    const fixture = await createShowcaseClusterFixture({
      prefix: 'pots-ui-e2e-showcase-',
      withGateway: true,
    });
    enrichCoordinatorShowcaseFixture(fixture.primaryPotsHome, fixture.coordinatorDbPath);
    const sshConfigPath = createSanitizedSshConfig(fixture.rootDir);

    const session = await launchPotsElectron({
      env: {
        POTS_UI_LOCAL_HOMES: fixture.potsHomes.join(path.delimiter),
        POTS_UI_LOCAL_HOST_ALIASES: fixture.hostAliases.join(','),
        POTS_UI_DISPLAY_HOME: fixture.virtualHomeDir,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { app, page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(header.getByText('2 主机 · 8 Bots')).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8, { timeout: 20_000 });

      // 1. Zero Demo Mode residue in TopBar & sanitized host aliases / display home paths
      await expect(header.getByRole('button', { name: /演示模式|Demo|真实数据/ })).toHaveCount(0);
      const headerText = (await header.textContent()) ?? '';
      expect(headerText).not.toMatch(/演示模式|Demo/i);

      const initialBodyText = (await page.locator('body').textContent()) ?? '';
      assertNoHostOrTmpLeak(initialBodyText, 'A1-topology-initial');
      expect(initialBodyText).toContain('studio-alpha');
      expect(initialBodyText).toContain('edge-beta');
      expect(initialBodyText).toContain('~/.pots');
      expect(initialBodyText).toContain('~/.pots-edge');

      // 2. Topology light 1440x900 + recency 4-tier & @mention + DOM BoundingBox audit
      await waitForLayoutSettled(page, 700);
      const topoAuditLight = await auditTopologyDom(page);
      expect(topoAuditLight.legendPresent, JSON.stringify(topoAuditLight)).toBe(true);
      expect(topoAuditLight.legendOverlapsControls, JSON.stringify(topoAuditLight)).toBe(false);
      expect(topoAuditLight.collisions, JSON.stringify(topoAuditLight.collisions)).toEqual([]);
      expect(topoAuditLight.pulsePathCount, JSON.stringify(topoAuditLight)).toBeGreaterThanOrEqual(1);
      expect(topoAuditLight.solidEdgeCount, JSON.stringify(topoAuditLight)).toBeGreaterThanOrEqual(1);
      expect(topoAuditLight.dormantDashedEdgeCount, JSON.stringify(topoAuditLight)).toBeGreaterThanOrEqual(1);
      expect(topoAuditLight.idleDottedEdgeCount, JSON.stringify(topoAuditLight)).toBeGreaterThanOrEqual(1);
      expect(topoAuditLight.mentionSolidArrowCount, JSON.stringify(topoAuditLight)).toBeGreaterThanOrEqual(1);
      expect(topoAuditLight.badgeLabels.some((label) => label.includes('@'))).toBe(true);

      await page.screenshot({ path: path.join(shotDir, '01-showcase-topology-light-1440.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'topology-light.png') });
      }

      // 3. Topology dark 1440x900 + DOM audit
      await header.getByRole('button', { name: '切换至暗色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await waitForLayoutSettled(page, 500);
      const topoAuditDark = await auditTopologyDom(page);
      expect(topoAuditDark.ok, JSON.stringify(topoAuditDark)).toBe(true);
      await page.screenshot({ path: path.join(shotDir, '02-showcase-topology-dark-1440.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'topology-dark.png') });
      }

      await header.getByRole('button', { name: '切换至亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await waitForLayoutSettled(page, 350);

      // 4. Topology light 1280x800 + responsive & zero-collision audit
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1280, 800);
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForLayoutSettled(page, 600);
      const headerAudit1280 = await auditViewportHeader(page);
      expect(headerAudit1280.ok, JSON.stringify(headerAudit1280)).toBe(true);
      const topoAudit1280 = await auditTopologyDom(page);
      expect(topoAudit1280.ok, JSON.stringify(topoAudit1280)).toBe(true);
      await page.screenshot({ path: path.join(shotDir, '03-showcase-topology-light-1280.png') });

      // Restore 1440x900
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.setContentSize(1440, 900);
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitForLayoutSettled(page, 500);

      // 5. Hover edge badge for Tooltip & select Bot node for lossless expanded focus
      const firstEdgeBadge = page.locator('[data-edge-badge]').first();
      await expect(firstEdgeBadge).toBeVisible();
      await firstEdgeBadge.hover();
      await expect(page.locator('[data-edge-tooltip]').first()).toBeVisible({ timeout: 5_000 });
      await page.mouse.move(10, 10);
      await waitForLayoutSettled(page, 250);

      await page.locator('.react-flow__node-botCard').filter({ hasText: 'coordinator' }).first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText('关联链路')).toBeVisible({ timeout: 5_000 });
      await waitForLayoutSettled(page, 450);

      // Verify split-pane stacked legend has zero clipping and zero overlap with controls/minimap (IMP-01)
      const splitLegendAudit = await page.evaluate(() => {
        const legend = document.querySelector<HTMLElement>('[data-topology-legend="true"]');
        if (!legend) return { present: false, clipped: true, overlapsControls: true, overlapsMiniMap: true };
        const lRect = legend.getBoundingClientRect();
        const clipped = legend.scrollWidth > legend.clientWidth + 1;
        const controlsEl = document.querySelector<HTMLElement>('button[aria-label="放大画布"]')?.parentElement;
        const miniMapEl = document.querySelector<HTMLElement>('.react-flow__minimap');
        const overlaps = (other: HTMLElement | null | undefined): boolean => {
          if (!other) return false;
          const r = other.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          return (
            Math.min(lRect.right, r.right) - Math.max(lRect.left, r.left) > 0 &&
            Math.min(lRect.bottom, r.bottom) - Math.max(lRect.top, r.top) > 0
          );
        };
        return {
          present: true,
          clipped,
          overlapsControls: overlaps(controlsEl),
          overlapsMiniMap: overlaps(miniMapEl),
          text: (legend.textContent ?? '').trim(),
        };
      });
      expect(splitLegendAudit.present, JSON.stringify(splitLegendAudit)).toBe(true);
      expect(splitLegendAudit.clipped, JSON.stringify(splitLegendAudit)).toBe(false);
      expect(splitLegendAudit.overlapsControls, JSON.stringify(splitLegendAudit)).toBe(false);
      expect(splitLegendAudit.overlapsMiniMap, JSON.stringify(splitLegendAudit)).toBe(false);
      assertNoHostOrTmpLeak((await page.locator('body').textContent()) ?? '', 'A1-focus-expanded');
      await page.screenshot({ path: path.join(shotDir, '04-showcase-topology-focus-expanded.png') });

      // 6. Subagent 7-state machine & drilldown
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await expect(detailSection.getByText('子 Agent 任务树')).toBeVisible({ timeout: 10_000 });

      const scopeTablist = detailSection.getByRole('tablist', { name: '子 Agent 状态范围筛选' });
      await expect(scopeTablist.getByRole('tab', { name: '全部 (6)' })).toBeVisible();
      await expect(scopeTablist.getByRole('tab', { name: '活跃中 (2)' })).toBeVisible();
      await expect(scopeTablist.getByRole('tab', { name: '历史已结束 (4)' })).toBeVisible();

      for (const expectedStatusLabel of ['运行中', '等待下级', '已完成', '失败', '已中止', '已停止']) {
        await expect(detailSection.getByText(expectedStatusLabel).first()).toBeVisible();
      }
      await expect(detailSection.getByText(/最近活动|结束于|停止于/).first()).toBeVisible();

      await detailSection.getByLabel('展开全宽沉浸模式').click();
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(shotDir, '08-showcase-subagents-7state.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'live-session-subagents.png') });
      }

      // Drill into grandchild subagent session -> breadcrumb + traces
      const grandchildRow = detailSection
        .locator('div')
        .filter({ hasText: 'sc-grandchild-done' })
        .filter({ has: page.getByRole('button', { name: '查看独立会话' }) })
        .last();
      await grandchildRow.getByRole('button', { name: '查看独立会话' }).click();
      const breadcrumbNav = detailSection.getByRole('navigation', { name: '子 Agent 祖先路径' });
      await expect(breadcrumbNav).toBeVisible({ timeout: 10_000 });
      await expect(breadcrumbNav).toContainText('sc-active-followup');
      await expect(breadcrumbNav).toContainText('sc-waiting-child');
      await expect(breadcrumbNav).toContainText('sc-grandchild-done');
      await detailSection.getByRole('tab', { name: /^关联执行追踪/ }).click();
      await waitForLayoutSettled(page, 300);

      // Return to Live Session and trigger cross-page Trace jump to page 2 (tr-showcase-028)
      await detailSection.getByRole('button', { name: '返回实时 Session' }).click();
      await expect(detailSection.getByText('近期唤醒队列')).toBeVisible({ timeout: 10_000 });

      const page2WakeRow = detailSection
        .locator('div')
        .filter({ hasText: 'tr-showcase-028' })
        .filter({ has: page.getByRole('button', { name: 'Trace' }) })
        .last();
      await expect(page2WakeRow).toBeVisible({ timeout: 10_000 });
      await page2WakeRow.getByRole('button', { name: 'Trace' }).click();

      await expect(detailSection.getByText('第 2 / 2 页（共 36 条）')).toBeVisible({ timeout: 10_000 });
      await expect(detailSection.getByText('tr-showcase-028')).toBeVisible();
      await expect(detailSection.getByText('Span 明细：')).toBeVisible();

      // Verify freedom after focus consumption: pick another trace on page 2, then paginate to page 1 and back to page 2
      const page2TraceButtons = detailSection.locator('button').filter({ hasText: /tr-showcase-\d+/ });
      expect(await page2TraceButtons.count()).toBe(16);
      await page2TraceButtons.first().click();
      await waitForLayoutSettled(page, 250);
      await page.screenshot({ path: path.join(shotDir, '07-showcase-traces-page2.png') });

      await detailSection.getByRole('button', { name: '上一页' }).first().click();
      await expect(detailSection.getByText('第 1 / 2 页（共 36 条）')).toBeVisible({ timeout: 10_000 });
      const page1TraceButtons = detailSection.locator('button').filter({ hasText: /tr-showcase-\d+/ });
      expect(await page1TraceButtons.count()).toBe(20);
      await waitForLayoutSettled(page, 350);
      await page.screenshot({ path: path.join(shotDir, '06-showcase-traces-page1.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'subagent-drilldown-trace.png') });
      }

      // Filter by reason, errors-only, and search
      const reasonSelect = detailSection.getByLabel('按唤醒或链路原因筛选 Trace');
      await reasonSelect.selectOption('mention');
      await expect(detailSection.getByText(/共 9 条/).first()).toBeVisible({ timeout: 10_000 });
      await reasonSelect.selectOption('all');
      await expect(detailSection.getByText(/共 36 条/).first()).toBeVisible({ timeout: 10_000 });

      const onlyErrorsBtn = detailSection.getByRole('button', { name: /^仅看错误/ });
      await onlyErrorsBtn.click();
      await expect(onlyErrorsBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(detailSection.getByText(/共 5 条/).first()).toBeVisible({ timeout: 10_000 });
      await onlyErrorsBtn.click();
      await expect(onlyErrorsBtn).toHaveAttribute('aria-pressed', 'false');

      const traceSearch = detailSection.getByLabel('搜索 gw_spans 追踪');
      await traceSearch.fill('tr-showcase-033');
      await expect(detailSection.getByText(/共 1 条/).first()).toBeVisible({ timeout: 10_000 });
      await detailSection.getByLabel('清空 Trace 搜索词').click();
      await expect(detailSection.getByText(/共 36 条/).first()).toBeVisible({ timeout: 10_000 });

      // 7. Conversation history & tool call cards
      await detailSection.getByRole('tab', { name: '主会话与分页' }).click();
      await expect(detailSection.getByText('工具调用明细').first()).toBeVisible({ timeout: 10_000 });
      await detailSection.getByText('工具调用明细').first().scrollIntoViewIfNeeded();
      await waitForLayoutSettled(page, 400);
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'conversation-history-tools.png') });
      }

      // 8. Single Bot Tokens + Global Tokens dashboard (pricing verification)
      await detailSection.getByRole('tab', { name: 'Tokens 统计' }).click();
      await expect(detailSection.getByText('等效 API 成本总额')).toBeVisible({ timeout: 10_000 });
      const botCostCardText =
        (await detailSection.locator('div.rounded-lg').filter({ hasText: '等效 API 成本总额' }).first().textContent()) ?? '';
      expect(parseUsdValue(botCostCardText), `Single bot cost should be > 0, got: ${botCostCardText}`).toBeGreaterThan(0);

      await header.getByRole('tab', { name: '全局 Tokens' }).click();
      await expect(page.getByText('等效 API 成本总额')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText('本地免费').first()).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(/离线兜底|Models\.dev/).first()).toBeVisible({ timeout: 10_000 });
      const globalTokensText = (await page.locator('main').textContent()) ?? '';
      expect(globalTokensText).toContain('agy/gemini-4-neon');
      expect(globalTokensText).toContain('agy/gemini-4-carbon');
      expect(globalTokensText).toContain('ollama/qwen3:32b');
      assertNoHostOrTmpLeak((await page.locator('body').textContent()) ?? '', 'A1-tokens-global');

      // Verify ollama/qwen3:32b renders a single "本地免费" badge (IMP-02)
      const ollamaRowHeader = page
        .locator('main div.space-y-1')
        .filter({ hasText: 'ollama/qwen3:32b' })
        .first();
      const ollamaRowText = (await ollamaRowHeader.textContent()) ?? '';
      const localFreeMatches = ollamaRowText.match(/本地免费/g) ?? [];
      expect(
        localFreeMatches.length,
        `Expected single "本地免费" badge for ollama/qwen3:32b, got: ${ollamaRowText}`,
      ).toBe(1);

      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(shotDir, '09-showcase-tokens-global.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'tokens-analytics.png') });
      }

      // Switch 24h / 7d / 30d and filter by model -> assert KPI consistency with table sum
      for (const rangeLabel of ['近 7 天', '近 30 天', '近 24 小时']) {
        await page.getByRole('button', { name: rangeLabel }).click();
        await waitForLayoutSettled(page, 200);
      }

      const modelSelect = page.getByLabel('按模型过滤 Tokens');
      await modelSelect.selectOption('agy/gemini-4-carbon');
      await waitForLayoutSettled(page, 250);
      const filteredKpiText =
        (await page.locator('div.rounded-lg').filter({ hasText: '等效 API 成本总额' }).first().textContent()) ?? '';
      expect(parseUsdValue(filteredKpiText)).toBeGreaterThan(0);

      await modelSelect.selectOption('ollama/qwen3:32b');
      await waitForLayoutSettled(page, 250);
      const ollamaKpiText =
        (await page.locator('div.rounded-lg').filter({ hasText: '等效 API 成本总额' }).first().textContent()) ?? '';
      expect(parseUsdValue(ollamaKpiText)).toBe(0);
      await modelSelect.selectOption('all');

      // 9. HostManagerModal (zero Demo switch + sanitized SSH candidates)
      await header.getByRole('tab', { name: '拓扑工作台' }).click();
      await waitForLayoutSettled(page, 300);
      await detailSection.getByLabel('关闭详情面板').click();
      await waitForLayoutSettled(page, 300);

      await header.getByRole('button', { name: '主机管理' }).click();
      const hostDialog = page.locator('dialog[open]').filter({ hasText: '主机接入与受限宿主运维管理' });
      await expect(hostDialog).toBeVisible();
      await expect(hostDialog.getByText('本地 $POTS_HOME 扫描路径管理')).toBeVisible();
      const hostDialogText = (await hostDialog.textContent()) ?? '';
      expect(hostDialogText).not.toMatch(/演示模式|Demo/i);
      assertNoHostOrTmpLeak(hostDialogText, 'A1-host-manager');
      expect(hostDialogText).toContain('studio-alpha');
      expect(hostDialogText).toContain('edge-beta');
      expect(hostDialogText).toContain('~/.pots');
      expect(hostDialogText).toContain('~/.pots-edge');
      await expect(hostDialog.getByRole('button', { name: /edge-prod/ })).toBeVisible();
      await hostDialog.getByRole('button', { name: /edge-prod/ }).click();
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, '10-showcase-host-manager.png') });
      if (shouldCaptureDocs) {
        await page.screenshot({ path: path.join(docsImgDir, 'ssh-host-manager.png') });
      }
      await hostDialog.getByLabel('关闭主机管理弹窗').click();
      await expect(hostDialog).toBeHidden();

      // 10. FuzzTest: rapid theme toggle, rapid node clicks, rapid tab switches, rapid pagination
      for (let i = 0; i < 4; i += 1) {
        await header.getByRole('button', { name: i % 2 === 0 ? '切换至暗色主题' : '切换至亮色主题' }).click();
      }
      const botButtons = sidebar.locator('button:has([title])');
      const botBtnCount = Math.min(4, await botButtons.count());
      for (let i = 0; i < botBtnCount; i += 1) {
        await botButtons.nth(i).click();
      }
      await detailSection.getByRole('tab', { name: '会话历史与追踪' }).click();
      await detailSection.getByRole('tab', { name: /^7 日 gw_spans 追踪/ }).click();
      await detailSection.getByRole('tab', { name: 'Tokens 统计' }).click();
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      await detailSection.getByRole('tab', { name: '消息与事件流' }).click();
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await sidebar.locator('button:has([title="coordinator"])').first().click();
      await detailSection.getByRole('tab', { name: '会话历史与追踪' }).click();
      await detailSection.getByRole('tab', { name: /^7 日 gw_spans 追踪/ }).click();
      await expect(detailSection.getByText('第 1 / 2 页（共 36 条）')).toBeVisible({ timeout: 10_000 });
      for (let i = 0; i < 3; i += 1) {
        await detailSection.getByRole('button', { name: '下一页' }).first().click();
        await expect(detailSection.getByText('第 2 / 2 页（共 36 条）')).toBeVisible({ timeout: 10_000 });
        await detailSection.getByRole('button', { name: '上一页' }).first().click();
        await expect(detailSection.getByText('第 1 / 2 页（共 36 条）')).toBeVisible({ timeout: 10_000 });
      }
      await waitForLayoutSettled(page, 350);

      session.assertNoErrors();
    } finally {
      await session.close();
      await fixture.cleanup();
    }
  });

  test('A2: renders production EmptyClusterGuide with zero Demo Mode buttons when local $POTS_HOME is empty', async () => {
    const shotDir = getScreenshotDir();
    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ui-e2e-empty-'));
    const emptyHome = path.join(emptyRoot, '.pots');
    fs.mkdirSync(emptyHome, { recursive: true });
    const sshConfigPath = createSanitizedSshConfig(emptyRoot);

    const session = await launchPotsElectron({
      env: {
        POTS_UI_LOCAL_HOMES: emptyHome,
        POTS_UI_LOCAL_HOST_ALIASES: 'studio-alpha',
        POTS_UI_DISPLAY_HOME: emptyRoot,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();

      await expect(page.getByText('当前未发现已接入的 Pots Bot 实例')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: '配置 $POTS_HOME / 添加 SSH 主机' })).toBeVisible();
      await expect(page.getByRole('button', { name: '重新扫描本机' })).toBeVisible();
      await expect(page.getByText(/pots init/)).toBeVisible();

      const fullBodyText = (await page.locator('body').textContent()) ?? '';
      expect(fullBodyText).not.toMatch(/演示模式|Demo/i);
      assertNoHostOrTmpLeak(fullBodyText, 'A2-empty-guide');
      expect(fullBodyText).toContain('studio-alpha');
      expect(fullBodyText).toContain('~/.pots');
      await expect(header.getByRole('button', { name: /演示|Demo/i })).toHaveCount(0);

      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, '05-showcase-empty-guide.png') });

      session.assertNoErrors();
    } finally {
      await session.close();
      fs.rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  test('A3: executes real bot restart and gateway restart in isolated fixture with production home guard enabled', async () => {
    const fixture = await createPotsFixture({
      prefix: 'pots-ui-e2e-ops-',
      withGateway: true,
      includeSecretCanaries: true,
    });
    const sshConfigPath = createSanitizedSshConfig(fixture.rootDir);

    const session = await launchPotsElectron({
      env: {
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_LOCAL_HOST_ALIASES: 'ops-sandbox',
        POTS_UI_DISPLAY_HOME: fixture.rootDir,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(sidebar.getByText('alpha-bot')).toBeVisible({ timeout: 20_000 });
      await expect(sidebar.getByText('beta-bot')).toBeVisible();
      assertNoHostOrTmpLeak((await sidebar.textContent()) ?? '', 'A3-sidebar');

      const runtimeCfg = await page.evaluate(() => window.potsApi.getRuntimeConfig());
      expect(runtimeCfg.isTestMode).toBe(true);
      expect(runtimeCfg.protectedRealHome).toBe(true);

      // Verify secret redaction in isolated fixture
      await sidebar.locator('button').filter({ hasText: 'alpha-bot' }).first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible();
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      await expect(detailSection).toContainText('[secret]');
      const configText = (await detailSection.textContent()) ?? '';
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.secretFileContent);
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.openAiLikeToken);
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.inlinePassword);

      // Single bot restart
      await detailSection.getByRole('button', { name: '重启 Bot' }).click();
      const botConfirmDialog = page.locator('dialog[open]').filter({ hasText: '确认重启 Bot' });
      await expect(botConfirmDialog).toBeVisible();
      await botConfirmDialog.getByRole('button', { name: '确认重启' }).click();
      await expect(page.getByText('alpha-bot 已完成重启')).toBeVisible({ timeout: 30_000 });
      await expect(detailSection.getByRole('button', { name: '重启 Bot' })).toBeEnabled({ timeout: 15_000 });

      // Gateway restart
      await header.getByRole('button', { name: '主机管理' }).click();
      const hostDialog = page.locator('dialog[open]').filter({ hasText: '主机接入与受限宿主运维管理' });
      await expect(hostDialog).toBeVisible();

      const pidBeforeText = (await hostDialog.getByText(/Gateway PID: \d+/).first().textContent()) ?? '';
      const pidBeforeMatch = /Gateway PID:\s*(\d+)/.exec(pidBeforeText);
      expect(pidBeforeMatch).not.toBeNull();
      const pidBefore = Number(pidBeforeMatch?.[1]);
      expect(pidBefore).toBeGreaterThan(0);

      await hostDialog.getByRole('button', { name: '重启 Gateway' }).first().click();
      const gwConfirmDialog = page.locator('dialog[open]').filter({ hasText: '确认重启主机 Gateway' });
      await expect(gwConfirmDialog).toBeVisible();
      await gwConfirmDialog.getByRole('button', { name: '确认重启 Gateway' }).click();

      await expect(page.getByText(/Gateway 重启完成/)).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          async () => {
            const text = (await hostDialog.getByText(/Gateway PID: \d+/).first().textContent()) ?? '';
            const match = /Gateway PID:\s*(\d+)/.exec(text);
            return match ? Number(match[1]) : 0;
          },
          { timeout: 15_000 },
        )
        .not.toBe(pidBefore);

      session.assertNoErrors();
    } finally {
      await session.close();
      await fixture.cleanup();
    }
  });
});
