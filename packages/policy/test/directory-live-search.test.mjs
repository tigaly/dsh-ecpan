/**
 * Host 侧目录搜索在「边输边搜」下的契约。
 *
 * 面板改成输入即搜以后，目录请求从"人手点一次"变成"每 300ms 一次"，因此 Host 必须
 * 自己顶住三件事：关键字归一化、同一关键字的并发合并、以及被截断时正确报告 hasMore。
 * 这些用例只打 createDirectoryFacade / createPolicyService 的公开行为，不碰 UI。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECTORY_KEYWORD_MAX,
  DIRECTORY_MAX_RESULTS,
  createDirectoryFacade,
  normalizeDirectoryKeyword,
} from '../src/directory.mjs';
import { createPolicyService } from '../src/service.mjs';
import { createPolicyStore } from '../src/store.mjs';

const BOT_ID = 'bot-local-1';
const SATORI_ID = 'ecpan:app';

function user(id, name = `用户${id}`) {
  return { userId: id, kind: 'user', name, label: `${name}（138****0000）`, deptName: '研发部' };
}

function group(id, name = `群${id}`) {
  return { userId: id, kind: 'group', name, label: name, memberCount: 12 };
}

/** 可手动 resolve/reject 的 deferred，用来把请求钉在飞行中。 */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

/**
 * @param {object} [options]
 * @param {(request: {query: string, scope: string}) => object|undefined} [options.respond]
 *   返回 undefined 走默认单条命中；返回 `{promise}`/Promise 则原样 await。
 */
function fakeClient({ respond } = {}) {
  const calls = [];
  const warnings = [];
  const provider = {
    async searchContacts(request) {
      calls.push(['searchContacts', request]);
      if (respond) {
        const custom = respond(request);
        if (custom !== undefined) return custom?.promise ?? custom;
      }
      const contacts = request.scope === 'users' ? [user('1001', '张三')] : [group('2002', '项目群')];
      return { contacts, complete: true, hasMore: false };
    },
  };
  const entry = {
    botId: BOT_ID,
    satoriId: SATORI_ID,
    identity: { displayName: '研发助手' },
    status: { ready: true },
    provider,
    channel: {
      async searchUsers(keyword) { calls.push(['searchUsers', keyword]); return { users: [], hasMore: false }; },
      async searchGroups(keyword) { calls.push(['searchGroups', keyword]); return { groups: [], hasMore: false }; },
    },
  };
  const client = {
    list() { return [{ botId: BOT_ID, satoriId: SATORI_ID, status: { ready: true } }]; },
    get(id) { return id === BOT_ID ? entry : null; },
  };
  return { calls, warnings, client, logger: { warn: (...args) => warnings.push(args) } };
}

function facadeOf(options) {
  const fake = fakeClient(options);
  return {
    ...fake,
    directory: createDirectoryFacade({ client: fake.client, logger: fake.logger }),
  };
}

// ---------------------------------------------------------------------------
// 关键字归一化
// ---------------------------------------------------------------------------

test('归一化：全角数字手机号转半角，中文姓名与内部单空格保持不变', () => {
  assert.equal(normalizeDirectoryKeyword('１３８００００００００'), '13800000000');
  assert.equal(normalizeDirectoryKeyword('张三'), '张三');
  assert.equal(normalizeDirectoryKeyword('张 三'), '张 三');
  // 全角括号是群名的一部分，不能被折叠成半角。
  assert.equal(normalizeDirectoryKeyword('研发（一组）'), '研发（一组）');
});

test('归一化：首尾空白、多空白、全角空格、NBSP 与被粘贴进来的不可见字符都被折叠', () => {
  assert.equal(normalizeDirectoryKeyword('  张三  '), '张三');
  assert.equal(normalizeDirectoryKeyword('张\t三\n丰'), '张 三 丰');
  assert.equal(normalizeDirectoryKeyword('张\u3000三'), '张 三');
  assert.equal(normalizeDirectoryKeyword('张\u00A0三'), '张 三');
  assert.equal(normalizeDirectoryKeyword('\u200B张\u200D三\uFEFF'), '张三');
  assert.equal(normalizeDirectoryKeyword('\u0000张三\u001F'), '张三');
  assert.equal(normalizeDirectoryKeyword('\u202E项目\u2066'), '项目');
});

