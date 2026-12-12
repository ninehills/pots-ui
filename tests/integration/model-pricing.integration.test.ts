import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import { ModelPricingService } from '../../src/main/pricing/modelPricingService.js';
import { calculateTokenUsageCost } from '../../src/shared/modelPricing.js';
import {
  createShowcaseClusterFixture,
  type ShowcaseClusterFixtureHandle,
} from '../fixtures/createPotsFixture.js';

describe('model-pricing integration', () => {
  const handles: ShowcaseClusterFixtureHandle[] = [];
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    }
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) {
        await h.cleanup();
      }
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
  });

  it('syncs models.dev cache atomically, respects official provider precedence and 24h TTL, and falls back silently on HTTP 500', async () => {
    let requestCount = 0;
    const mockCatalog = {
      openrouter: {
        id: 'openrouter',
        models: {
          'gemini-4-neon': {
            id: 'google/gemini-4-neon',
            canonical_model_id: 'google/gemini-4-neon',
            cost: { input: 99, output: 99, cache_read: 99, cache_write: 0 },
          },
          'custom-open-model': {
            id: 'custom-open-model',
            canonical_model_id: 'openrouter/custom-open-model',
            cost: { input: 0.5, output: 1.5, cache_read: 0.05, cache_write: 0 },
          },
        },
      },
      google: {
        id: 'google',
        models: {
          'gemini-4-neon': {
            id: 'gemini-4-neon',
            canonical_model_id: 'google/gemini-4-neon',
            cost: {
              input: 3.2,
              output: 16.0,
              cache_read: 0.16,
              cache_write: 0,
              tiers: [
                {
                  type: 'context',
                  size: 200_000,
                  input: 6.4,
                  output: 24.0,
                  cache_read: 0.32,
                  cache_write: 0,
                },
              ],
            },
          },
        },
      },
    };

    const server = http.createServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(mockCatalog));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind mock models.dev server');
    }
    const mockUrl = `http://127.0.0.1:${address.port}/api.json`;

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-pricing-cache-'));
    tempDirs.push(userDataDir);

    const svc1 = new ModelPricingService({
      userDataDir,
      env: {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_MODELS_DEV_URL: mockUrl,
      },
    });
    const refreshed = await svc1.refreshNow();
    expect(refreshed).toBe(true);
    expect(requestCount).toBe(1);
    expect(fs.existsSync(svc1.getCacheFilePath())).toBe(true);

    const catalog = svc1.getDynamicCatalogSnapshot();
    // Official google price (3.2) must win over openrouter markup (99)
    const normalCost = calculateTokenUsageCost({
      model: 'agy/gemini-4-neon-20260501',
      nativeCostUsd: 0,
      uncachedInputTokens: 50_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
      outputTokens: 10_000,
      dynamicCatalog: catalog,
    });
    expect(normalCost.costSource).toBe('models_dev');
    expect(normalCost.billingKind).toBe('subscription');
    expect(normalCost.costUsd).toBeCloseTo((50_000 * 3.2 + 100_000 * 0.16 + 10_000 * 16.0) / 1_000_000, 6);

    // Context > 200k triggers tiered rate
    const tieredCost = calculateTokenUsageCost({
      model: 'agy/gemini-4-neon',
      nativeCostUsd: 0,
      uncachedInputTokens: 120_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
      outputTokens: 5_000,
      dynamicCatalog: catalog,
    });
    expect(tieredCost.costUsd).toBeCloseTo((120_000 * 6.4 + 100_000 * 0.32 + 5_000 * 24.0) / 1_000_000, 6);

    // Aggregator-only long-tail model is filled by second priority
    const openModelCost = calculateTokenUsageCost({
      model: 'openrouter/custom-open-model',
      nativeCostUsd: 0,
      uncachedInputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      dynamicCatalog: catalog,
    });
    expect(openModelCost.costSource).toBe('models_dev');
    expect(openModelCost.costUsd).toBeCloseTo(0.5, 6);
    svc1.dispose();

    // Second startup within 24h TTL reads cache without triggering new HTTP fetch
    const svc2 = new ModelPricingService({
      userDataDir,
      env: {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_MODELS_DEV_URL: mockUrl,
      },
    });
    expect(svc2.getDynamicCatalogSnapshot()['google/gemini-4-neon']?.inputPerMillionUsd).toBe(3.2);
    expect(requestCount).toBe(1);
    svc2.dispose();

    // Failing HTTP 500 server degrades silently to offline BUILTIN_MODEL_PRICES
    const errServer = http.createServer((_req, res) => {
      res.writeHead(500);
      res.end('Internal Error');
    });
    servers.push(errServer);
    await new Promise<void>((resolve) => errServer.listen(0, '127.0.0.1', () => resolve()));
    const errAddr = errServer.address();
    if (!errAddr || typeof errAddr === 'string') {
      throw new Error('Failed to bind error server');
    }

    const errUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pots-pricing-err-'));
    tempDirs.push(errUserData);
    const svcErr = new ModelPricingService({
      userDataDir: errUserData,
      env: {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_MODELS_DEV_URL: `http://127.0.0.1:${errAddr.port}/api.json`,
      },
    });
    expect(await svcErr.refreshNow()).toBe(false);
    const fallbackCost = calculateTokenUsageCost({
      model: 'magpie/google/models/gemini-4-hydrogen',
      nativeCostUsd: 0,
      uncachedInputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      dynamicCatalog: svcErr.getDynamicCatalogSnapshot(),
    });
    expect(fallbackCost.costSource).toBe('fallback');
    expect(fallbackCost.costUsd).toBeCloseTo(1.5, 6);
    svcErr.dispose();
  });

  it('computes non-zero equivalent cost for zero-bill subscription models, keeps ollama local_free, populates byBot, and matches SSH remote worker pricing', async () => {
    const fixture = await createShowcaseClusterFixture({ withGateway: true });
    handles.push(fixture);

    const fakeSshBin = path.join(fixture.rootDir, 'fake-ssh.sh');
    fs.writeFileSync(
      fakeSshBin,
      '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "sh" ] && [ "$2" = "-s" ]; then exec /bin/sh -s; fi; shift; done\nexit 1\n',
      { encoding: 'utf8', mode: 0o755 },
    );

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: JSON.stringify(fixture.potsHomes),
        POTS_UI_SSH_BIN: fakeSshBin,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    try {
      const snapshot = await service.getClusterSnapshot();
      const coordinator = snapshot.bots.find((b) => b.id === 'coordinator');
      expect(coordinator).toBeDefined();
      expect(coordinator!.tokenSummary24h.costUsd).toBeGreaterThan(0);
      expect(coordinator!.tokenSummary24h.costSource).toBe('fallback');

      const globalMetric = await service.getGlobalTokensMetric();
      expect(globalMetric.byBot).toBeDefined();
      expect(globalMetric.byBot!['coordinator']).toBeDefined();
      expect(globalMetric.byBot!['mail-triage']).toBeDefined();

      const neonEntry = globalMetric.byModel.find((m) => m.model === 'agy/gemini-4-neon');
      const carbonEntry = globalMetric.byModel.find((m) => m.model === 'agy/gemini-4-carbon');
      const hydrogenEntry = globalMetric.byModel.find((m) => m.model === 'magpie/google/models/gemini-4-hydrogen');
      const decisionEntry = globalMetric.byModel.find((m) => m.model === 'google-decisions/gemini-decision-1');
      const localEntry = globalMetric.byModel.find((m) => m.model === 'ollama/qwen3:32b');

      expect(neonEntry?.equivalentCostUsd).toBeGreaterThan(0);
      expect(carbonEntry?.equivalentCostUsd).toBeGreaterThan(0);
      expect(hydrogenEntry?.equivalentCostUsd).toBeGreaterThan(0);
      expect(decisionEntry?.equivalentCostUsd).toBeGreaterThan(0);
      expect(localEntry?.billingKind).toBe('local');
      expect(localEntry?.equivalentCostUsd).toBe(0);
      expect(localEntry?.costSource).toBe('local_free');

      // Verify SSH remote worker yields identical token cost for the same potsHome
      await service.addSshHost({
        alias: 'ssh-pricing-mirror',
        host: '198.51.100.11',
        port: 22,
        user: 'testuser',
        authMethod: 'ssh-agent',
        potsHome: fixture.primaryPotsHome,
        fromSshConfig: false,
      });

      const postSshMetric = await service.getGlobalTokensMetric();
      const localCoordCost = globalMetric.byBot!['coordinator'].byModel
        .reduce((sum, item) => sum + item.equivalentCostUsd, 0);
      const sshCoordEntry = Object.entries(postSshMetric.byBot ?? {}).find(
        ([botId]) => botId.endsWith(':coordinator'),
      );
      expect(sshCoordEntry).toBeDefined();
      const sshCoordCost = sshCoordEntry![1].byModel
        .reduce((sum, item) => sum + item.equivalentCostUsd, 0);
      expect(sshCoordCost).toBeCloseTo(localCoordCost, 6);
    } finally {
      service.dispose();
    }
  });
});
