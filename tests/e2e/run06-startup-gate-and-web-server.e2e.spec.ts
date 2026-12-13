import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import {
  createShowcaseClusterFixture,
  FIXTURE_CANARY_SECRETS,
} from '../fixtures/createPotsFixture.js';
import { auditTopologyDom, auditViewportHeader } from './helpers/domAudit.js';
import {
  launchPotsElectron,
  REPO_ROOT,
  waitForLayoutSettled,
} from './helpers/electronApp.js';

function getRun06ScreenshotDir(): string | null {
  const override = process.env.POTS_UI_RUN06_SCREENSHOT_DIR?.trim();
  if (!override) return null;
  const dir = path.resolve(override);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function maybeCaptureRun06Screenshot(page: Page, filename: string): Promise<void> {
  const dir = getRun06ScreenshotDir();
  if (!dir) return;
  await page.screenshot({ path: path.join(dir, filename) });
}

function assertNoPrivateLeak(text: string, label: string): void {
  const realHostname = os.hostname();
  const shortHostname = realHostname.split('.')[0] || realHostname;
  expect(text, `[${label}] leaked /var/folders/`).not.toContain('/var/folders/');
  expect(text, `[${label}] leaked /private/var/`).not.toContain('/private/var/');
  expect(text, `[${label}] leaked fixture key canary`).not.toContain('fixturekey001');
  expect(text, `[${label}] leaked secret canary`).not.toContain(
    FIXTURE_CANARY_SECRETS.secretFileContent,
  );
  if (realHostname.length > 0) {
    expect(text, `[${label}] leaked hostname ${realHostname}`).not.toContain(realHostname);
  }
  if (shortHostname.length > 0) {
    expect(text, `[${label}] leaked short hostname ${shortHostname}`).not.toContain(shortHostname);
  }
}

function createIsolatedSshFixtureDir(rootDir: string): string {
  const sshDir = path.join(rootDir, 'fixture-ssh');
  const configD = path.join(sshDir, 'config.d');
  fs.mkdirSync(configD, { recursive: true });

  fs.writeFileSync(
    path.join(sshDir, 'config'),
    [
      'Include config.d/*.conf',
      '',
      'Host fixture-node-a',
      '  HostName 198.51.100.11',
      '  User deploy',
      '  Port 2222',
      '  UseKeychain yes',
      '  IdentityFile /Users/demo/.ssh/id_fixture_ed25519',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(configD, 'extra.conf'),
    [
      'Host fixture-node-b',
      '  HostName 198.51.100.22',
      '  User ops',
      '  Port 22',
      '  IdentityFile ~/.ssh/id_fixture_ed25519',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(sshDir, 'id_fixture_ed25519'),
    `${FIXTURE_CANARY_SECRETS.pemBlock}\n`,
    'utf8',
  );
  fs.chmodSync(path.join(sshDir, 'id_fixture_ed25519'), 0o600);
  return sshDir;
}

async function launchChromiumBrowser(): Promise<Browser> {
  const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (process.platform === 'darwin' && fs.existsSync(systemChrome)) {
    return chromium.launch({ executablePath: systemChrome, headless: true });
  }
  return chromium.launch({ headless: true });
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to allocate port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait until HTTP server binds
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function assertUnderlyingShellBlocked(page: Page): Promise<void> {
  const initialTheme = await page.locator('html').getAttribute('data-theme');

  const shellState = await page.evaluate(() => {
    const shell = document.getElementById('pots-app-shell');
    if (!shell) return null;
    const style = window.getComputedStyle(shell);
    return {
      hasInert: shell.hasAttribute('inert'),
      dataLocked: shell.getAttribute('data-startup-locked'),
      ariaHidden: shell.getAttribute('aria-hidden'),
      opacity: Number.parseFloat(style.opacity),
      filter: style.filter,
      pointerEvents: style.pointerEvents,
    };
  });

  expect(shellState).not.toBeNull();
  expect(shellState?.hasInert).toBe(true);
  expect(shellState?.dataLocked).toBe('true');
  expect(shellState?.ariaHidden).toBe('true');
  expect(shellState?.opacity ?? 1).toBeLessThan(0.6);
  expect(shellState?.filter ?? '').toContain('grayscale');
  expect(shellState?.pointerEvents).toBe('none');

  await expect(page.getByText('当前未发现已接入的 Pots Bot 实例')).toHaveCount(0);

  const tokensTabRect = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('header button')).find(
      (b) => b.textContent?.includes('全局 Tokens'),
    );
    const rect = btn?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  });
  expect(tokensTabRect).not.toBeNull();
  if (tokensTabRect) {
    await page.mouse.click(tokensTabRect.x, tokensTabRect.y);
  }

  const hostBtnRect = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('header button')).find(
      (b) => b.textContent?.includes('主机管理'),
    );
    const rect = btn?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  });
  expect(hostBtnRect).not.toBeNull();
  if (hostBtnRect) {
    await page.mouse.click(hostBtnRect.x, hostBtnRect.y);
  }

  await expect(page.getByText('全局集群 Tokens 消耗与 Prompt Cache 效率看板')).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Tab');
    const activeInsideShell = await page.evaluate(() => {
      const shell = document.getElementById('pots-app-shell');
      const active = document.activeElement;
      return Boolean(shell && active && shell.contains(active));
    });
    expect(activeInsideShell).toBe(false);
  }
  await page.keyboard.press('Enter');
  await expect(page.getByText('全局集群 Tokens 消耗与 Prompt Cache 效率看板')).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  const afterTheme = await page.locator('html').getAttribute('data-theme');
  if (initialTheme && afterTheme !== initialTheme) {
    const toggle = page.getByTestId('startup-gate-theme-toggle');
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click();
    }
  }
}

