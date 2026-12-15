/**
 * 独立验收用例：策略面板「动态搜索 + 扁平搜索框」。
 *
 * 需求（用户原话，图 2）：
 *   1. 搜索框应该扁平化；
 *   2. 搜索按钮太难看了，可以去掉；
 *   3. 做成搜索框里动态搜索（边输入边出结果）。
 *
 * 本文件只从外部行为驱动面板，不依赖具体实现（去抖时长、内部状态名）。
 * 硬性用例失败即缺陷；带 `（建议）` 的用例只在实现提供相应钩子时校验，
 * 缺失时通过 t.diagnostic 记录为残余风险，不制造假失败。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { EcpanPolicyPanel } from '../../src/client/panel.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const BOT = Object.freeze({
  botId: 'bot-local-1', satoriId: 'ecpan:app', label: '研发助手', connected: true, ready: true,
});
const OFFLINE_BOT = Object.freeze({
  botId: 'bot-local-1', satoriId: 'ecpan:app', label: '研发助手', connected: false, ready: false,
});

function person(id, name) {
  return {
    id, kind: 'user', name, label: `${name}（13****）`, deptName: '研发部',
    memberCount: null, chatKey: `ecpan:app|u${id}`,
  };
}

function group(id, name) {
  return {
    id, kind: 'group', name, label: name, deptName: null, memberCount: 12,
    chatKey: `ecpan:app|g${id}`,
  };
}

/**
 * @param {object} [options]
 * @param {(keyword: string, scope: string) => object|undefined} [options.onSearch]
 *   返回 undefined 走默认结果；返回 `{ ok, value }` 或 Promise 则原样作为 RPC 结果。
 */
function createRemote({
  records = [],
  bots = [BOT],
  failSearch = false,
  onSearch,
} = {}) {
  const calls = [];
  const data = structuredClone(records);
  const ok = (value) => ({ ok: true, value });
  const api = {
    async list() { calls.push(['list']); return ok(structuredClone(data)); },
    async status() {
      return ok({
        version: 1, backend: 'storage', available: true, chats: data.length, damaged: [], contractVersion: 1,
      });
    },
    async directoryBots() { calls.push(['directoryBots']); return ok(structuredClone(bots)); },
    async searchDirectory(botId, keyword, scope) {
      calls.push(['searchDirectory', botId, keyword, scope]);
      if (onSearch) {
        const custom = onSearch(keyword, scope);
        if (custom !== undefined) return custom;
      }
      if (failSearch) {
        return { ok: false, error: Object.assign(new Error('search failed'), { code: 'ecpan-search-failed' }) };
      }
      const contacts = scope === 'group' ? [group('2002', '项目二群')] : [person('1001', '张三')];
      return ok({ contacts: structuredClone(contacts), complete: true, hasMore: false });
    },
    async resolveDirectory() { return ok([]); },
    async set(chatKey, patch) {
      calls.push(['set', chatKey, structuredClone(patch)]);
      const index = data.findIndex((record) => record.chatKey === chatKey);
      const base = index >= 0 ? data[index] : {
        chatKey, mode: 'allowlist', users: [], freeResponse: false,
        steerRequiresCommand: false, privateOnlyCommands: false,
      };
      const written = { ...base, ...structuredClone(patch), chatKey };
      if (index >= 0) data[index] = written;
      else data.push(written);
      return ok(structuredClone(written));
    },
    async removeChat(chatKey) {
      calls.push(['remove', chatKey]);
      return ok({ chatKey, removed: true });
    },
  };
  return { calls, data, remote: { ecpanPolicy: api } };
}

async function settle(ms = 0) {
  await TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

async function waitFor(predicate, { timeout = 2500, step = 25 } = {}) {
  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeout) {
    if (predicate()) return true;
    await settle(step);
  }
  return Boolean(predicate());
}

async function render(t, remote) {
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  await settle(40);
  t.after(async () => {
    await TestRenderer.act(async () => { tree.unmount(); });
  });
  return tree;
}

function byTestId(tree, id) {
  return tree.root.findAll((node) => node.props?.['data-testid'] === id);
}

function textOf(tree) {
  const walk = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(walk).join(' ');
    if (node.type === 'style') return '';
    return walk(node.children);
  };
  return walk(tree.toJSON());
}

