import { EcpanPolicyPanel } from './panel.mjs';
import { en, NS, zh } from './locales.mjs';
import { TYPERT_REMOTE } from './remote-contribution.mjs';

export const inject = ['remote', 'slots', 'locale'];
export const BUNDLE = '@tigaly/dsh-ecpan-policy';

/**
 * 面板入口。
 *
 * `ctx.remote.$mount(TYPERT_REMOTE)` 是官方约定的挂载方式
 * （`dsh-client-ui-im-connector/src/client/mount.ts:91-95`）。挂载失败不得拖垮
 * 面板：面板会渲染"Host 未暴露策略 Remote"，而不是白屏或假数据。
 */
export async function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ecpan-policy-ui: dictionaries');

  let remoteMounted = false;
  try {
    const dispose = await ctx.remote.$mount(TYPERT_REMOTE);
    ctx.effect(() => dispose, 'ecpan-policy-ui: remote');
    remoteMounted = typeof ctx.remote?.ecpanPolicy === 'object' && ctx.remote.ecpanPolicy !== null;
  } catch (error) {
    ctx.logger?.warn?.('[ecpan-policy] Remote 挂载失败，面板只显示提示', error);
  }

  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: BUNDLE,
    locale: NS,
    inject: () => ({ remote: ctx.remote, mounted: remoteMounted }),
  }, EcpanPolicyPanel));
}

export { EcpanPolicyPanel } from './panel.mjs';
export { en, NS, zh, translator } from './locales.mjs';
export { TYPERT_REMOTE } from './remote-contribution.mjs';
