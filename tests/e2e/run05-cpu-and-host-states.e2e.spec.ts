import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  createPotsFixture,
  createShowcaseClusterFixture,
} from '../fixtures/createPotsFixture.js';
import { auditTopologyDom } from './helpers/domAudit.js';
import { launchPotsElectron, waitForLayoutSettled } from './helpers/electronApp.js';

function getRun05ScreenshotDir(): string | null {
  const override = process.env.POTS_UI_RUN05_SCREENSHOT_DIR?.trim();
  if (!override) return null;
  const dir = path.resolve(override);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function maybeCaptureRun05Screenshot(
  page: Page,
  filename: string,
  options?: { readonly clip?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } },
): Promise<void> {
  const dir = getRun05ScreenshotDir();
  if (!dir) return;
  await page.screenshot({
    path: path.join(dir, filename),
    ...(options?.clip ? { clip: options.clip } : {}),
  });
}

function assertNoPrivateLeak(text: string, label: string): void {
  const realHostname = os.hostname();
  const shortHostname = realHostname.split('.')[0] || realHostname;
  expect(text, `[${label}] leaked /var/folders/`).not.toContain('/var/folders/');
  expect(text, `[${label}] leaked /private/var/`).not.toContain('/private/var/');
  if (realHostname.length > 0) {
    expect(text, `[${label}] leaked hostname ${realHostname}`).not.toContain(realHostname);
  }
  if (shortHostname.length > 0) {
    expect(text, `[${label}] leaked short hostname ${shortHostname}`).not.toContain(shortHostname);
  }
}