function styleText(tree) {
  const node = tree.root.findAll((candidate) => candidate.type === 'style')[0];
  return node?.props?.children ?? '';
}

function searchRow(tree) {
  return tree.root.findAll((node) => node.props?.className === 'ecpan-policy__search-row')[0];
}

function searchRows(tree) {
  return tree.root.findAll((node) => node.props?.className === 'ecpan-policy__search-row');
}

function searchButtons(tree) {
  return tree.root.findAll((node) => typeof node.props?.['data-testid'] === 'string'
    && node.props['data-testid'].endsWith('-search-button'));
}

/**
 * 从面板注入的 stylesheet 里按 class 级联算输入框自身是否仍有“盒子”外观。
 * 只读纯 CSS 文本：忽略 :focus/:disabled/::placeholder 等伪类规则。
 */
function inputBoxStyle(css, classNames) {
  const state = { borderWidth: null, sides: {}, radius: null, shadow: null, background: null };
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)];
  for (const [, selector, body] of rules) {
    if (/:{1,2}[a-z-]+/iu.test(selector)) continue;
    const classes = selector.split(',').map((part) => part.trim());
    const matches = classes.some((part) => classNames.every((name) => part.split(/[ >+~]/u).some((token) => (
      token === `.${name}` || token.startsWith(`.${name}.`) || token.endsWith(`.${name}`)
    ))));
    if (!matches) continue;
    for (const declaration of body.split(';')) {
      const [rawName, ...rest] = declaration.split(':');
      if (rest.length === 0) continue;
      const name = rawName.trim().toLowerCase();
      const value = rest.join(':').trim().toLowerCase();
      if (name === 'border') {
        if (/^(?:0|none)\b/u.test(value)) {
          state.borderWidth = '0';
          state.sides = { top: '0', right: '0', bottom: '0', left: '0' };
        } else {
          const width = /(\d+(?:\.\d+)?)px/u.exec(value);
          state.borderWidth = width ? width[1] : '0';
        }
      } else if (/^border-(top|right|bottom|left)$/u.test(name)) {
        const width = /(\d+(?:\.\d+)?)px/u.exec(value);
        state.sides[name.slice(7)] = /^(?:0|none)\b/u.test(value) ? '0' : (width ? width[1] : '0');
      } else if (name === 'border-width') {
        state.borderWidth = /(\d+(?:\.\d+)?)px/u.exec(value)?.[1] ?? '0';
      } else if (name === 'border-radius') {
        state.radius = value;
      } else if (name === 'box-shadow') {
        state.shadow = value;
      } else if (name === 'background' || name === 'background-color') {
        state.background = value;
      }
    }
  }
  return state;
}

async function typeInto(tree, prefix, value) {
  const input = byTestId(tree, `${prefix}-search-input`)[0];
  assert.ok(input, `缺少 ${prefix}-search-input`);
  await TestRenderer.act(async () => { input.props.onChange({ target: { value } }); });
  await settle();
}

function searchCalls(calls, scope) {
  return calls.filter((call) => call[0] === 'searchDirectory' && (scope === undefined || call[3] === scope));
}

// ---------------------------------------------------------------------------
// 结构：按钮移除 + 扁平（无抬升、非药丸）
// ---------------------------------------------------------------------------

test('硬性：人/群选择器不再渲染任何独立搜索按钮，每个选择器只剩一个搜索输入', async (t) => {
  const { remote } = createRemote();
  const tree = await render(t, remote);

  assert.equal(searchButtons(tree).length, 0, '仍渲染了 *-search-button');
  for (const prefix of ['direct-person', 'group']) {
    const inputs = byTestId(tree, `${prefix}-search-input`);
    assert.equal(inputs.length, 1, `${prefix} 应恰好一个搜索输入，实际 ${inputs.length}`);

    // 不允许把“搜索”按钮换个位置保留：选择器里不能再有“搜索/正在搜索”按钮。
    let picker = inputs[0].parent;
    while (picker && !String(picker.props?.className ?? '').includes('ecpan-policy__picker')) {
      picker = picker.parent;
    }
    assert.ok(picker, `${prefix} 未找到 picker 容器`);
    const namedSearchButtons = picker.findAll((node) => node.type === 'button'
      && /^(?:搜索|正在搜索…?)$/u.test(
        String(node.props?.['aria-label'] ?? node.children.filter((child) => typeof child === 'string').join('')).trim(),
      ));
    assert.equal(namedSearchButtons.length, 0, `${prefix} 里仍有“搜索”按钮`);
  }

  const labels = textOf(tree);
  assert.doesNotMatch(labels, /搜索\s*$/mu, '页面不应再出现独立“搜索”按钮文案');
});

