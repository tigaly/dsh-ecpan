import { isDeepStrictEqual } from 'node:util';

/**
 * `im/message` 前置判定：命令权限、群内免 @、steer 门槛。
 *
 * 三项以外的消息一律 `next()`，交给连接器的 router（它只处理 `addressed`）
 * 和官方 session-commands。这里没有"顺手接管"的兜底路径：双 owner 会让同一个
 * 聊天出现两条会话/两次投递。
 */

/** 处理结果的归属标识。 */
export const ECPAN_POLICY_BY = 'ecpan-policy';

/**
 * 会话复用必须与连接器 router 完全同源：同一个 owner、同一个键前缀、同一个
 * 输出渲染器 id。否则同一个聊天会同时存在两个会话，历史互不可见。
 * 证据：`dsh-im-connector-ecpan/src/official/router.mjs:4-9,53-63`。
 */
export const ECPAN_CONVERSATION_OWNER = 'im-connector-ecpan';
export const ECPAN_COMPOSITION_RESET_REASON = 'ecpan:composition';
export const ECPAN_FINAL_TEXT_OUTPUT = 'ecpan-final-text';

/** 会话键（与 router 的 `ecpanConversationKey` 同形）。 */
export function ecpanConversationKey(chatKey) {
  return `conversation:${chatKey}`;
}

export const POLICY_TEXTS = Object.freeze({
  commandDenied: '你可以发送普通消息，但没有执行命令的权限。请联系管理员在「云空间策略」面板中，为当前会话开启你的命令权限后重试。',
  privateOnly: '该命令仅支持私聊使用，群聊里不会执行。请在与机器人的私聊中重试。',
  unavailable: '云空间策略数据不可用，已按安全默认拒绝本次操作。请检查 DSH 日志中的 ecpan-policy 记录后重试。',
});

function compositionOf(dispatch) {
  return {
    agentPreset: dispatch.agentPreset,
    cwd: dispatch.cwd,
    provider: dispatch.provider,
    model: dispatch.model,
    ...(dispatch.restrict === undefined ? {} : { restrict: dispatch.restrict }),
  };
}

/**
 * 输出渲染器：连接器存储的 `access.dispatch` 才是权威原文，`SourceConfig`
 * 会把省略的 `output` 解析成 `none`，因此能读到原始记录时必须读它。
 * @param {object} ctx - Host 上下文（只需要可选的 `imConnector`）。
 * @param {object} event - `im/message` 事件。
 */
function rawDispatchOf(ctx, event) {
  if (typeof ctx?.imConnector?.list !== 'function') return undefined;
  return ctx.imConnector.list().find((bot) => bot.platform === 'ecpan'
    && bot.satoriId === event.bot.id
    && `im-connector:${bot.id}` === event.source.id)?.access?.dispatch;
}

function outputOf(ctx, event) {
  const { dispatch } = event.source;
  const raw = rawDispatchOf(ctx, event);
  if (raw !== undefined) return raw.output === undefined ? ECPAN_FINAL_TEXT_OUTPUT : raw.output;
  return Object.hasOwn(dispatch, 'output') && dispatch.output !== undefined
    ? dispatch.output
    : ECPAN_FINAL_TEXT_OUTPUT;
}

/**
 * 打开（或复用）该聊天的会话，组合变化时只重置这一个聊天。
 * @param {object} ctx - Host 上下文。
 * @param {object} event - `im/message` 事件。
 * @param {string} key - `conversation:<chatKey>`。
 */
async function ensureConversation(ctx, event, key) {
  const { sessions } = ctx.im;
  const composition = compositionOf(event.source.dispatch);
  let known = sessions.get(key);
  if (known !== undefined && !isDeepStrictEqual(known.composition, composition)) {
    await sessions.reset(key, ECPAN_COMPOSITION_RESET_REASON, {
      expectedGeneration: known.generation,
    });
    known = sessions.get(key);
  }
  return sessions.ensure({
    key,
    owner: ECPAN_CONVERSATION_OWNER,
    composition,
    bindings: [{
      chat: event.message.chat.key,
      writable: event.source.writable,
      home: true,
    }],
    output: outputOf(ctx, event),
  });
}

function handled(sessions = []) {
  return { kind: 'handled', by: ECPAN_POLICY_BY, sessions };
}

/**
 * 发一条中文拒绝文案。回复失败只记日志：拒绝本身已经成立，不能让 IM 写失败
 * 把整条 waterfall 掀翻（那会让消息变成"没人处理"而不是"被拒绝"）。
 * @param {object} event - `im/message` 事件。
 * @param {string} text - 简体中文文案。
 * @param {object} logger - 诊断日志。
 */
