import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isReadOnlyMode } from '../main/backendService.js';
import { formatRedactedErrorDetail } from '../main/collectors/sshCollector.js';
import {
  createPotsHttpServer,
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
} from './httpServer.js';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATIC_DIR = path.resolve(CURRENT_DIR, '../../dist/renderer');

function resolvePort(env: NodeJS.ProcessEnv): number {
  const raw = env.POTS_UI_PORT?.trim() || env.PORT?.trim();
  if (!raw) {
    return DEFAULT_SERVER_PORT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
    throw new Error(`Invalid port value: ${raw}`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const env = process.env;
  const homeDir = os.homedir();
  const host = env.POTS_UI_HOST?.trim() || DEFAULT_SERVER_HOST;
  const port = resolvePort(env);
  const userDataDir = env.POTS_UI_USER_DATA_DIR?.trim()
    ? path.resolve(env.POTS_UI_USER_DATA_DIR.trim())
    : path.join(homeDir, '.pots-ui-server');
  const staticDir = env.POTS_UI_STATIC_DIR?.trim()
    ? path.resolve(env.POTS_UI_STATIC_DIR.trim())
    : DEFAULT_STATIC_DIR;

  const handle = createPotsHttpServer({
    host,
    port,
    userDataDir,
    env,
    homeDir,
    staticDir,
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(`[pots-ui-server] received ${signal}, shutting down...\n`);
    void handle
      .close()
      .then(() => {
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('exit', () => {
    handle.service.dispose();
  });

  const bound = await handle.listen();
  const authRequired = handle.auth.isAuthRequired();
  const readOnly = isReadOnlyMode(env);
  process.stdout.write(
    `[pots-ui-server] listening on http://${bound.host}:${bound.port} (auth=${String(authRequired)}, readOnly=${String(readOnly)})\n`,
  );
}

void main().catch((error: unknown) => {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const safeMessage =
    formatRedactedErrorDetail(rawMessage, { homeDir: os.homedir() }) ?? 'startup error';
  process.stderr.write(`[pots-ui-server] startup failed: ${safeMessage}\n`);
  process.exit(1);
});