test('硬性：搜索框扁平——输入框自身不再是一个带四边框的盒子，且无阴影/药丸/主按钮', async (t) => {
  const { remote } = createRemote();
  const tree = await render(t, remote);
  const css = styleText(tree);

  assert.doesNotMatch(css, /box-shadow/iu, '搜索区域不应有阴影/抬升层');
  const input = byTestId(tree, 'direct-person-search-input')[0];
  const classNames = String(input.props.className ?? '').split(/\s+/u).filter(Boolean);
  const box = inputBoxStyle(css, classNames);

  const fourSideBorder = box.borderWidth !== null && box.borderWidth !== '0'
    && Object.values(box.sides).filter((width) => width !== '0').length >= 2;
  assert.equal(fourSideBorder, false,
    `搜索输入仍保留四周盒式边框（border-width=${box.borderWidth}, sides=${JSON.stringify(box.sides)}）`);
  if (box.radius !== null) {
    const px = /(\d+(?:\.\d+)?)px/u.exec(box.radius);
    if (px) assert.ok(Number(px[1]) < 10, `搜索框不应是药丸形，border-radius=${box.radius}`);
  }
  assert.equal(tree.root.findAll((node) => node.props?.className === 'ecpan-policy__button ecpan-policy__button--primary').length, 0);
});

test('硬性：搜索输入使用白色语义层，上方 chips 容器使用灰色语义层', async (t) => {
  const { remote } = createRemote({
    records: [{
      chatKey: 'ecpan:app|u1001', mode: 'allowlist',
      users: [{ id: '1001', canExecuteCommands: false }],
      freeResponse: false, steerRequiresCommand: false, privateOnlyCommands: false,
    }],
  });
  const tree = await render(t, remote);
  const css = styleText(tree);

  for (const prefix of ['direct-person', 'group']) {
    const input = byTestId(tree, `${prefix}-search-input`)[0];
    const inputClasses = String(input.props.className ?? '').split(/\s+/u).filter(Boolean);
    assert.equal(inputBoxStyle(css, inputClasses).background, 'var(--dsw-alias-bg-layer-1)',
      `${prefix} 搜索输入应使用白色 layer-1 token`);
  }

  const containers = tree.root.findAll((node) => node.props?.className === 'ecpan-policy__chips');
  assert.equal(containers.length, 2, '人/群选择器都应渲染 chips 容器');
  for (const container of containers) {
    const classes = String(container.props.className ?? '').split(/\s+/u).filter(Boolean);
    assert.equal(inputBoxStyle(css, classes).background, 'var(--dsw-alias-bg-module-platform)',
      '搜索框上方容器应使用灰色 module-platform token');
  }

  const chip = tree.root.findAll((node) => node.props?.className === 'ecpan-policy__chip')[0];
  const chipClasses = String(chip.props.className ?? '').split(/\s+/u).filter(Boolean);
  assert.equal(inputBoxStyle(css, chipClasses).background, 'var(--dsw-alias-bg-layer-1)',
    '灰色容器内的已选 chip 应保持白色，避免灰上加灰');
});

// ---------------------------------------------------------------------------
// 动态搜索：输入即搜、去抖合并、空值取消
// ---------------------------------------------------------------------------

test('硬性：输入即搜索——不点任何按钮，键入关键字后自动发起目录搜索并渲染命中', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '13800000000');

  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  const callsForUser = searchCalls(calls, 'user');
  assert.equal(callsForUser.length, 1, `应自动搜索一次，实际 ${callsForUser.length} 次`);
  assert.deepEqual(callsForUser[0], ['searchDirectory', BOT.botId, '13800000000', 'user']);
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 1, '命中未渲染');
});

test('硬性：中文关键字同样自动搜索；首尾空白被裁剪', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'group', '  项目二群  ');
  await waitFor(() => searchCalls(calls, 'group').length > 0, { timeout: 2000 });
  const found = searchCalls(calls, 'group');
  assert.equal(found.length, 1);
  assert.equal(found[0][2], '项目二群', '搜索关键字未裁剪首尾空白');
});