test('归一化：纯数字关键字去掉内部空白（粘贴来的手机号），姓名里的空格保留', () => {
  assert.equal(normalizeDirectoryKeyword('138 0000 0000'), '13800000000');
  assert.equal(normalizeDirectoryKeyword(' １３８ ００００ ００００ '), '13800000000');
  assert.equal(normalizeDirectoryKeyword('+86 138 0000 0000'), '+8613800000000');
  assert.equal(normalizeDirectoryKeyword('张 三'), '张 三', '姓名内部空格是名字的一部分，不能删');
  assert.equal(normalizeDirectoryKeyword('研发 一组'), '研发 一组');
});

test('归一化：长度按 code point 计，128 个 emoji 通过、129 个报 ecpan-policy-invalid', () => {
  const emoji = '😀';
  assert.equal([...emoji].length, 1);
  assert.equal(emoji.length, 2, '代理对在 UTF-16 下占 2 个 code unit');
  assert.equal([...normalizeDirectoryKeyword(emoji.repeat(DIRECTORY_KEYWORD_MAX))].length, DIRECTORY_KEYWORD_MAX);
  assert.throws(() => normalizeDirectoryKeyword(emoji.repeat(DIRECTORY_KEYWORD_MAX + 1)), {
    code: 'ecpan-policy-invalid',
  });
  // 归一化发生在长度检查之前：全角数字折成半角后仍是 128 个字符。
  assert.equal(normalizeDirectoryKeyword('１'.repeat(DIRECTORY_KEYWORD_MAX)).length, DIRECTORY_KEYWORD_MAX);
});

test('归一化：非字符串一律拒绝，不做隐式 String() 转换', () => {
  for (const value of [undefined, null, 123, {}, ['张三']]) {
    assert.throws(() => normalizeDirectoryKeyword(value), { code: 'ecpan-policy-invalid' });
  }
});

// ---------------------------------------------------------------------------
// 空关键字：不触达 provider
// ---------------------------------------------------------------------------

test('空/纯空白/仅不可见字符：返回空结果且完全不触达连接器（无客户端也能返回）', async () => {
  const offline = createPolicyService({ store: createPolicyStore() });
  for (const keyword of ['', '   ', '\u3000\t', '\u200B\uFEFF']) {
    assert.deepEqual(await offline.searchDirectory(BOT_ID, keyword, 'user'), {
      contacts: [], complete: true, hasMore: false,
    });
  }

  const { calls, directory } = facadeOf();
  assert.deepEqual(await directory.search(BOT_ID, '  ', 'group'), { contacts: [], complete: true, hasMore: false });
  assert.deepEqual(calls, [], '空关键字不应打目录');
});

test('归一化后的关键字是 provider 实际收到的 query（全角数字/零宽字符/空格分隔）', async () => {
  const { calls, directory } = facadeOf();
  const result = await directory.search(BOT_ID, ' １３８\u200B ００００ ００００ ', 'user');
  assert.deepEqual(calls, [['searchContacts', { query: '13800000000', scope: 'users' }]]);
  assert.equal(result.contacts[0].id, '1001');
  assert.equal(result.contacts[0].chatKey, 'ecpan:app|u1001');
});

// ---------------------------------------------------------------------------
// 并发合并（防目录 RPC 风暴）
// ---------------------------------------------------------------------------

test('同一 (bot, scope, 关键字) 的并发请求只打一次目录，两个调用方拿到一致结果', async () => {
  const gate = deferred();
  const { calls, directory } = facadeOf({ respond: () => ({ promise: gate.promise }) });

  const first = directory.search(BOT_ID, '张三', 'user');
  const second = directory.search(BOT_ID, ' 张三 ', 'user');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1, '相同关键字应合并为一次 provider 调用');

  gate.resolve({ contacts: [user('1001', '张三')], complete: true, hasMore: false });
  const [left, right] = await Promise.all([first, second]);
  assert.deepEqual(left, right);
  assert.equal(left.contacts.length, 1);
  assert.equal(calls.length, 1);
});

test('不同关键字、不同 scope 之间不合并', async () => {
  const pending = [];
  const { calls, directory } = facadeOf({
    respond: (request) => {
      const gate = deferred();
      pending.push({ request, gate });
      return { promise: gate.promise };
    },
  });
  const first = directory.search(BOT_ID, '张三', 'user');
  const second = directory.search(BOT_ID, '张三丰', 'user');
  const third = directory.search(BOT_ID, '张三', 'group');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 3);
  for (const { request, gate } of pending) {
    gate.resolve({
      contacts: [request.scope === 'users' ? user('1001', '张三') : group('2002', '项目群')],
      complete: true,
      hasMore: false,
    });
  }
  await Promise.all([first, second, third]);
});