async function replyDenied(event, text, logger) {
  if (typeof event.reply !== 'function') return false;
  try {
    await event.reply(text);
    return true;
  } catch (error) {
    logger?.warn?.('[ecpan-policy] 拒绝文案发送失败', error);
    return false;
  }
}

/**
 * 创建前置监听器。
 *
 * @param {object} options - 依赖。
 * @param {object} options.ctx - Host 上下文（`ctx.im` 必填）。
 * @param {object} options.store - `createPolicyStore()` 的返回值。
 * @param {object} [options.logger] - 诊断日志。
 * @param {object} [options.texts] - 覆盖拒绝文案（测试用）。
 * @returns {(event: object, next: () => Promise<object>) => Promise<object>} waterfall 处理器。
 */
export function createEcpanPolicyHandler({ ctx, store, logger, texts = POLICY_TEXTS }) {
  return async function ecpanPolicy(event, next) {
    const { message, source } = event ?? {};
    if (event?.bot?.platform !== 'ecpan') return next();
    if (message?.sender?.self === true) return next();
    if (source?.dispatch === undefined) return next();
    const chatKey = message?.chat?.key;
    if (typeof chatKey !== 'string' || chatKey.length === 0) return next();

    const direct = message.chat?.ref?.type === 'direct';
    const senderId = message.sender?.id;
    const addressed = message.addressed === true;
    const isCommand = message.command !== undefined && addressed;

    let state;
    try {
      state = await store.resolve(chatKey, senderId);
    } catch (error) {
      logger?.warn?.('[ecpan-policy] 策略求值失败，按 policy-unavailable 处理', error);
      state = { unavailable: true, reason: 'policy-unavailable' };
    }

    if (state.unavailable === true) {
      // 存储坏了只拒绝"本来会被放行"的东西；不接管普通消息，避免抢走 router 的活。
      if (!isCommand) return next();
      await replyDenied(event, texts.unavailable, logger);
      return handled();
    }

    // 1) 命令权限：私聊限定 + 逐用户 canExecuteCommands。
    if (isCommand) {
      if (state.privateOnlyCommands && !direct) {
        await replyDenied(event, texts.privateOnly, logger);
        return handled();
      }
      if (state.canExecuteCommands !== true) {
        await replyDenied(event, texts.commandDenied, logger);
        return handled();
      }
    }

    // 2) 群内免 @：非 direct、未 @ 该机器人，且该聊天开了免 @。
    const freeResponse = !direct && addressed === false && state.freeResponse === true;
    // 3) steer 门槛：把「本来会发生的投递」降级为 followup，不去打断当前轮。
    //
    //    【一句话语义，别简化回单条件】
    //    只有当这一条本来就会投递（`addressed` 或该群开了 `freeResponse`）时，才谈投递模式；
    //    否则一律 `next()`，交回官方链路。
    //
    //    为什么门槛必须带这个前置条件：官方 router 只接手 addressed 消息，本插件只为
    //    freeResponse 打开时的未 @ 群消息额外投递。若让门槛自身成立就投递，
    //    `freeResponse` 关着的群会对名单外成员的每条未 @ 消息自动回话——等于强制开免 @，
    //    并把群内普通聊天送进模型。反过来说，也不能漏掉免 @ 投递：那种消息同样可能在
    //    忙碌时到达，旧侧 canAutomaticallySteer 只按发送者的命令权限判定，与是否 @ 无关。
    //    判据表见 README「投递判据」与 test/handler.test.mjs 的表驱动用例。
    const delivery = source.dispatch.delivery ?? 'steer';
    const willDeliver = addressed || freeResponse;
    const steerBlocked = willDeliver && delivery === 'steer'
      && state.steerRequiresCommand === true && state.canExecuteCommands !== true;
    if (!steerBlocked && !freeResponse) return next();

    // 被门槛拦下的投递一律走 followup；其余保持 dispatch 指定的模式。
    const mode = steerBlocked ? 'followup' : delivery;
    const key = ecpanConversationKey(chatKey);
    let record;
    try {
      record = await ensureConversation(ctx, event, key);
    } catch (error) {
      logger?.warn?.('[ecpan-policy] 打开会话失败，回退给 router 处理', error);
      return next();
    }
    const prior = ctx.im.sessions.deliveredTo(key, message.key);
    if (prior !== undefined) return handled([prior]);
    try {
      // 投递 id 保持官方默认（message.key），与 router 共用同一去重窗口。
      await event.deliver(record.sessionId, { mode, media: true });
    } catch (error) {
      logger?.warn?.('[ecpan-policy] 投递失败，回退给 router 处理', error);
      return next();
    }
    return handled([record.sessionId]);
  };
}