test('硬性：连续快速键入只发最终关键字一次请求（去抖合并，避免目录 RPC 风暴）', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张');
  await typeInto(tree, 'direct-person', '张三');
  await typeInto(tree, 'direct-person', '张三丰');
  await settle(200);
  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  await settle(500);

  const found = searchCalls(calls, 'user');
  assert.equal(found.length, 1, `快速键入应合并为 1 次请求，实际 ${found.length} 次：${found.map((c) => c[2]).join('、')}`);
  assert.equal(found[0][2], '张三丰');
});

test('硬性：清空输入立即清空结果，且空关键字/纯空白不触发任何目录搜索', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 1);

  await typeInto(tree, 'direct-person', '');
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 0, '清空后命中未清空');

  await typeInto(tree, 'direct-person', '   ');
  await settle(600);
  assert.equal(searchCalls(calls, 'user').length, 1, '空/纯空白关键字不应发起搜索');
});

test('硬性：输入上限 128 字符（边界）', async (t) => {
  const { remote } = createRemote();
  const tree = await render(t, remote);
  assert.equal(byTestId(tree, 'direct-person-search-input')[0].props.maxLength, 128);
});

// ---------------------------------------------------------------------------
// 失败与乱序
// ---------------------------------------------------------------------------

test('硬性：乱序响应安全——旧关键字迟到的结果不得覆盖新关键字结果', async (t) => {
  const pending = new Map();
  const { remote } = createRemote({
    records: [],
    onSearch: (keyword) => {
      if (keyword !== '张三' && keyword !== '张') return undefined;
      return new Promise((resolve) => {
        pending.set(keyword, (contacts) => resolve({ ok: true, value: { contacts, complete: true, hasMore: false } }));
      });
    },
  });
  const tree = await render(t, remote);

  // 先输入旧关键字“张”，再输入新关键字“张三”：两个请求都挂起。
  await typeInto(tree, 'direct-person', '张');
  await waitFor(() => pending.has('张'), { timeout: 3000 });
  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => pending.has('张三'), { timeout: 3000 });

  // 新关键字先回、旧关键字后回：迟到的旧结果必须被丢弃。
  pending.get('张三')([person('1001', '张三')]);
  await settle(80);
  pending.get('张')([person('9999', '张旧结果')]);
  await settle(300);

  const text = textOf(tree);
  assert.doesNotMatch(text, /张旧结果/u, '迟到的旧关键字结果覆盖了当前结果');
  assert.match(text, /张三/u);
  assert.equal(byTestId(tree, 'direct-person-hit-9999').length, 0);
  // 迟到的响应也不能把“搜索中”永远挂住。
  assert.notEqual(byTestId(tree, 'direct-person-search-input')[0].props.disabled, true, '搜索中状态未复位');
});

test('硬性：目录返回畸形 contacts（null/非数组）时不崩溃、不发错数据', async (t) => {
  const { remote } = createRemote({
    records: [],
    onSearch: () => ({ ok: true, value: { contacts: null, complete: true, hasMore: false } }),
  });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await settle(600);
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 0);
  // 面板仍然可交互：还能继续输入并触发下一次搜索。
  await typeInto(tree, 'direct-person', '李四');
  await settle(600);
  assert.equal(byTestId(tree, 'direct-person-search-input')[0].props.value, '李四');
});

test('硬性：目录搜索失败时给出错误提示且不崩溃，再次键入可恢复', async (t) => {
  let shouldFail = true;
  const { remote, calls } = createRemote({
    records: [],
    onSearch: () => {
      if (!shouldFail) return undefined;
      return { ok: false, error: Object.assign(new Error('boom'), { code: 'ecpan-search-failed' }) };
    },
  });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => /目录搜索失败/u.test(textOf(tree)), { timeout: 2000 });
  assert.match(textOf(tree), /目录搜索失败/u);
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 0);

  shouldFail = false;
  await typeInto(tree, 'direct-person', '李四');
  await waitFor(() => byTestId(tree, 'direct-person-hit-1001').length === 1, { timeout: 2000 });
  assert.ok(searchCalls(calls, 'user').length >= 2, '恢复后未重新发起搜索');
});

