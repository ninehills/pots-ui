import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createPotsFixture, FIXTURE_CANARY_SECRETS } from '../fixtures/createPotsFixture.js';
import {
  getDocsImagesDir,
  getScreenshotDir,
  launchPotsElectron,
  waitForLayoutSettled,
} from './helpers/electronApp.js';

test.describe('Isolated fixture operations, empty-state guide, and Demo Mode showcase', () => {
  test('B1: executes real bot restart and gateway restart end-to-end inside isolated fixture $POTS_HOME', async () => {
    const shotDir = getScreenshotDir();
    const fixture = await createPotsFixture({
      prefix: 'pots-ui-e2e-ops-',
      withGateway: true,
      includeSecretCanaries: true,
    });

    const session = await launchPotsElectron({
      env: {
        POTS_UI_MODE: 'real',
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(header.getByRole('button', { name: '真实数据' })).toBeVisible({ timeout: 20_000 });
      await expect(sidebar.getByText('alpha-bot')).toBeVisible({ timeout: 20_000 });
      await expect(sidebar.getByText('beta-bot')).toBeVisible();

      // Verify zero canary leak and [secret] indicator in fixture readonly config
      await sidebar.locator('button').filter({ hasText: 'alpha-bot' }).first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible();
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      await expect(detailSection).toContainText('[secret]');
      const configText = (await detailSection.textContent()) ?? '';
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.secretFileContent);
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.openAiLikeToken);
      expect(configText).not.toContain(FIXTURE_CANARY_SECRETS.inlinePassword);

      // Restart single bot (alpha-bot) -> confirm -> wait for completion toast
      await detailSection.getByRole('button', { name: '重启 Bot' }).click();
      const botConfirmDialog = page.locator('dialog[open]').filter({ hasText: '确认重启 Bot' });
      await expect(botConfirmDialog).toBeVisible();
      await botConfirmDialog.getByRole('button', { name: '确认重启' }).click();

      await expect(page.getByText('alpha-bot 已完成重启')).toBeVisible({ timeout: 30_000 });
      await expect(detailSection.getByRole('button', { name: '重启 Bot' })).toBeEnabled({ timeout: 15_000 });
      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'fixture-01-restart-bot-done.png') });

      // Restart fixture gateway via Host Manager -> confirm -> verify new PID and toast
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

      await waitForLayoutSettled(page, 400);
      await page.screenshot({ path: path.join(shotDir, 'fixture-02-restart-gateway-done.png') });

      session.assertNoErrors();
    } finally {
      await session.close();
      await fixture.cleanup();
    }
  });

  test('B2: shows empty-state guide when local $POTS_HOME has no bots and switches cleanly into Demo Mode', async () => {
    const shotDir = getScreenshotDir();
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ui-e2e-empty-'));

    const session = await launchPotsElectron({
      env: {
        POTS_UI_MODE: 'real',
        POTS_UI_LOCAL_HOMES: emptyHome,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();

      await expect(page.getByText('当前未在本机发现运行中的 Pots Bot 实例')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: '重新扫描本机' })).toBeVisible();
      await expect(page.getByRole('button', { name: /进入多机只读演示模式/ })).toBeVisible();
      await waitForLayoutSettled(page, 350);
      await page.screenshot({ path: path.join(shotDir, 'empty-01-guide.png') });

      await page.getByRole('button', { name: /进入多机只读演示模式/ }).click();
      await expect(header.getByText('演示模式 (Demo)')).toBeVisible({ timeout: 15_000 });
      await expect(header.getByText('3 主机 · 14 Bots')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(14);

      session.assertNoErrors();
    } finally {
      await session.close();
      fs.rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  test('B3: captures all 7 sanitized open-source documentation screenshots in Demo Mode at 1440x900', async () => {
    const docsImgDir = getDocsImagesDir();
    const session = await launchPotsElectron({
      env: { POTS_UI_MODE: 'demo' },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      await expect(header.getByText('演示模式 (Demo)')).toBeVisible({ timeout: 20_000 });
      await expect(header.getByText('3 主机 · 14 Bots')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(14);

      // 1. topology-light.png
      await waitForLayoutSettled(page, 700);
      await page.screenshot({ path: path.join(docsImgDir, 'topology-light.png') });

      // 2. topology-dark.png
      await header.getByRole('button', { name: '切换至暗色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await waitForLayoutSettled(page, 500);
      await page.screenshot({ path: path.join(docsImgDir, 'topology-dark.png') });

      await header.getByRole('button', { name: '切换至亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await waitForLayoutSettled(page, 400);

      // 3. live-session-subagents.png (orchestrator-mba nested active + historical subagent tree)
      await sidebar.locator('button:has([title="orchestrator-mba"])').first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await expect(detailSection.getByText('子 Agent 任务树')).toBeVisible();
      await expect(detailSection.getByText('c-208')).toBeVisible();
      await expect(detailSection.getByText('c-209')).toBeVisible();
      await expect(detailSection.getByText('c-211')).toBeVisible();
      await detailSection.getByLabel('展开全宽沉浸模式').click();
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(docsImgDir, 'live-session-subagents.png') });

      // 4. subagent-drilldown-trace.png (nested subagent c-211 breadcrumb + linked gw_spans trace)
      const c211Row = detailSection.locator('div').filter({ hasText: 'c-211' }).filter({ has: page.getByRole('button', { name: '查看独立会话' }) }).last();
      await c211Row.getByRole('button', { name: '查看独立会话' }).click();
      const breadcrumbNav = detailSection.getByRole('navigation', { name: '子 Agent 祖先路径' });
      await expect(breadcrumbNav).toBeVisible({ timeout: 10_000 });
      await expect(breadcrumbNav).toContainText('c-208');
      await expect(breadcrumbNav).toContainText('c-209');
      await expect(breadcrumbNav).toContainText('c-211');
      await detailSection.getByRole('tab', { name: /^关联执行追踪/ }).click();
      await expect(detailSection.getByText('Span 层级树')).toBeVisible({ timeout: 10_000 });
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(docsImgDir, 'subagent-drilldown-trace.png') });

      // 5. conversation-history-tools.png (main conversation pages, thinking, pi-tool & agy-native JSON + tokens)
      await detailSection.getByRole('tab', { name: '主会话与分页' }).click();
      const firstToolCallCard = detailSection.getByText('工具调用明细').first();
      await expect(firstToolCallCard).toBeVisible({ timeout: 10_000 });
      await firstToolCallCard.scrollIntoViewIfNeeded();
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(docsImgDir, 'conversation-history-tools.png') });

      // 6. tokens-analytics.png (global tokens & prompt cache dashboard)
      await header.getByRole('tab', { name: '全局 Tokens' }).click();
      await waitForLayoutSettled(page, 500);
      await page.screenshot({ path: path.join(docsImgDir, 'tokens-analytics.png') });

      // 7. ssh-host-manager.png (host manager modal with data source switch, ~/.ssh/config candidates, and 3-step probe)
      await header.getByRole('tab', { name: '拓扑工作台' }).click();
      await waitForLayoutSettled(page, 300);
      await detailSection.getByLabel('关闭详情面板').click();
      await waitForLayoutSettled(page, 300);

      await header.getByRole('button', { name: '主机管理' }).click();
      const hostDialog = page.locator('dialog[open]').filter({ hasText: '主机接入与受限宿主运维管理' });
      await expect(hostDialog).toBeVisible();
      await hostDialog.getByRole('button', { name: /hk-prod/ }).click();
      await hostDialog.getByRole('button', { name: '测试连接', exact: true }).last().click();
      await expect(hostDialog.getByRole('button', { name: '确认添加并同步拓扑' })).toBeEnabled({ timeout: 15_000 });
      await waitForLayoutSettled(page, 450);
      await page.screenshot({ path: path.join(docsImgDir, 'ssh-host-manager.png') });

      session.assertNoErrors();
    } finally {
      await session.close();
    }
  });
});
