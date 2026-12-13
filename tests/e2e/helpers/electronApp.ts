import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(CURRENT_DIR, '../../..');

export interface LaunchPotsOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly userDataDir?: string;
  readonly settleDelayMs?: number;
}

export interface PotsElectronSession {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userDataDir: string;
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly mainProcessErrors: string[];
  assertNoErrors(): void;
  close(): Promise<void>;
}

const MAIN_ERROR_PATTERNS: readonly RegExp[] = [
  /UnhandledPromiseRejection/i,
  /Uncaught Exception/i,
  /FATAL ERROR/i,
  /\bReferenceError:/,
  /\bTypeError:/,
  /\bSyntaxError:/,
];

export function getScreenshotDir(): string {
  const override = process.env.POTS_UI_E2E_SCREENSHOT_DIR?.trim();
  const dir = override ? path.resolve(override) : path.resolve(REPO_ROOT, 'test-results/e2e-screenshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDocsImagesDir(): string {
  const dir = path.resolve(REPO_ROOT, 'docs/images');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function waitForLayoutSettled(page: Page, delayMs = 350): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  if (delayMs > 0) {
    await page.waitForTimeout(delayMs);
  }
}

export async function launchPotsElectron(options?: LaunchPotsOptions): Promise<PotsElectronSession> {
  const ownsUserDataDir = !options?.userDataDir;
  const userDataDir = options?.userDataDir
    ? path.resolve(options.userDataDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'pots-ui-e2e-userdata-'));
  fs.mkdirSync(userDataDir, { recursive: true });
  const viewport = options?.viewport ?? { width: 1440, height: 900 };

  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      childEnv[key] = value;
    }
  }
  delete childEnv.POTS_UI_DEV_SERVER_URL;
  delete childEnv.POTS_UI_LOCAL_HOMES;
  delete childEnv.POTS_UI_LOCAL_HOST_ALIASES;
  delete childEnv.POTS_UI_DISPLAY_HOME;
  delete childEnv.POTS_UI_SSH_CONFIG_PATH;
  delete childEnv.POTS_UI_SSH_DIR;
  delete childEnv.POTS_UI_SSH_BIN;
  delete childEnv.POTS_UI_MODELS_DEV_URL;
  delete childEnv.POTS_UI_MODELS_DEV_V2_URL;
  delete childEnv.POTS_UI_DISABLE_REMOTE_PRICING;
  delete childEnv.POTS_UI_TEST_STARTUP_DELAY_MS;
  delete childEnv.POTS_UI_TEST_FAIL_FIRST_SNAPSHOT;
  delete childEnv.POTS_UI_READ_ONLY;
  delete childEnv.POTS_UI_AUTH_TOKEN;

  Object.assign(childEnv, options?.env ?? {}, {
    POTS_UI_TEST_MODE: '1',
    POTS_UI_PROTECT_REAL_HOME: '1',
    POTS_UI_USER_DATA_DIR: userDataDir,
  });

  const app = await electron.launch({
    args: [REPO_ROOT],
    cwd: REPO_ROOT,
    env: childEnv,
  });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const mainProcessErrors: string[] = [];

  const mainProc = app.process();
  mainProc.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (MAIN_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))) {
        mainProcessErrors.push(trimmed);
      }
    }
  });

  const page = await app.firstWindow();
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? err.stack ?? err.message : String(err));
  });

  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) {
        win.setContentSize(size.width, size.height);
      }
    },
    viewport,
  );
  await page.setViewportSize(viewport);
  await waitForLayoutSettled(page, options?.settleDelayMs ?? 400);

  const assertNoErrors = (): void => {
    expect(consoleErrors, `console.error detected:\n${consoleErrors.join('\n')}`).toEqual([]);
    expect(pageErrors, `pageerror detected:\n${pageErrors.join('\n')}`).toEqual([]);
    expect(mainProcessErrors, `main process error detected:\n${mainProcessErrors.join('\n')}`).toEqual([]);
  };

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await app.close();
    } finally {
      if (ownsUserDataDir) {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      }
    }
  };

  return {
    app,
    page,
    userDataDir,
    consoleErrors,
    pageErrors,
    mainProcessErrors,
    assertNoErrors,
    close,
  };
}