test('合并只在飞行中生效：上一次完成后同一关键字会重新查目录（不缓存实时数据）', async () => {
  const { calls, directory } = facadeOf();
  await directory.search(BOT_ID, '张三', 'user');
  await directory.search(BOT_ID, '张三', 'user');
  assert.equal(calls.length, 2);
});

test('失败不粘住：并发请求一起失败，且 in-flight 记录被清掉，重试会真正重新打目录', async () => {
  const gate = deferred();
  let attempt = 0;
  const { calls, directory } = facadeOf({
    respond: () => {
      attempt += 1;
      if (attempt === 1) return { promise: gate.promise };
      return undefined;
    },
  });

  const first = directory.search(BOT_ID, '张三', 'user');
  const second = directory.search(BOT_ID, '张三', 'user');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);

  gate.reject(Object.assign(new Error('directory failed'), { code: 'ecpan-search-failed' }));
  await assert.rejects(first, { code: 'ecpan-search-failed' });
  await assert.rejects(second, { code: 'ecpan-search-failed' });

  const retried = await directory.search(BOT_ID, '张三', 'user');
  assert.equal(retried.contacts.length, 1);
  assert.equal(calls.length, 2, '失败后必须能重新发起真正的目录请求');
});

// ---------------------------------------------------------------------------
// 结果归一化：去重、截断标记、脏数据
// ---------------------------------------------------------------------------

test('重复命中按 id 去重，保留第一条', async () => {
  const { directory } = facadeOf({
    respond: () => ({
      contacts: [user('1001', '张三'), user('1001', '张三重复'), user('1002', '李四')],
      complete: true,
      hasMore: false,
    }),
  });
  const result = await directory.search(BOT_ID, '张', 'user');
  assert.deepEqual(result.contacts.map((contact) => contact.id), ['1001', '1002']);
  assert.equal(result.contacts[0].name, '张三');
});

test(`provider 返回超过 ${DIRECTORY_MAX_RESULTS} 条时截断，并如实报告 hasMore/complete`, async () => {
  const many = Array.from({ length: DIRECTORY_MAX_RESULTS + 5 }, (_, index) => group(`${3000 + index}`));
  const { directory } = facadeOf({
    respond: () => ({ contacts: many, complete: true, hasMore: false }),
  });
  const result = await directory.search(BOT_ID, '项目', 'group');
  assert.equal(result.contacts.length, DIRECTORY_MAX_RESULTS);
  assert.equal(result.hasMore, true, '被本层截断时必须报告 hasMore，否则面板的“还有更多结果”永远不出现');
  assert.equal(result.complete, false);
});

test('provider 自己报告 hasMore 时保留标记', async () => {
  const { directory } = facadeOf({
    respond: () => ({ contacts: [group('2002')], complete: false, hasMore: true }),
  });
  const result = await directory.search(BOT_ID, '项目', 'group');
  assert.equal(result.hasMore, true);
  assert.equal(result.complete, false);
});

test('数组内的畸形命中（null/数字/数组）只跳过并警告，不让整次搜索失败', async () => {
  const { directory, warnings } = facadeOf({
    respond: () => ({
      contacts: [null, 42, ['x'], user('1001', '张三')],
      complete: true,
      hasMore: false,
    }),
  });
  const result = await directory.search(BOT_ID, '张', 'user');
  assert.deepEqual(result.contacts.map((contact) => contact.id), ['1001']);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /丢弃了 3 条无效命中/u);
});

test('kind 与 scope 不符仍 fail-closed：不能把群命中写进人白名单', async () => {
  const { directory } = facadeOf({
    respond: () => ({
      contacts: [{ userId: '2002', kind: 'group', name: '项目群' }],
      complete: true,
      hasMore: false,
    }),
  });
  await assert.rejects(directory.search(BOT_ID, '项目', 'user'), {
    code: 'ecpan-policy-directory-unavailable',
  });
});

test('结果形状不变：{contacts, complete, hasMore} + chatKey 走 satoriId 而非 botId', async () => {
  const { directory } = facadeOf();
  const users = await directory.search(BOT_ID, '张三', 'user');
  const groups = await directory.search(BOT_ID, '项目', 'group');
  assert.deepEqual(Object.keys(users).sort(), ['complete', 'contacts', 'hasMore']);
  assert.deepEqual(Object.keys(users.contacts[0]).sort(), [
    'chatKey', 'deptName', 'id', 'kind', 'label', 'memberCount', 'name',
  ]);
  assert.equal(users.contacts[0].chatKey, 'ecpan:app|u1001');
  assert.equal(groups.contacts[0].chatKey, 'ecpan:app|g2002');
});