async function focusElectronWindow(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid;
  if (process.platform === 'darwin' && pid) {
    try {
      execFileSync(
        'osascript',
        [
          '-e',
          `tell application "System Events" to set frontmost of first process whose unix id is ${pid} to true`,
        ],
        { encoding: 'utf8', timeout: 3000 },
      );
    } catch {
      // Fallback to Electron focus API when System Events automation is unavailable
    }
  }
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    if (typeof electronApp.isHidden === 'function' && electronApp.isHidden()) {
      electronApp.show();
    }
    electronApp.focus({ steal: true });
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

function insertFixtureChannelMessage(
  dbPath: string,
  marker: string,
  seqId: number,
  atMs: number,
): void {
  const db = new DatabaseSync(dbPath);
  try {
    const address = `discord:#1000001/run05-${seqId}`;
    const text = `[DISPATCH] @alpha-bot ${marker}`;
    db.prepare(
      'INSERT INTO gw_messages (address, channel, place, person, from_me, mentions_me, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(address, 'discord', 'discord:#1000001', 'discord:@bot-beta-bot', 0, 1, text, atMs);
    db.prepare(
      'INSERT INTO gw_events (channel, kind, at, place, message, person, from_me, mentions_me, text, raw, wake) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'discord',
      'message',
      atMs,
      'discord:#1000001',
      address,
      'discord:@bot-beta-bot',
      0,
      1,
      text,
      '{}',
      'mention',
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
      'Host edge-staging',
      '  HostName 198.51.100.40',
      '  User ops',
      '  Port 22',
      '  IdentityFile ~/.ssh/id_ed25519',
      '',
    ].join('\n'),
    'utf8',
  );
  return sshConfigPath;
}

test.describe('Run 05: CPU animation idle/hover, core interactions, window-activity refresh, and host collection states', () => {
  test('R1: verifies finite entrance pulse settling, hover interactive pulse activation, and smooth core interactions', async () => {
    const fixture = await createShowcaseClusterFixture({
      prefix: 'pots-ui-e2e-run05-r1-',
      withGateway: true,
    });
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

      await expect(header.getByText('2 主机 · 8 Bots')).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8, { timeout: 20_000 });
      await focusElectronWindow(app);
      await page.mouse.move(4, 4);
      await waitForLayoutSettled(page, 600);

      // 1. Audit DOM & verify pulse paths exist while finite animations settle to 0 running infinite animations
      const initialAudit = await auditTopologyDom(page);
      expect(initialAudit.ok, JSON.stringify(initialAudit)).toBe(true);
      expect(initialAudit.pulsePathCount).toBeGreaterThanOrEqual(1);
      expect(initialAudit.collisions).toEqual([]);

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const anims = document.getAnimations();
              const runningAll = anims.filter((a) => a.playState === 'running');
              const runningInfinite = runningAll.filter((a) => {
                const timing = a.effect?.getTiming();
                return timing?.iterations === Infinity;
              });
              return {
                runningAll: runningAll.length,
                runningInfinite: runningInfinite.length,
              };
            }),
          { timeout: 10_000, intervals: [400, 600, 800] },
        )
        .toEqual({ runningAll: 0, runningInfinite: 0 });

      const activeBadgeDotCount = await page
        .locator('[data-edge-badge][data-recency="active"] span.rounded-full')
        .count();
      expect(activeBadgeDotCount).toBeGreaterThanOrEqual(1);

      assertNoPrivateLeak((await page.locator('body').textContent()) ?? '', 'R1-light-idle');
      await maybeCaptureRun05Screenshot(page, '01-topology-light-idle.png');

      // 2. Dark theme idle state capture
      await header.getByRole('button', { name: '切换至暗色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await waitForLayoutSettled(page, 450);
      await maybeCaptureRun05Screenshot(page, '02-topology-dark-idle.png');

      await header.getByRole('button', { name: '切换至亮色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await waitForLayoutSettled(page, 400);

      // 3. Hover active edge badge and connected Bot card -> interactive pulse class & infinite animation activate
      const activeEdgeBadge = page.locator('[data-edge-badge][data-recency="active"]').first();
      await expect(activeEdgeBadge).toBeVisible();
      await activeEdgeBadge.hover();
      await expect
        .poll(
          () =>
            page.evaluate(() => ({
              interactiveCount: document.querySelectorAll(
                'path.pots-edge-pulse.pots-edge-pulse--interactive',
              ).length,
              tooltipCount: document.querySelectorAll('[data-edge-tooltip]').length,
            })),
          { timeout: 5_000 },
        )
        .toEqual({ interactiveCount: 1, tooltipCount: 1 });

      const coordinatorCard = page
        .locator('.react-flow__node-botCard')
        .filter({ hasText: 'coordinator' })
        .first();
      await expect(coordinatorCard).toBeVisible();
      await coordinatorCard.hover();
      await waitForLayoutSettled(page, 300);

      const hoverState = await page.evaluate(() => {
        const interactivePaths = Array.from(
          document.querySelectorAll<SVGPathElement>('path.pots-edge-pulse.pots-edge-pulse--interactive'),
        );
        const runningInteractive = interactivePaths.filter((el) =>
          el.getAnimations().some((anim) => {
            const timing = anim.effect?.getTiming();
            return timing?.iterations === Infinity && anim.playState === 'running';
          }),
        );
        const infiniteInteractive = interactivePaths.filter((el) =>
          el.getAnimations().some((anim) => anim.effect?.getTiming()?.iterations === Infinity),
        );
        return {
          windowActivity: document.documentElement.dataset.windowActivity ?? null,
          interactiveCount: interactivePaths.length,
          runningInteractiveCount: runningInteractive.length,
          infiniteInteractiveCount: infiniteInteractive.length,
        };
      });

      expect(hoverState.interactiveCount, JSON.stringify(hoverState)).toBeGreaterThanOrEqual(1);
      expect(hoverState.infiniteInteractiveCount, JSON.stringify(hoverState)).toBeGreaterThanOrEqual(1);
      if (hoverState.windowActivity === 'active') {
        expect(hoverState.runningInteractiveCount, JSON.stringify(hoverState)).toBeGreaterThanOrEqual(1);
      }

      await maybeCaptureRun05Screenshot(page, '03-topology-hover-pulse.png');

      // Move pointer away -> interactive pulse class removed and infinite animations stop
      await page.mouse.move(4, 4);
      await waitForLayoutSettled(page, 350);

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const interactiveCount = document.querySelectorAll(
                'path.pots-edge-pulse.pots-edge-pulse--interactive',
              ).length;
              const runningInfinite = document.getAnimations().filter((a) => {
                const timing = a.effect?.getTiming();
                return a.playState === 'running' && timing?.iterations === Infinity;
              }).length;
              return { interactiveCount, runningInfinite };
            }),
          { timeout: 5_000 },
        )
        .toEqual({ interactiveCount: 0, runningInfinite: 0 });

      // 4. Core canvas interactions: zoom in/out, fit view, pan drag
      const zoomReadout = page.locator('button[aria-label="放大画布"]').locator('..').locator('span.tabular-nums, span.font-mono-tech').first();
      const zoomBefore = (await zoomReadout.textContent())?.trim() ?? '';
      await page.getByRole('button', { name: '放大画布' }).click();
      await waitForLayoutSettled(page, 300);
      const zoomAfterIn = (await zoomReadout.textContent())?.trim() ?? '';
      expect(zoomAfterIn).not.toBe(zoomBefore);

      await page.getByRole('button', { name: '缩小画布' }).click();
      await waitForLayoutSettled(page, 300);
      await page.getByRole('button', { name: '复位' }).click();
      await waitForLayoutSettled(page, 350);

      const viewportTransformBefore = await page
        .locator('.react-flow__viewport')
        .evaluate((el) => (el as HTMLElement).style.transform);
      const paneBox = await page.locator('.react-flow__pane').boundingBox();
      expect(paneBox).not.toBeNull();
      if (paneBox) {
        const dragStartX = paneBox.x + 28;
        const dragStartY = paneBox.y + 120;
        await page.mouse.move(dragStartX, dragStartY);
        await page.mouse.down();
        await page.mouse.move(dragStartX + 70, dragStartY + 40, { steps: 6 });
        await page.mouse.up();
      }
      await waitForLayoutSettled(page, 250);
      const viewportTransformAfter = await page
        .locator('.react-flow__viewport')
        .evaluate((el) => (el as HTMLElement).style.transform);
      expect(viewportTransformAfter).not.toBe(viewportTransformBefore);
      await page.getByRole('button', { name: '复位' }).click();
      await waitForLayoutSettled(page, 300);

      // 5. Filters in TopBar & Canvas
      await page.locator('main').getByRole('button', { name: /studio-alpha/ }).first().click();
      await waitForLayoutSettled(page, 250);
      await page.getByLabel('按频道筛选').selectOption('discord');
      await waitForLayoutSettled(page, 200);
      await page.getByLabel('按运行状态筛选').selectOption('working');
      await waitForLayoutSettled(page, 200);
      await page.getByRole('button', { name: '清除筛选' }).click();
      await waitForLayoutSettled(page, 250);

      // 6. Click Channel endpoint -> Channel Overview panel
      const firstChannelNode = page.locator('.react-flow__node-channel').first();
      await expect(firstChannelNode).toBeVisible();
      await firstChannelNode.click();
      await expect(page.locator('section[aria-label="频道端点接入概览面板"]')).toBeVisible({ timeout: 10_000 });
      await page.getByRole('button', { name: '关闭频道概览面板' }).click();
      await waitForLayoutSettled(page, 300);

      // 7. Click edge badge -> jumps directly to Bot Messages tab
      const activeBadge = page.locator('[data-edge-badge][data-recency="active"]').first();
      await expect(activeBadge).toBeVisible();
      await activeBadge.dispatchEvent('click');
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible({ timeout: 10_000 });
      await expect(detailSection.getByRole('tab', { name: '消息与事件流' })).toHaveAttribute(
        'aria-selected',
        'true',
      );

      // 8. Switch across all Bot detail tabs
      await detailSection.getByRole('tab', { name: '实时 Session' }).click();
      await expect(detailSection.getByText('子 Agent 任务树')).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: '会话历史与追踪' }).click();
      await detailSection.getByRole('tab', { name: /^7 日 gw_spans 追踪/ }).click();
      await expect(detailSection.getByText(/第 \d+ \/ \d+ 页/).first()).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: 'Tokens 统计' }).click();
      await expect(detailSection.getByText('等效 API 成本总额')).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: '只读配置' }).click();
      await expect(detailSection.getByText(/bot\.json|记忆/).first()).toBeVisible({ timeout: 10_000 });

      session.assertNoErrors();
    } finally {
      await session.close();
      await fixture.cleanup();
    }
  });

  test('R2: verifies active 5s auto-poll, manual scan refresh, hidden pause, and <1.5s instant refresh on foreground resume', async () => {
    const fixture = await createPotsFixture({
      prefix: 'pots-ui-e2e-run05-r2-',
      withGateway: true,
      includeSecretCanaries: false,
    });
    const sshConfigPath = createSanitizedSshConfig(fixture.rootDir);

    const session = await launchPotsElectron({
      env: {
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_LOCAL_HOST_ALIASES: 'studio-refresh',
        POTS_UI_DISPLAY_HOME: fixture.rootDir,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { app, page } = session;
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');
      await expect(sidebar.getByText('alpha-bot')).toBeVisible({ timeout: 20_000 });

      await sidebar.locator('button').filter({ hasText: 'alpha-bot' }).first().click();
      const detailSection = page.locator('section[aria-label$="详情工作区"]');
      await expect(detailSection).toBeVisible({ timeout: 10_000 });
      await detailSection.getByRole('tab', { name: '消息与事件流' }).click();
      await expect(detailSection.getByText('please verify build').first()).toBeVisible({ timeout: 10_000 });

      // 1. Active foreground 5s auto-poll verification
      await focusElectronWindow(app);
      await expect
        .poll(
          () => page.evaluate(() => document.documentElement.dataset.windowActivity ?? ''),
          { timeout: 5_000 },
        )
        .toBe('active');

      const autoPollToken = 'RUN05-AUTO-POLL-SYNC-OK';
      insertFixtureChannelMessage(fixture.primaryDbPath, autoPollToken, 101, Date.now());
      await expect(detailSection.getByText(autoPollToken).first()).toBeVisible({ timeout: 8_500 });

      // 2. Manual host "扫描" button refresh verification
      const manualScanToken = 'RUN05-MANUAL-SCAN-SYNC-OK';
      insertFixtureChannelMessage(fixture.primaryDbPath, manualScanToken, 102, Date.now());
      const hostGroupNode = page
        .locator('.react-flow__node-hostGroup')
        .filter({ hasText: 'studio-refresh' })
        .first();
      await hostGroupNode.getByRole('button', { name: '扫描' }).click();
      await expect(detailSection.getByText(manualScanToken).first()).toBeVisible({ timeout: 4_000 });

      // 3. Hidden window pauses polling; resuming to active triggers instant <1.5s refresh
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win?.minimize();
      });
      await expect
        .poll(
          () => page.evaluate(() => document.documentElement.dataset.windowActivity ?? ''),
          { timeout: 5_000 },
        )
        .toBe('hidden');

      const resumeToken = 'RUN05-RESUME-INSTANT-SYNC-OK';
      insertFixtureChannelMessage(fixture.primaryDbPath, resumeToken, 103, Date.now());

      // Wait longer than a full 5s poll cycle while hidden -> must NOT refresh
      await page.waitForTimeout(6_200);
      await expect(detailSection.getByText(resumeToken)).toHaveCount(0);

      // Restore & focus to foreground active -> must refresh within < 1.5s
      const resumeStartedAt = Date.now();
      await focusElectronWindow(app);
      await expect(detailSection.getByText(resumeToken).first()).toBeVisible({ timeout: 1_500 });
      const resumeElapsedMs = Date.now() - resumeStartedAt;
      expect(resumeElapsedMs, `Foreground resume refresh took ${resumeElapsedMs}ms`).toBeLessThan(1_500);

      assertNoPrivateLeak((await page.locator('body').textContent()) ?? '', 'R2-detail-refresh');
      await waitForLayoutSettled(page, 350);
      await maybeCaptureRun05Screenshot(page, '07-detail-tabs-and-refresh.png');

      session.assertNoErrors();
    } finally {
      await session.close();
      await fixture.cleanup();
    }
  });

  test('R3: distinguishes online, error, degraded-cache, and connected-stopped hosts across Topology, Sidebar, HostManagerModal, and host filter focus', async () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ui-e2e-run05-r3-'));
    const userDataDir = path.join(workspaceRoot, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });

    const localOnlineFixture = await createPotsFixture({
      prefix: 'pots-run05-local-online-',
      withGateway: true,
      includeSecretCanaries: false,
    });
    const remoteStoppedFixture = await createPotsFixture({
      prefix: 'pots-run05-remote-stopped-',
      withGateway: false,
      includeSecretCanaries: false,
    });
    const remoteDegradedFixture = await createPotsFixture({
      prefix: 'pots-run05-remote-degraded-',
      withGateway: true,
      includeSecretCanaries: false,
    });

    const degradedModeFile = path.join(workspaceRoot, 'degraded-mode.txt');
    fs.writeFileSync(degradedModeFile, 'ok', 'utf8');

    const canaryToken = ['sk', 'run05e2e0123456789abcdefghij012345'].join('-');
    const canaryHomePath = ['/Users', 'private-audit'].join('/');
    const mockSshScript = path.join(workspaceRoot, 'mock-ssh-router.sh');
    fs.writeFileSync(
      mockSshScript,
      [
        '#!/bin/sh',
        'TARGET=""',
        'for arg in "$@"; do',
        '  case "$arg" in',
        '    *@*) TARGET="$arg" ;;',
        '  esac',
        'done',
        'case "$TARGET" in',
        '  *198.51.100.31*)',
        `    HOME="${remoteStoppedFixture.rootDir}" exec /bin/sh -s`,
        '    ;;',
        '  *198.51.100.32*)',
        `    MODE=$(cat "${degradedModeFile}" 2>/dev/null || echo ok)`,
        '    if [ "$MODE" = "fail" ]; then',
        '      echo "ssh: connect to host 198.51.100.32 port 22: Operation timed out" >&2',
        '      exit 126',
        '    fi',
        `    HOME="${remoteDegradedFixture.rootDir}" exec /bin/sh -s`,
        '    ;;',
        '  *198.51.100.33*)',
        `    echo "Permission denied (publickey) for ${canaryHomePath}/.ssh/id_ed25519 token=${canaryToken}" >&2`,
        '    exit 255',
        '    ;;',
        '  *)',
        '    echo "Unknown mock SSH target: $TARGET" >&2',
        '    exit 255',
        '    ;;',
        'esac',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o755 },
    );

    const persistedSshHosts = [
      {
        id: 'ssh-remote-degraded',
        alias: 'edge-degraded',
        host: '198.51.100.32',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: '~/pots-home',
        fromSshConfig: false,
      },
      {
        id: 'ssh-remote-stopped',
        alias: 'edge-stopped',
        host: '198.51.100.31',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: '~/pots-home',
        fromSshConfig: false,
      },
      {
        id: 'ssh-remote-error',
        alias: 'edge-auth-fail',
        host: '198.51.100.33',
        port: 22,
        user: 'ops',
        authMethod: 'ssh-agent',
        potsHome: '~/.pots',
        fromSshConfig: false,
      },
    ];
    fs.writeFileSync(
      path.join(userDataDir, 'ssh-hosts.json'),
      `${JSON.stringify(persistedSshHosts, null, 2)}\n`,
      'utf8',
    );
    const sshConfigPath = createSanitizedSshConfig(workspaceRoot);

    const session = await launchPotsElectron({
      userDataDir,
      env: {
        POTS_UI_LOCAL_HOMES: localOnlineFixture.potsHome,
        POTS_UI_LOCAL_HOST_ALIASES: 'studio-online',
        POTS_UI_DISPLAY_HOME: localOnlineFixture.rootDir,
        POTS_UI_SSH_CONFIG_PATH: sshConfigPath,
        POTS_UI_SSH_BIN: mockSshScript,
      },
      viewport: { width: 1440, height: 900 },
    });

    try {
      const { page } = session;
      const header = page.locator('header').first();
      const sidebar = page.locator('aside[aria-label="主机与 Bot 目录树"]');

      // Initial load: studio-online (ok, running), edge-degraded (ok, running), edge-stopped (ok, stopped), edge-auth-fail (error)
      await expect(header.getByText('4 主机 · 6 Bots')).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.react-flow__node-hostGroup')).toHaveCount(4, { timeout: 20_000 });

      const degradedHostCard = page
        .locator('.react-flow__node-hostGroup')
        .filter({ hasText: 'edge-degraded' })
        .first();
      await expect(degradedHostCard.locator('[data-host-collection-status="ok"]')).toBeVisible({
        timeout: 15_000,
      });

      // Trigger failure on edge-degraded -> transitions to degraded while preserving cached Gateway & 2 Bots
      fs.writeFileSync(degradedModeFile, 'fail', 'utf8');
      await degradedHostCard.getByRole('button', { name: '扫描' }).dispatchEvent('click');
      await expect(degradedHostCard.locator('[data-host-collection-status="degraded"]')).toBeVisible({
        timeout: 15_000,
      });
      const closeDetailBtn = page.getByLabel('关闭详情面板');
      if (await closeDetailBtn.isVisible()) {
        await closeDetailBtn.click();
      }
      await page.getByRole('button', { name: '复位' }).click();
      await waitForLayoutSettled(page, 500);

      // Verify all 4 host cards in Topology Canvas
      const onlineHostCard = page
        .locator('.react-flow__node-hostGroup')
        .filter({ hasText: 'studio-online' })
        .first();
      const stoppedHostCard = page
        .locator('.react-flow__node-hostGroup')
        .filter({ hasText: 'edge-stopped' })
        .first();
      const errorHostCard = page
        .locator('.react-flow__node-hostGroup')
        .filter({ hasText: 'edge-auth-fail' })
        .first();

      // 1. Online host
      await expect(onlineHostCard.locator('[data-host-collection-status="ok"]')).toBeVisible();
      await expect(onlineHostCard).toContainText('Gateway 运行中');
      await expect(onlineHostCard).toContainText('· 2 Bots');

      // 2. Degraded host (cached snapshot + badge)
      await expect(degradedHostCard).toContainText('同步异常（缓存）');
      await expect(degradedHostCard).toContainText('Gateway 运行中');
      await expect(degradedHostCard).toContainText('· 2 Bots');

      // 3. Connected but Gateway genuinely stopped host
      await expect(stoppedHostCard.locator('[data-host-collection-status="ok"]')).toBeVisible();
      await expect(stoppedHostCard).toContainText('Gateway 未运行');
      await expect(stoppedHostCard).toContainText('· 2 Bots');
      await expect(stoppedHostCard).not.toContainText('采集失败');

      // 4. Collection error host (never misreports Gateway 未运行 / 0 Bots; restart disabled)
      await expect(errorHostCard.locator('[data-host-collection-status="error"]')).toBeVisible();
      const errorCardText = (await errorHostCard.textContent()) ?? '';
      expect(errorCardText).toContain('采集失败');
      expect(errorCardText).toContain('· 状态未知');
      expect(errorCardText).not.toContain('Gateway 未运行');
      expect(errorCardText).not.toContain('0 Bots');
      expect(errorCardText).not.toContain(canaryToken);
      expect(errorCardText).not.toContain(canaryHomePath);
      await expect(errorHostCard.getByRole('button', { name: '重启 Gateway' })).toBeDisabled();

      assertNoPrivateLeak((await page.locator('body').textContent()) ?? '', 'R3-topology-4states');
      await maybeCaptureRun05Screenshot(page, '04-host-states-topology.png');

      // 5. Verify Sidebar four host states
      const sidebarErrorBlock = sidebar
        .locator('[data-host-collection-status="error"]')
        .filter({ hasText: 'edge-auth-fail' })
        .first();
      await expect(sidebarErrorBlock).toBeVisible();
      const sidebarErrorText = (await sidebarErrorBlock.textContent()) ?? '';
      expect(sidebarErrorText).toContain('采集失败');
      expect(sidebarErrorText).not.toContain('无匹配 Bot');

      const sidebarDegradedBlock = sidebar
        .locator('[data-host-collection-status="degraded"]')
        .filter({ hasText: 'edge-degraded' })
        .first();
      await expect(sidebarDegradedBlock).toBeVisible();
      await expect(sidebarDegradedBlock).toContainText('同步异常');
      await expect(sidebarDegradedBlock).toContainText('alpha-bot');

      const sidebarBox = await sidebar.boundingBox();
      expect(sidebarBox).not.toBeNull();
      if (sidebarBox) {
        await maybeCaptureRun05Screenshot(page, '05-host-states-sidebar.png', {
          clip: {
            x: Math.max(0, Math.floor(sidebarBox.x)),
            y: Math.max(0, Math.floor(sidebarBox.y)),
            width: Math.min(480, Math.ceil(sidebarBox.width) + 220),
            height: Math.min(900, Math.ceil(sidebarBox.height)),
          },
        });
      }

      // 6. Verify error host is NOT dimmed when selected in host filter
      await page.locator('main').getByRole('button', { name: 'edge-auth-fail (0)' }).click();
      await waitForLayoutSettled(page, 300);
      const errorHostOpacity = await errorHostCard
        .locator('[data-host-collection-status="error"]')
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));
      const onlineHostOpacity = await onlineHostCard
        .locator('[data-host-collection-status="ok"]')
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));
      expect(errorHostOpacity).toBe(1);
      expect(onlineHostOpacity).toBeLessThan(0.5);
      await page.getByRole('button', { name: '清除筛选' }).click();
      await waitForLayoutSettled(page, 250);

      // 7. Verify HostManagerModal four host cards & redacted error banners
      await header.getByRole('button', { name: '主机管理' }).click();
      const hostDialog = page
        .locator('dialog[open]')
        .filter({ hasText: '主机接入与受限宿主运维管理' });
      await expect(hostDialog).toBeVisible();

      const modalErrorCard = hostDialog
        .locator('[data-host-collection-status="error"]')
        .filter({ hasText: 'edge-auth-fail' })
        .first();
      const modalDegradedCard = hostDialog
        .locator('[data-host-collection-status="degraded"]')
        .filter({ hasText: 'edge-degraded' })
        .first();
      const modalStoppedCard = hostDialog
        .locator('[data-host-collection-status="ok"]')
        .filter({ hasText: 'edge-stopped' })
        .first();

      await expect(modalErrorCard).toBeVisible();
      await expect(modalErrorCard).toContainText('采集失败（Gateway 状态未知）');
      await expect(modalErrorCard).toContainText('ERR_SSH_AUTH');
      await expect(modalErrorCard).not.toContainText('Gateway 未运行');
      await expect(modalErrorCard.getByRole('button', { name: '重启 Gateway' })).toBeDisabled();

      await expect(modalDegradedCard).toBeVisible();
      await expect(modalDegradedCard).toContainText('同步异常（缓存）');
      await expect(modalDegradedCard).toContainText('同步异常（展示上次成功缓存）');
      await expect(modalDegradedCard).toContainText('ERR_SSH_EXEC');
      await expect(modalDegradedCard).toContainText('缓存 2 个 Bot');

      await expect(modalStoppedCard).toBeVisible();
      await expect(modalStoppedCard).toContainText('已连通 · Gateway 未运行');
      await expect(modalStoppedCard).toContainText('发现 2 个 Bot');

      const hostDialogText = (await hostDialog.textContent()) ?? '';
      expect(hostDialogText).not.toContain(canaryToken);
      expect(hostDialogText).not.toContain(canaryHomePath);
      assertNoPrivateLeak(hostDialogText, 'R3-host-manager-modal');

      // Scroll host list into view cleanly before capturing screenshot
      await modalErrorCard.scrollIntoViewIfNeeded();
      await waitForLayoutSettled(page, 350);
      await maybeCaptureRun05Screenshot(page, '06-host-states-manager-modal.png');

      await hostDialog.getByLabel('关闭主机管理弹窗').click();
      await expect(hostDialog).toBeHidden();

      session.assertNoErrors();
    } finally {
      await session.close();
      await localOnlineFixture.cleanup();
      await remoteStoppedFixture.cleanup();
      await remoteDegradedFixture.cleanup();
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });
});
