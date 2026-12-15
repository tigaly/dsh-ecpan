import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { Context } from '@deepseek-ai/cordis';
import * as clientGateway from '@deepseek-ai/dsh-api-gateway/client';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';

import { apply, BUNDLE, inject as clientInject } from '../../src/client/index.mjs';

function clientContext({ failMount = false } = {}) {
  const registrations = [];
  const injections = [];
  const warnings = [];
  const ctx = {
    registrations, injections, warnings,
    locale: { register: () => () => {} },
    remote: {
      async $mount() {
        if (failMount) throw new Error('missing gateway');
        ctx.remote.ecpanPolicy = { status: async () => ({}) };
        return () => {};
      },
    },
    slots: {
      inject(name, factory) { assert.equal(name, 'plugins.bundle.config'); factory(); },
      register(options, component) { registrations.push({ options, component }); return () => {}; },
    },
    async inject(names, callback) {
      injections.push(names);
      const scoped = Object.create(ctx);
      scoped.get = (name) => name === 'remote.ecpanPolicy' ? ctx.remote.ecpanPolicy : undefined;
      await callback(scoped);
    },
    effect(factory) { factory(); },
    logger: { warn: (...args) => warnings.push(args) },
  };
  return ctx;
}

test('Client 在已授权的嵌套 Context 读取 Remote，并传入普通命名空间引用', async () => {
  const ctx = clientContext();
  await apply(ctx);
  const slot = ctx.registrations.find((entry) => entry?.options?.key);
  assert.equal(slot.options.key, BUNDLE);
  assert.equal(slot.options.key, '@tigaly/dsh-ecpan-policy');
  assert.deepEqual(ctx.injections, [['remote.ecpanPolicy', 'slots']]);
  assert.equal(slot.options.inject().mounted, true);
  assert.equal(slot.options.inject().remote.ecpanPolicy, ctx.remote.ecpanPolicy);
});

test('Remote 挂载失败时注册 mounted=false 的降级面板', async () => {
  const ctx = clientContext({ failMount: true });
  await assert.doesNotReject(() => apply(ctx));
  const slot = ctx.registrations.find((entry) => entry?.options?.key);
  assert.equal(slot.options.inject().mounted, false);
  assert.deepEqual(slot.options.inject().remote, {});
  assert.equal(ctx.injections.length, 0);
  assert.equal(ctx.warnings.length, 1);
});

test('真实 Cordis Client Context：嵌套 Remote 已授权且面板可渲染', async () => {
  const client = new Context();
  const registrations = [];
  let tree;
  try {
    new TypertRegistry(client);
    client.provide('connection', {
      interactions: 'none', isLoopback: true, generation: { getSnapshot: () => undefined },
      rpc: {
        async call() { return { ok: false, error: { code: 'test-unavailable', message: 'test' } }; },
        open() { throw new Error('no stream expected'); },
      },
      openWebSocket() { throw new Error('no WebSocket expected'); },
    });
    client.provide('slots', {
      inject(name, factory) { assert.equal(name, 'plugins.bundle.config'); factory(); },
      register(options, component) { registrations.push({ options, component }); return () => {}; },
    });
    client.provide('locale', { register: () => () => {} });
    await client.plugin(clientGateway);
    await client.plugin({ inject: clientInject, apply });

    const slot = registrations.find((entry) => entry?.options?.key);
    assert.equal(slot.options.key, BUNDLE);
    assert.equal(slot.options.inject().mounted, true);
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(React.createElement(slot.component, {
        ...slot.options.inject(), locale: 'zh', view: 'page',
      }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    const text = JSON.stringify(tree.toJSON());
    assert.match(text, /云空间人与群白名单/u);
    assert.doesNotMatch(text, /Host 未暴露策略 Remote/u);
  } finally {
    if (tree) await TestRenderer.act(async () => { tree.unmount(); });
    await client.fiber.dispose();
  }
});
