import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultPolicyRecord,
  normalizeChatKey,
  normalizeUserId,
  resolvePolicy,
  validatePolicyPatch,
  validatePolicyRecord,
} from '../src/policy.mjs';
import { createPolicyService } from '../src/service.mjs';
import {
  createPolicyStore,
  ECPAN_POLICY_DOMAIN,
  ECPAN_POLICY_DOMAIN_NAME,
  ecpanPolicyKey,
} from '../src/store.mjs';

/**
 * 官方 storageDomain 的最小子集（与连接器 memo 测试同一套形状）：
 * 介质状态放在 fake 自己身上，因此可以真的验证"重开还在"。
 */
function createFakeStorageDomain() {
  const media = new Map();
  const fake = {
    media,
    failOpen: new Set(),
    async open(spec) {
      if (fake.failOpen.has(spec.name)) throw new Error(`domain ${spec.name} is unavailable`);
      if (!media.has(spec.name)) media.set(spec.name, { tables: new Map(), global: undefined });
      const state = media.get(spec.name);
      const tables = new Map();
      const domain = {
        spec,
        closed: false,
        table(name) {
          if (!spec.tables[name]) throw new Error(`unknown table ${name}`);
          if (!tables.has(name)) {
            if (!state.tables.has(name)) state.tables.set(name, new Map());
            tables.set(name, createTable(state.tables.get(name), spec.tables[name].valueSchema));
          }
          return tables.get(name);
        },
        async close() { domain.closed = true; },
      };
      domain.global = {
        get: () => structuredClone(state.global ?? spec.global.initial),
        async set(value) { state.global = structuredClone(spec.global.schema.parse(value)); },
      };
      return domain;
    },
  };
  return fake;
}

function createTable(records, schema) {
  return {
    get: (key) => records.get(key),
    entries: () => records.entries(),
    async put(key, value) {
      if (!/^[a-zA-Z0-9_-]+$/u.test(key)) throw new Error(`invalid record key ${key}`);
      records.set(key, structuredClone(schema.parse(value)));
    },
    async delete(key) { return records.delete(key); },
  };
}

