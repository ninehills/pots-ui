import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import {
  createShowcaseClusterFixture,
  type ShowcaseClusterFixtureHandle,
} from '../fixtures/createPotsFixture.js';

describe('topology-recency-and-redaction integration', () => {
  const handles: ShowcaseClusterFixtureHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) {
        await h.cleanup();
      }
    }
  });

  it('aggregates full-history lastMessageAt and 4 recency tiers for channel and inter-bot edges, populates traceOwnerBotId, and removes demo mode from runtimeConfig', async () => {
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
      const cfg = await service.getRuntimeConfig();
      expect('mode' in cfg).toBe(false);
      expect(cfg.effectiveLocalHomes).toHaveLength(2);

      const snapshot = await service.getClusterSnapshot();
      expect(snapshot.hosts).toHaveLength(2);
      expect(snapshot.bots).toHaveLength(8);

      const channelEdgesToCoord = snapshot.edges.filter(
        (e) => e.kind === 'channel-to-bot' && e.targetId === 'coordinator',
      );

      const activeEdge = channelEdgesToCoord.find((e) => e.channelPlatform === 'discord');
      const recentEdge = channelEdgesToCoord.find((e) => e.channelPlatform === 'slack');
      const dormantEdge = channelEdgesToCoord.find((e) => e.channelPlatform === 'telegram');
      const idleEdge = channelEdgesToCoord.find((e) => e.channelPlatform === 'email');

      expect(activeEdge?.recencyTier).toBe('active');
      expect(activeEdge?.lastMessageAt).not.toBeNull();
      expect(activeEdge?.messageCount24h).toBeGreaterThanOrEqual(2);
      expect(activeEdge?.totalMessageCount).toBeGreaterThanOrEqual(2);

      expect(recentEdge?.recencyTier).toBe('recent');
      expect(recentEdge?.lastMessageAt).not.toBeNull();

      expect(dormantEdge?.recencyTier).toBe('dormant');
      expect(dormantEdge?.lastMessageAt).not.toBeNull();
      expect(dormantEdge?.messageCount24h).toBe(0);
      expect(dormantEdge?.totalMessageCount).toBeGreaterThanOrEqual(1);

      expect(idleEdge?.recencyTier).toBe('idle');
      expect(idleEdge?.lastMessageAt).toBeNull();
      expect(idleEdge?.lastActiveAt).toBe(0);

      // Cross-bot @mention and pots-wake edges cover multiple recency tiers
      const mentionActive = snapshot.edges.find(
        (e) => e.kind === 'bot-to-bot' && e.sourceId === 'architect' && e.targetId === 'coordinator',
      );
      const mentionRecent = snapshot.edges.find(
        (e) => e.kind === 'bot-to-bot' && e.sourceId === 'backend-worker' && e.targetId === 'coordinator',
      );
      const mentionDormant = snapshot.edges.find(
        (e) => e.kind === 'bot-to-bot' && e.sourceId === 'qa-runner' && e.targetId === 'coordinator',
      );
      const wakeActive = snapshot.edges.find(
        (e) =>
          e.kind === 'bot-to-bot' &&
          e.sourceId === 'ops-agent' &&
          e.targetId === 'coordinator' &&
          e.interactionMode === 'pots-wake',
      );

      expect(mentionActive?.recencyTier).toBe('active');
      expect(mentionRecent?.recencyTier).toBe('recent');
      expect(mentionDormant?.recencyTier).toBe('dormant');
      expect(mentionDormant?.totalMessageCount).toBeGreaterThanOrEqual(1);
      expect(wakeActive?.recencyTier).toBe('active');

      const interBotMessages = await service.getAllInterBotMessages();
      expect(interBotMessages.length).toBeGreaterThanOrEqual(4);
      expect(interBotMessages.every((m) => m.traceOwnerBotId === m.toBotId)).toBe(true);
    } finally {
      service.dispose();
    }
  });

  it('applies POTS_UI_LOCAL_HOST_ALIASES and POTS_UI_DISPLAY_HOME only in test mode and masks real hostname and temp paths', async () => {
    const fixture = await createShowcaseClusterFixture({ withGateway: true });
    handles.push(fixture);

    expect(fixture.hostAliases).toEqual(['studio-alpha', 'edge-beta']);
    expect(fixture.primaryPotsHome).toBe(path.join(fixture.virtualHomeDir, '.pots'));
    expect(fixture.secondaryPotsHome).toBe(path.join(fixture.virtualHomeDir, '.pots-edge'));

    const realHostname = os.hostname();
    const realShortHost = realHostname.split('.')[0] || 'local';

    const maskedService = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
        POTS_UI_LOCAL_HOMES: JSON.stringify(fixture.potsHomes),
        POTS_UI_LOCAL_HOST_ALIASES: fixture.hostAliases.join(','),
        POTS_UI_DISPLAY_HOME: fixture.virtualHomeDir,
      },
    });

    try {
      const cfg = await maskedService.getRuntimeConfig();
      expect(cfg.localPotsHomes).toEqual(['~/.pots', '~/.pots-edge']);
      expect(cfg.effectiveLocalHomes.map((h) => h.displayPath)).toEqual(['~/.pots', '~/.pots-edge']);
      expect(cfg.effectiveLocalHomes.map((h) => h.potsHome)).toEqual(['~/.pots', '~/.pots-edge']);

      const snapshot = await maskedService.getClusterSnapshot();
      expect(snapshot.hosts.map((h) => h.alias)).toEqual(['studio-alpha', 'edge-beta']);
      expect(snapshot.hosts.map((h) => h.hostname)).toEqual([
        'studio-alpha.local',
        'edge-beta.local',
      ]);
      expect(snapshot.hosts.map((h) => h.potsHome)).toEqual(['~/.pots', '~/.pots-edge']);

      const detail = await maskedService.getBotDetail('coordinator');
      expect(detail.config.folderPath).toBe('~/.pots/bots/coordinator');

      const serialized = JSON.stringify({ cfg, snapshot, detail });
      expect(serialized).not.toContain(realHostname);
      if (realShortHost.length > 0 && realShortHost !== 'local') {
        expect(serialized).not.toContain(realShortHost);
      }
      expect(serialized).not.toContain('/var/folders/');
      expect(serialized).not.toContain(fixture.virtualHomeDir);
    } finally {
      maskedService.dispose();
    }

    // Empty / single local path probe uses first alias and display home folding
    const emptyPotsHome = path.join(fixture.virtualHomeDir, '.pots-empty');
    const emptyService = new PotsBackendService({
      userDataDir: path.join(fixture.rootDir, 'user-data-empty'),
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
        POTS_UI_LOCAL_HOMES: JSON.stringify([emptyPotsHome]),
        POTS_UI_LOCAL_HOST_ALIASES: 'studio-alpha,edge-beta',
        POTS_UI_DISPLAY_HOME: fixture.virtualHomeDir,
      },
    });

    try {
      const emptyCfg = await emptyService.getRuntimeConfig();
      expect(emptyCfg.localPotsHomes).toEqual(['~/.pots-empty']);
      expect(emptyCfg.effectiveLocalHomes[0]?.displayPath).toBe('~/.pots-empty');

      const emptySnapshot = await emptyService.getClusterSnapshot();
      expect(emptySnapshot.hosts).toHaveLength(1);
      expect(emptySnapshot.hosts[0]?.alias).toBe('studio-alpha');
      expect(emptySnapshot.hosts[0]?.hostname).toBe('studio-alpha.local');
      expect(emptySnapshot.hosts[0]?.potsHome).toBe('~/.pots-empty');
    } finally {
      emptyService.dispose();
    }

    // Production mode (POTS_UI_TEST_MODE unset) ignores test-only host alias and display home overrides
    const prodEnv: NodeJS.ProcessEnv = { ...process.env };
    delete prodEnv.POTS_UI_TEST_MODE;
    prodEnv.POTS_UI_LOCAL_HOMES = JSON.stringify(fixture.potsHomes);
    prodEnv.POTS_UI_LOCAL_HOST_ALIASES = 'studio-alpha,edge-beta';
    prodEnv.POTS_UI_DISPLAY_HOME = fixture.virtualHomeDir;

    const prodService = new PotsBackendService({
      userDataDir: path.join(fixture.rootDir, 'user-data-prod'),
      homeDir: os.homedir(),
      env: prodEnv,
    });

    try {
      const prodCfg = await prodService.getRuntimeConfig();
      expect(prodCfg.isTestMode).toBe(false);
      expect(prodCfg.localPotsHomes).not.toContain('~/.pots');

      const prodSnapshot = await prodService.getClusterSnapshot();
      expect(prodSnapshot.hosts[0]?.hostname).toBe(realHostname);
      expect(prodSnapshot.hosts[0]?.alias).toBe(realShortHost);
      expect(prodSnapshot.hosts[1]?.alias).toBe(`${realShortHost} (local-2)`);
      expect(prodSnapshot.hosts[0]?.potsHome).not.toBe('~/.pots');
    } finally {
      prodService.dispose();
    }
  });
});