test.describe('Run 06 startup gate and standalone web server E2E', () => {
  test('AC-01 Electron startup gate locks UI in light/dark themes, blocks pointer/keyboard bleed, unmounts cleanly, and passes 1440/1280 DOM audit', async () => {
    const showcase = await createShowcaseClusterFixture({
      prefix: 'pots-ui-e2e-run06-',
      withGateway: true,
    });
    const sshDir = createIsolatedSshFixtureDir(showcase.rootDir);

    const session = await launchPotsElectron({
      viewport: { width: 1440, height: 900 },
      settleDelayMs: 0,
      env: {
        POTS_UI_LOCAL_HOMES: showcase.potsHomes.join(path.delimiter),
        POTS_UI_LOCAL_HOST_ALIASES: showcase.hostAliases.join(','),
        POTS_UI_DISPLAY_HOME: showcase.virtualHomeDir,
        POTS_UI_SSH_DIR: sshDir,
        POTS_UI_TEST_STARTUP_DELAY_MS: '2500',
      },
    });

    try {
      const { page, app } = session;
      const overlay = page.getByTestId('startup-gate-overlay');
      await expect(overlay).toBeVisible({ timeout: 5_000 });
      await expect(overlay).toHaveAttribute('data-startup-gate', 'bootstrapping');
      await expect(page.getByTestId('startup-gate-progress')).toBeVisible();
      const hasProgressValue = await page
        .getByTestId('startup-gate-progress')
        .evaluate((el) => el.hasAttribute('value'));
      expect(hasProgressValue).toBe(false);

      await assertUnderlyingShellBlocked(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await maybeCaptureRun06Screenshot(page, '01-electron-startup-lock-light-1440.png');

      await page.getByTestId('startup-gate-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(overlay).toBeVisible();
      await maybeCaptureRun06Screenshot(page, '02-electron-startup-lock-dark-1440.png');

      await page.getByTestId('startup-gate-theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

      await expect(overlay).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#pots-app-shell')).toHaveAttribute('data-startup-locked', 'false');
      const shellUnlocked = await page.evaluate(() => {
        const shell = document.getElementById('pots-app-shell');
        return {
          hasInert: shell?.hasAttribute('inert') ?? true,
          opacity: shell ? Number.parseFloat(window.getComputedStyle(shell).opacity) : 0,
        };
      });
      expect(shellUnlocked.hasInert).toBe(false);
      expect(shellUnlocked.opacity).toBeGreaterThan(0.95);

      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8, { timeout: 15_000 });
      await waitForLayoutSettled(page, 600);

      const domAudit1440 = await auditTopologyDom(page);
      const headerAudit1440 = await auditViewportHeader(page);
      expect(domAudit1440.ok, JSON.stringify(domAudit1440.collisions)).toBe(true);
      expect(headerAudit1440.ok, JSON.stringify(headerAudit1440)).toBe(true);
      await maybeCaptureRun06Screenshot(page, '04a-electron-ready-1440.png');

      await page.getByRole('tab', { name: '全局 Tokens' }).click();
      await expect(page.getByText('全局集群 Tokens 消耗与 Prompt Cache 效率看板')).toBeVisible();
      await page.getByRole('tab', { name: '拓扑工作台' }).click();
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8);

      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win?.setContentSize(1280, 800);
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForLayoutSettled(page, 600);

      const domAudit1280 = await auditTopologyDom(page);
      const headerAudit1280 = await auditViewportHeader(page);
      expect(domAudit1280.ok, JSON.stringify(domAudit1280.collisions)).toBe(true);
      expect(headerAudit1280.ok, JSON.stringify(headerAudit1280)).toBe(true);
      await maybeCaptureRun06Screenshot(page, '04-electron-ready-1280.png');

      const bodyText = await page.locator('body').innerText();
      assertNoPrivateLeak(bodyText, 'electron-ready');
      session.assertNoErrors();
    } finally {
      await session.close();
      await showcase.cleanup();
    }
  });

  test('AC-01 Electron startup failure transitions to retryable error card and unlocks upon retry', async () => {
    const showcase = await createShowcaseClusterFixture({
      prefix: 'pots-ui-e2e-run06-err-',
      withGateway: true,
    });
    const sshDir = createIsolatedSshFixtureDir(showcase.rootDir);

    const session = await launchPotsElectron({
      viewport: { width: 1440, height: 900 },
      settleDelayMs: 0,
      env: {
        POTS_UI_LOCAL_HOMES: showcase.potsHomes.join(path.delimiter),
        POTS_UI_LOCAL_HOST_ALIASES: showcase.hostAliases.join(','),
        POTS_UI_DISPLAY_HOME: showcase.virtualHomeDir,
        POTS_UI_SSH_DIR: sshDir,
        POTS_UI_TEST_FAIL_FIRST_SNAPSHOT: '1',
      },
    });

    try {
      const { page } = session;
      const overlay = page.getByTestId('startup-gate-overlay');
      await expect(overlay).toBeVisible({ timeout: 10_000 });
      await expect(overlay).toHaveAttribute('data-startup-gate', 'error', { timeout: 10_000 });
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(page.getByTestId('startup-error-code')).toContainText('ERR_IPC_UNAVAILABLE');
      await expect(page.getByTestId('startup-error-detail')).toBeVisible();
      await expect(page.getByTestId('startup-retry-button')).toBeVisible();
      await expect(page.getByTestId('startup-retry-button')).toBeFocused();
      await expect(page.locator('#pots-app-shell')).toHaveAttribute('data-startup-locked', 'true');
      await expect(page.getByText('当前未发现已接入的 Pots Bot 实例')).toHaveCount(0);

      const errorText = await overlay.innerText();
      assertNoPrivateLeak(errorText, 'electron-startup-error');
      await maybeCaptureRun06Screenshot(page, '03-electron-startup-error-retry.png');

      await page.getByTestId('startup-retry-button').click();
      await expect(overlay).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('#pots-app-shell')).toHaveAttribute('data-startup-locked', 'false');
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8, { timeout: 15_000 });
      await waitForLayoutSettled(page, 500);
      await maybeCaptureRun06Screenshot(page, '03b-electron-startup-recovered-1440.png');

      expect(session.pageErrors).toEqual([]);
      expect(session.mainProcessErrors).toEqual([]);
    } finally {
      await session.close();
      await showcase.cleanup();
    }
  });

  test('Standalone dist-server HTTP runtime supports auth token gate, startup lock, read-only SSH sandbox candidates, and logout revocation in Chromium', async () => {
    const showcase = await createShowcaseClusterFixture({
      prefix: 'pots-ui-e2e-run06-web-',
      withGateway: true,
    });
    const sshDir = createIsolatedSshFixtureDir(showcase.rootDir);
    const userDataDir = path.join(showcase.rootDir, 'server-userdata');
    fs.mkdirSync(userDataDir, { recursive: true });
    const port = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const authToken = 'run06-e2e-token-9b7a';

    const serverProc = spawn(process.execPath, [path.join(REPO_ROOT, 'dist-server/server/index.js')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        POTS_UI_HOST: '127.0.0.1',
        POTS_UI_PORT: String(port),
        POTS_UI_USER_DATA_DIR: userDataDir,
        POTS_UI_LOCAL_HOMES: showcase.potsHomes.join(path.delimiter),
        POTS_UI_LOCAL_HOST_ALIASES: showcase.hostAliases.join(','),
        POTS_UI_DISPLAY_HOME: showcase.virtualHomeDir,
        POTS_UI_SSH_DIR: sshDir,
        POTS_UI_AUTH_TOKEN: authToken,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
        POTS_UI_TEST_STARTUP_DELAY_MS: '1800',
        POTS_UI_DISABLE_REMOTE_PRICING: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const browser = await launchChromiumBrowser();
    try {
      await waitForHealth(baseUrl);

      const unauthRes = await fetch(`${baseUrl}/api/cluster/snapshot`);
      expect(unauthRes.status).toBe(401);

      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      const overlay = page.getByTestId('startup-gate-overlay');
      await expect(overlay).toHaveAttribute('data-startup-gate', 'authenticating', {
        timeout: 10_000,
      });

      await page.getByTestId('startup-auth-token-input').fill('wrong-token');
      await page.getByTestId('startup-auth-submit').click();
      await expect(page.getByTestId('startup-auth-error')).toBeVisible({ timeout: 5_000 });

      await page.getByTestId('startup-auth-token-input').fill(authToken);
      await page.getByTestId('startup-auth-submit').click();

      await expect(overlay).toHaveAttribute('data-startup-gate', 'bootstrapping', {
        timeout: 5_000,
      });
      await assertUnderlyingShellBlocked(page);

      await expect(overlay).toHaveCount(0, { timeout: 15_000 });
      await expect(page.locator('.react-flow__node-botCard')).toHaveCount(8, { timeout: 15_000 });
      await waitForLayoutSettled(page, 500);

      await page.getByRole('button', { name: '主机管理' }).click();
      const dialog = page.locator('dialog[open]');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('fixture-node-a');
      await expect(dialog).toContainText('fixture-node-b');
      await expect(dialog).toContainText('~/.ssh/id_fixture_ed25519');
      const dialogText = await dialog.innerText();
      assertNoPrivateLeak(dialogText, 'web-server-host-manager');
      await dialog.getByRole('button', { name: '关闭' }).click();
      await expect(dialog).toHaveCount(0);

      await page.getByTestId('topbar-logout-button').click();
      await expect(overlay).toHaveAttribute('data-startup-gate', 'authenticating', {
        timeout: 10_000,
      });
      expect(pageErrors).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
      serverProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        serverProc.once('exit', () => resolve());
        setTimeout(() => {
          serverProc.kill('SIGKILL');
          resolve();
        }, 3_000);
      });
      await showcase.cleanup();
    }
  });
});