const DIRECT_PATCH = Object.freeze({
  mode: 'allowlist',
  users: [{ id: 'u123', canExecuteCommands: true }],
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

test('默认记录是白名单 + 空名单，求值结果为 fail-closed', () => {
  const record = createDefaultPolicyRecord();
  assert.deepEqual(record, {
    mode: 'allowlist',
    users: [],
    freeResponse: false,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  });
  const state = resolvePolicy(record, { senderId: 'u1' });
  assert.equal(state.configured, true);
  assert.equal(state.canExecuteCommands, false);
  assert.equal(state.freeResponse, false);
  const missing = resolvePolicy(null, { senderId: 'u1' });
  assert.equal(missing.configured, false);
  assert.equal(missing.canExecuteCommands, false);
});

test('未命中任何配置时命令权限一律为假，即 DENY_SCOPE 语义', async () => {
  const store = createPolicyStore();
  const state = await store.resolve('ecpan:app|u123', 'u123');
  assert.equal(state.configured, false);
  assert.equal(state.canExecuteCommands, false);
  assert.equal(state.freeResponse, false);
});

test('set/get/list/remove 往返一致，并按 chatKey 排序', async () => {
  const service = createPolicyService({ store: createPolicyStore() });
  await service.set('ecpan:app|u2', { ...DIRECT_PATCH, users: [{ id: 'u2', canExecuteCommands: false }] });
  await service.set('ecpan:app|g1', { ...DIRECT_PATCH, mode: 'open', users: [] });
  assert.deepEqual(service.list().map((record) => record.chatKey), ['ecpan:app|g1', 'ecpan:app|u2']);
  assert.deepEqual(service.get('ecpan:app|u2'), {
    chatKey: 'ecpan:app|u2',
    ...DIRECT_PATCH,
    users: [{ id: 'u2', canExecuteCommands: false }],
  });
  assert.equal(service.get('ecpan:app|u404'), null);
  assert.deepEqual(await service.remove('ecpan:app|u2'), { chatKey: 'ecpan:app|u2', removed: true });
  assert.deepEqual(await service.remove('ecpan:app|u2'), { chatKey: 'ecpan:app|u2', removed: false });
  assert.equal(service.list().length, 1);
});

test('补丁只改给出的字段，其余字段保持原值', async () => {
  const store = createPolicyStore();
  await store.set('ecpan:app|u123', DIRECT_PATCH);
  const updated = await store.set('ecpan:app|u123', { steerRequiresCommand: true });
  assert.equal(updated.steerRequiresCommand, true);
  assert.deepEqual(updated.users, DIRECT_PATCH.users);
  assert.equal(updated.mode, 'allowlist');
});

test('非法输入抛出带 code 的错误：用户 ID、布尔、模式、未知字段、空补丁', () => {
  assert.throws(() => normalizeUserId('u 1'), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => normalizeUserId('u'.repeat(129)), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => normalizeUserId(42), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => normalizeChatKey('no-separator'), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => normalizeChatKey('bot|u1|x|y'), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => validatePolicyPatch({}), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => validatePolicyPatch({ nope: 1 }), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => validatePolicyPatch({ freeResponse: 'yes' }), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(() => validatePolicyPatch({ mode: 'everyone' }), (error) => error.code === 'ecpan-policy-invalid');
  assert.throws(
    () => validatePolicyPatch({ users: [{ id: 'u1', canExecuteCommands: 'yes' }] }),
    (error) => error.code === 'ecpan-policy-invalid',
  );
  assert.throws(
    () => validatePolicyPatch({ users: [{ id: 'u1', canExecuteCommands: true }, { id: 'u1', canExecuteCommands: false }] }),
    (error) => error.code === 'ecpan-policy-invalid',
  );
  assert.throws(
    () => validatePolicyRecord({ ...DIRECT_PATCH, extra: true }),
    (error) => error.code === 'ecpan-policy-invalid',
  );
});

test('storageDomain 缺失时退化为内存后端且不抛错，写入仍然可用', async () => {
  const warnings = [];
  const store = createPolicyStore({ logger: { warn: (...args) => warnings.push(args) } });
  assert.equal(store.backend, 'memory');
  assert.equal(await store.hydrate(null), 'memory');
  await store.set('ecpan:app|u123', DIRECT_PATCH);
  assert.equal(store.status().backend, 'memory');
  assert.equal(store.status().chats, 1);
  assert.equal(warnings.length, 0);
});

test('打开存储域后是 write-through，重开仍能读回（含 global 文档形状）', async () => {
  const storageDomain = createFakeStorageDomain();
  const first = createPolicyStore();
  const opened = await storageDomain.open(ECPAN_POLICY_DOMAIN);
  assert.equal(await first.hydrate(opened), 'storage');
  assert.equal(first.backend, 'storage');
  await first.set('ecpan:app|u123', DIRECT_PATCH);
  const stored = storageDomain.media.get(ECPAN_POLICY_DOMAIN_NAME).tables.get('policy');
  assert.ok(stored.has(ecpanPolicyKey('ecpan:app|u123')), '记录按哈希键落盘');
  assert.deepEqual([...stored.values()][0].chatKey, 'ecpan:app|u123');
  const written = first.get('ecpan:app|u123');
  await first.close();

  const second = createPolicyStore();
  await second.hydrate(await storageDomain.open(ECPAN_POLICY_DOMAIN));
  assert.deepEqual(second.get('ecpan:app|u123'), written);
  assert.equal(second.status().backend, 'storage');
});

test('单行损坏只让该会话 fail-closed，其它会话照常可用', async () => {
  const storageDomain = createFakeStorageDomain();
  const warnings = [];
  const logger = { warn: (...args) => warnings.push(args) };
  const seed = createPolicyStore();
  await seed.hydrate(await storageDomain.open(ECPAN_POLICY_DOMAIN));
  await seed.set('ecpan:app|u123', DIRECT_PATCH);
  await seed.set('ecpan:app|g456', { ...DIRECT_PATCH, mode: 'open', users: [] });
  await seed.close();

  // 直接破坏介质里的一行：mode 不再合法。
  const table = storageDomain.media.get(ECPAN_POLICY_DOMAIN_NAME).tables.get('policy');
  const brokenKey = ecpanPolicyKey('ecpan:app|u123');
  table.set(brokenKey, { ...table.get(brokenKey), mode: 'everyone' });

  const store = createPolicyStore({ logger });
  assert.equal(await store.hydrate(await storageDomain.open(ECPAN_POLICY_DOMAIN)), 'storage');
  assert.deepEqual(store.status().damaged, ['ecpan:app|u123']);
  assert.equal(store.get('ecpan:app|u123'), null);
  assert.equal(store.get('ecpan:app|g456').mode, 'open');
  const state = await store.resolve('ecpan:app|u123', 'u123');
  assert.deepEqual(state, { unavailable: true, reason: 'policy-unavailable' });
  assert.equal(warnings.length, 1);

  // 重写该会话后，损坏标记消失。
  await store.set('ecpan:app|u123', DIRECT_PATCH);
  assert.deepEqual(store.status().damaged, []);
});

test('存储域 open 抛错时退回内存后端，不冒泡给调用方', async () => {
  const warnings = [];
  const store = createPolicyStore({ logger: { warn: (...args) => warnings.push(args) } });
  assert.equal(await store.hydrate({ table() { throw new Error('unknown table'); } }), 'memory');
  assert.equal(store.backend, 'memory');
  await store.set('ecpan:app|u123', DIRECT_PATCH);
  assert.equal(store.list().length, 1);
  assert.equal(warnings.length, 1);
});

test('close 之后的写入被拒绝并带 ecpan-policy-closed', async () => {
  const store = createPolicyStore();
  await store.close();
  await assert.rejects(
    () => store.set('ecpan:app|u123', DIRECT_PATCH),
    (error) => error.code === 'ecpan-policy-closed',
  );
  assert.equal(store.status().available, false);
});

test('service 的 status 带 contractVersion，且不因存储缺失而抛错', () => {
  const service = createPolicyService({ store: createPolicyStore() });
  const status = service.status();
  assert.equal(status.contractVersion, 1);
  assert.equal(status.backend, 'memory');
  assert.equal(status.available, false);
  assert.deepEqual(status.damaged, []);
});
