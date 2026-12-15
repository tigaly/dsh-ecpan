import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  CLOUD_CONFIG_FILENAME,
  CloudConfigStore,
  DEFAULT_CLOUD_CONFIG,
  evaluateCloudAccess,
  normalizeCloudConfig,
} from '../src/cloud/config.mjs';
import { tempDir, removeDir } from './helpers.mjs';

test('every domain is off by default and enabling nothing denies the call', () => {
  const decision = evaluateCloudAccess(DEFAULT_CLOUD_CONFIG, {
    domain: 'drive', callKind: 'service', space: 'personal',
    actor: 'u-alpha', cloudSubject: 'u-alpha',
  });
  assert.equal(decision.code, 'CLOUD_DISABLED');
});

test('an enabled cloud with a disabled domain is refused by the domain switch', () => {
  const decision = evaluateCloudAccess({ enabled: true }, {
    domain: 'groups', callKind: 'service', space: 'group',
    resource: { kind: 'group-space', groupId: 'g1', dirId: '0' },
  });
  assert.equal(decision.code, 'DOMAIN_DISABLED');
});

test('a personal read must echo the signed-in cloud account', () => {
  const config = { enabled: true, domains: { drive: true } };
  assert.equal(evaluateCloudAccess(config, {
    domain: 'drive', callKind: 'service', space: 'personal',
    actor: 'u-someone-else', cloudSubject: 'u-alpha',
  }).code, 'PERSONAL_ACTOR_MISMATCH');
  assert.equal(evaluateCloudAccess(config, {
    domain: 'drive', callKind: 'service', space: 'personal',
    actor: 'u-alpha', cloudSubject: 'u-alpha',
  }).allowed, true);
});

test('an empty group allowlist denies every group (C9)', () => {
  const config = { enabled: true, domains: { groups: true }, groups: { authorizedGroupIds: [] } };
  const decision = evaluateCloudAccess(config, {
    domain: 'groups', callKind: 'service', space: 'group',
    resource: { kind: 'group-space', groupId: 'g1', dirId: '0' },
  });
  assert.equal(decision.code, 'GROUP_NOT_AUTHORIZED');
  assert.equal(decision.reason, 'no-authorized-groups');
  // The legacy code treated an empty list as "no extra restriction"; with no IM
  // Turn backstop that would have become "any group".
  assert.equal(evaluateCloudAccess({ ...config, groups: { authorizedGroupIds: ['g1'] } }, {
    domain: 'groups', callKind: 'service', space: 'group',
    resource: { kind: 'group-space', groupId: 'g1', dirId: '0' },
  }).allowed, true);
});

test('a group that is not on a non-empty allowlist is refused', () => {
  const decision = evaluateCloudAccess({ enabled: true, domains: { groups: true }, groups: { authorizedGroupIds: ['g1'] } }, {
    domain: 'groups', callKind: 'service', space: 'group',
    resource: { kind: 'group-space', groupId: 'g2', dirId: '0' },
  });
  assert.equal(decision.code, 'GROUP_NOT_AUTHORIZED');
  assert.equal(decision.reason, 'group-not-listed');
});

test('the IM Turn track is refused instead of downgraded to the service rules', () => {
  const decision = evaluateCloudAccess({ enabled: true, domains: { drive: true } }, {
    domain: 'drive', callKind: 'im-turn', space: 'personal',
    actor: 'u-alpha', cloudSubject: 'u-alpha',
  });
  assert.equal(decision.code, 'CAPABILITY_UNAVAILABLE');
  assert.equal(decision.reason, 'im-turn-track-not-served');
});

test('unsupported configuration keys and a non-directOnly personal mode are refused', () => {
  assert.throws(() => normalizeCloudConfig({ bogus: true }), (error) => error.code === 'INVALID_CONFIG');
  assert.throws(() => normalizeCloudConfig({ personal: { mode: 'all' } }),
    (error) => error.code === 'INVALID_CONFIG');
  assert.throws(() => normalizeCloudConfig({ domains: { drive: 'yes' } }),
    (error) => error.code === 'INVALID_CONFIG');
});

test('a legacy config document migrates its key from botId to providerId', async (t) => {
  const dir = await tempDir('config-legacy-');
  t.after(() => removeDir(dir));
  await writeFile(join(dir, CLOUD_CONFIG_FILENAME), `${JSON.stringify({
    version: 1,
    bots: [{
      botId: 'bot-1',
      enabled: true,
      domains: { drive: true, groups: true, collaboration: false, knowledge: true },
      personal: { mode: 'directOnly' },
      groups: { authorizedGroupIds: ['g1'] },
    }],
  }, null, 2)}\n`, 'utf8');

  const config = new CloudConfigStore({ dataDir: dir });
  await config.load();
  const loaded = config.get('bot-1');
  assert.equal(loaded.providerId, 'bot-1');
  assert.equal(loaded.enabled, true);
  // The `g` chat prefix is stripped on both sides, so `g1` and `1` are one group.
  assert.deepEqual([...loaded.groups.authorizedGroupIds], ['1']);

  const persisted = JSON.parse(await readFile(join(dir, CLOUD_CONFIG_FILENAME), 'utf8'));
  assert.equal(persisted.version, 2);
  assert.equal(persisted.providers[0].providerId, 'bot-1');
});

test('a missing config entry reads as defaults and saves under the provider key', async (t) => {
  const dir = await tempDir('config-save-');
  t.after(() => removeDir(dir));
  const config = new CloudConfigStore({ dataDir: dir });
  await config.load();
  const fallback = config.get('bot-9');
  assert.equal(fallback.enabled, false);
  assert.deepEqual([...fallback.groups.authorizedGroupIds], []);

  await config.save('bot-9', { enabled: true, domains: { drive: true } });
  const stored = config.get('bot-9');
  assert.equal(stored.enabled, true);
  assert.equal(stored.domains.drive, true);
  await assert.rejects(() => config.save('bot-9', { providerId: 'bot-8' }),
    (error) => error.code === 'INVALID_CONFIG');
});

test('a damaged config file is reported as corrupt instead of defaulting', async (t) => {
  const dir = await tempDir('config-corrupt-');
  t.after(() => removeDir(dir));
  await writeFile(join(dir, CLOUD_CONFIG_FILENAME), '{"version":1,"bots":"nope"}', 'utf8');
  const config = new CloudConfigStore({ dataDir: dir });
  await assert.rejects(() => config.load(), (error) => error.code === 'ecpan-cloud-config-store-corrupt');
});