test('硬性：无命中时显示“未找到”提示', async (t) => {
  const { remote } = createRemote({
    records: [],
    onSearch: () => ({ ok: true, value: { contacts: [], complete: true, hasMore: false } }),
  });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '不存在的人');
  await waitFor(() => /未找到/u.test(textOf(tree)), { timeout: 2000 });
  assert.match(textOf(tree), /未找到/u);
});

test('硬性：离线/未就绪账号——输入禁用、给出原因、仍然没有搜索按钮', async (t) => {
  const { remote, calls } = createRemote({ bots: [OFFLINE_BOT] });
  const tree = await render(t, remote);

  const input = byTestId(tree, 'direct-person-search-input')[0];
  assert.equal(input.props.disabled, true);
  assert.match(textOf(tree), /搜索需要已连接且就绪的云空间账号/u);
  assert.equal(searchButtons(tree).length, 0);

  // 即使在禁用态被程序化触发，也不应发起目录搜索。
  await typeInto(tree, 'direct-person', '张三');
  await settle(500);
  assert.equal(searchCalls(calls, 'user').length, 0);
});

// ---------------------------------------------------------------------------
// 键盘与选择（回归）
// ---------------------------------------------------------------------------

test('硬性：↓/Enter 键盘选择命中仍可用；Escape 清空结果', async (t) => {
  const { remote, data } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => byTestId(tree, 'direct-person-hit-1001').length === 1, { timeout: 2000 });

  const input = byTestId(tree, 'direct-person-search-input')[0];
  await TestRenderer.act(async () => {
    input.props.onKeyDown({ key: 'Enter', preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
  });
  await settle(60);
  assert.ok(data.some((record) => record.chatKey === 'ecpan:app|u1001'), 'Enter 未选中命中项');

  // 第二次键入后 Escape 必须关闭结果列表。
  await typeInto(tree, 'group', '项目');
  await waitFor(() => byTestId(tree, 'group-hit-2002').length === 1, { timeout: 2000 });
  const groupInput = byTestId(tree, 'group-search-input')[0];
  await TestRenderer.act(async () => { groupInput.props.onKeyDown({ key: 'Escape', preventDefault() {} }); });
  assert.equal(byTestId(tree, 'group-hit-2002').length, 0, 'Escape 未关闭结果');
});

test('硬性：点击命中仍写入策略，且写入后清空关键字不再触发空搜索', async (t) => {
  const { remote, calls, data } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => byTestId(tree, 'direct-person-hit-1001').length === 1, { timeout: 2000 });
  const before = searchCalls(calls, 'user').length;
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-hit-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  await settle(80);

  assert.deepEqual(calls.find((call) => call[0] === 'set'), [
    'set', 'ecpan:app|u1001', { users: [{ id: '1001', canExecuteCommands: false }] },
  ]);
  assert.equal(data[0].chatKey, 'ecpan:app|u1001');
  assert.equal(byTestId(tree, 'direct-person-search-input')[0].props.value, '');
  await settle(500);
  assert.equal(searchCalls(calls, 'user').length, before, '添加后的清空不应再多发一次搜索');
});

// ---------------------------------------------------------------------------
// 可访问性
// ---------------------------------------------------------------------------

test('硬性：输入框保留 combobox 语义与 aria-label，搜索中可被读屏播报', async (t) => {
  let release;
  const { remote } = createRemote({
    records: [],
    onSearch: () => new Promise((resolve) => { release = () => resolve({ ok: true, value: { contacts: [person('1001', '张三')], complete: true, hasMore: false } }); }),
  });
  const tree = await render(t, remote);

  const input = byTestId(tree, 'direct-person-search-input')[0];
  assert.equal(input.props.role, 'combobox');
  assert.equal(input.props['aria-label'], '按人名或手机号搜索人');
  assert.equal(input.props['aria-autocomplete'], 'list');

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => typeof release === 'function', { timeout: 2000 });
  // 搜索中：要么 aria-busy，要么有 role=status 的进行中文案；二者至少有其一。
  const busy = input.props['aria-busy'] === true
    || tree.root.findAll((node) => node.props?.role === 'status').length > 0
    || /正在搜索/u.test(textOf(tree));
  assert.ok(busy, '搜索中没有任何可感知的状态提示');

  release();
  await settle(80);
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 1);
});

