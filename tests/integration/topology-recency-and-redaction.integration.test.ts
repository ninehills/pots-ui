import os from 'node:os';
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
});
