import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PotsBackendService } from '../../src/main/ipcHandlers.js';
import {
  createPotsFixture,
  FIXTURE_CANARY_SECRETS,
  type PotsFixtureHandle,
} from '../fixtures/createPotsFixture.js';

describe('secrets-redaction integration', () => {
  const handles: PotsFixtureHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.cleanup();
      }
    }
  });

  it('never leaks any secret file content or inline credential tokens across all PotsHostAdapter endpoints', async () => {
    const fixture = await createPotsFixture({
      withGateway: true,
      includeSecretCanaries: true,
    });
    handles.push(fixture);

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: os.homedir(),
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const snapshot = await service.getClusterSnapshot();
    const detail = await service.getBotDetail('alpha-bot');
    const page1 = await service.getConversationPageDetail('alpha-bot', { pageIndex: 1 });
    const page2 = await service.getConversationPageDetail('alpha-bot', { pageIndex: 2 });
    const tree = await service.getSubagentTree('alpha-bot');
    const sessionC1 = await service.getSubagentSessionDetail('alpha-bot', 'c1');
    const interBot = await service.getAllInterBotMessages();
    const globalTokens = await service.getGlobalTokensMetric();
    const channelId = snapshot.channels[0]?.id;
    const channelOverview = channelId ? await service.getChannelOverview(channelId) : undefined;

    const serializedAll = JSON.stringify({
      snapshot,
      detail,
      page1,
      page2,
      tree,
      sessionC1,
      interBot,
      globalTokens,
      channelOverview,
    });

    for (const [label, secretValue] of Object.entries(FIXTURE_CANARY_SECRETS)) {
      expect(serializedAll, `明文密钥泄漏: ${label}`).not.toContain(secretValue);
    }

    // 验证 secrets/ 文件仅做存在性探测并格式化为 [secret] / [missing]
    const alphaBot = snapshot.bots.find((b) => b.id === 'alpha-bot');
    const betaBot = snapshot.bots.find((b) => b.id === 'beta-bot');
    const alphaDiscord = alphaBot?.channels.find((ch) => ch.id === 'discord');
    const betaDiscord = betaBot?.channels.find((ch) => ch.id === 'discord');
    expect(alphaDiscord?.secretsMasked).toBe('secrets/discord-alpha.env [secret]');
    expect(betaDiscord?.secretsMasked).toBe('secrets/missing-beta.env [missing]');
    expect(detail.config.parsedBotJson.vnc?.passwordFileMasked).toBe('secrets/vnc.env [secret]');

    // 验证 Token 计数字段未被误脱敏
    expect(typeof detail.tokenUsage.byModel[0]?.uncachedInputTokens).toBe('number');
    expect(alphaBot?.tokenSummary24h.totalInputTokens).toBeGreaterThan(0);
    expect(detail.config.rawBotJson).toContain('"[secret]"');
  });

  it('normalizes absolute channels[*].secrets paths under $POTS_HOME and $HOME without reading file contents or leaking home path', async () => {
    const fixture = await createPotsFixture({
      prefix: 'pots-abs-secret-',
      withGateway: false,
      includeSecretCanaries: true,
    });
    handles.push(fixture);

    const fakeHome = fixture.rootDir;
    const botSecretPath = path.join(fixture.potsHome, 'bots', 'alpha-bot', 'discord-alpha-bot.env');
    const homeSecretDir = path.join(fakeHome, '.config', 'pots-creds');
    const homeSecretPath = path.join(homeSecretDir, 'slack-personal.env');
    const botSecretCanary = 'CANARY_ABS_BOT_SECRET_NEVER_READ_991827';
    const homeSecretCanary = 'CANARY_ABS_HOME_SECRET_NEVER_READ_554433';

    fs.mkdirSync(homeSecretDir, { recursive: true });
    fs.writeFileSync(botSecretPath, `DISCORD_TOKEN=${botSecretCanary}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.writeFileSync(homeSecretPath, `SLACK_TOKEN=${homeSecretCanary}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });

    const botJsonPath = path.join(fixture.potsHome, 'bots', 'alpha-bot', 'bot.json');
    const botJson = JSON.parse(fs.readFileSync(botJsonPath, 'utf8')) as Record<string, unknown>;
    botJson.channels = [
      { id: 'discord', type: 'discord', secrets: botSecretPath },
      { id: 'slack', type: 'slack', secrets: homeSecretPath },
      { id: 'telegram', type: 'telegram', secrets: path.join(fixture.potsHome, 'bots', 'alpha-bot', 'missing.env') },
    ];
    fs.writeFileSync(botJsonPath, JSON.stringify(botJson, null, 2), 'utf8');

    const service = new PotsBackendService({
      userDataDir: fixture.userDataDir,
      homeDir: fakeHome,
      env: {
        ...process.env,
        POTS_UI_LOCAL_HOMES: fixture.potsHome,
        POTS_UI_TEST_MODE: '1',
        POTS_UI_PROTECT_REAL_HOME: '1',
      },
    });

    const snapshot = await service.getClusterSnapshot();
    const detail = await service.getBotDetail('alpha-bot');
    const alphaBot = snapshot.bots.find((b) => b.id === 'alpha-bot');

    const discordCh = alphaBot?.channels.find((ch) => ch.id === 'discord');
    const slackCh = alphaBot?.channels.find((ch) => ch.id === 'slack');
    const telegramCh = alphaBot?.channels.find((ch) => ch.id === 'telegram');

    expect(discordCh?.secretsMasked).toBe('bots/alpha-bot/discord-alpha-bot.env [secret]');
    expect(slackCh?.secretsMasked).toBe('~/.config/pots-creds/slack-personal.env [secret]');
    expect(telegramCh?.secretsMasked).toBe('bots/alpha-bot/missing.env [missing]');

    expect(detail.config.rawBotJson).toContain('bots/alpha-bot/discord-alpha-bot.env [secret]');
    expect(detail.config.rawBotJson).toContain('~/.config/pots-creds/slack-personal.env [secret]');
    expect(detail.config.rawBotJson).not.toContain('secrets//');
    expect(detail.config.rawBotJson).not.toContain(fakeHome);

    const serialized = JSON.stringify({ snapshot, detail });
    expect(serialized).not.toContain(botSecretCanary);
    expect(serialized).not.toContain(homeSecretCanary);
    expect(serialized).not.toContain('secrets//');
  });
});