test('硬性：群内成员选择器同样输入即搜（第三个 picker 未遗漏）', async (t) => {
  const groupRecord = {
    chatKey: 'ecpan:app|g456',
    mode: 'allowlist',
    users: [],
    freeResponse: true,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  };
  const { remote, calls } = createRemote({ records: [groupRecord] });
  const tree = await render(t, remote);

  assert.equal(searchButtons(tree).length, 0);
  const input = byTestId(tree, 'group-member-search-input')[0];
  assert.ok(input, '群内成员选择器缺少搜索输入');
  await typeInto(tree, 'group-member', '张三');
  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  assert.equal(searchCalls(calls, 'user')[0][2], '张三');
});

test('硬性：搜索在途时输入框保持可编辑（不因 searching 禁用而吞掉后续键入）', async (t) => {
  let release;
  const { remote } = createRemote({
    records: [],
    onSearch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, value: { contacts: [person('1001', '张三')], complete: true, hasMore: false } });
    }),
  });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => typeof release === 'function', { timeout: 2000 });
  const input = byTestId(tree, 'direct-person-search-input')[0];
  assert.notEqual(input.props.disabled, true, '搜索在途时输入框被禁用，用户无法继续修正关键字');
  assert.equal(input.props['aria-busy'], true, '搜索在途时缺少 aria-busy');

  release();
  await settle(80);
});

test('硬性：纯空白输入不发请求，也不刷“请先输入”警告', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', '   ');
  await settle(600);
  assert.equal(searchCalls(calls, 'user').length, 0);
  assert.doesNotMatch(textOf(tree), /请先输入/u, '动态搜索不应在空输入时刷“请先输入”');
});

test('硬性：128 字符关键字（Host 上限）可以正常发起搜索', async (t) => {
  const keyword = 'a'.repeat(128);
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);

  await typeInto(tree, 'direct-person', keyword);
  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  assert.equal(searchCalls(calls, 'user')[0][2].length, 128);
});

test('硬性：搜索在途时卸载面板不崩溃、不更新已卸载组件', async (t) => {
  let release;
  const { remote } = createRemote({
    records: [],
    onSearch: () => new Promise((resolve) => {
      release = () => resolve({ ok: true, value: { contacts: [person('1001', '张三')], complete: true, hasMore: false } });
    }),
  });
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  await settle(40);
  await typeInto(tree, 'direct-person', '张三');
  await waitFor(() => typeof release === 'function', { timeout: 2000 });

  await TestRenderer.act(async () => { tree.unmount(); });
  release();
  await settle(120);
  // 默认情况下 React 的 setState-after-unmount 只是警告；这里确保它没有抛异常。
  assert.ok(true);
});

test('硬性：构建产物 lib/client.js 已同步——不再包含 *-search-button，避免装到旧 UI', () => {
  const source = readFileSync(resolve(root, 'lib/client.js'), 'utf8');
  assert.ok(source.length > 0, 'lib/client.js 为空');
  assert.doesNotMatch(source, /-search-button/u, 'lib/client.js 仍是旧 UI：未重新执行 npm run build');
});

test('（建议）中文输入法组合期间不触发搜索，组合结束只搜索最终文本', async (t) => {
  const { remote, calls } = createRemote({ records: [] });
  const tree = await render(t, remote);
  const input = byTestId(tree, 'direct-person-search-input')[0];

  if (typeof input.props.onCompositionStart !== 'function' && typeof input.props.onCompositionEnd !== 'function') {
    t.diagnostic('未实现 compositionstart/compositionend 处理：拼音输入过程中可能用未上屏的编码发起搜索');
    return;
  }

  await TestRenderer.act(async () => { input.props.onCompositionStart?.({}); });
  await typeInto(tree, 'direct-person', 'zhang');
  await settle(500);
  assert.equal(searchCalls(calls, 'user').length, 0, '组合输入未上屏就发起了搜索');

  await TestRenderer.act(async () => {
    input.props.onCompositionEnd?.({ target: { value: '张三' } });
  });
  await waitFor(() => searchCalls(calls, 'user').length > 0, { timeout: 2000 });
  const found = searchCalls(calls, 'user');
  assert.equal(found.at(-1)[2], '张三');
});
