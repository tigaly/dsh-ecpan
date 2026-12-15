import { EcpanPolicyPanel } from './panel.mjs';
import { en, NS, zh } from './locales.mjs';
import { TYPERT_REMOTE } from './remote-contribution.mjs';

export const inject = ['remote', 'slots', 'locale'];
export const BUNDLE = '@tigaly/dsh-ecpan-policy';

function registerPanel(scope, remote, mounted) {
  return scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
    name: 'plugins.bundle.config',
    key: BUNDLE,
    locale: NS,
    inject: () => ({ remote, mounted }),
  }, EcpanPolicyPanel));
}

/**
 * 面板入口。
 *
 * `ctx.remote.$mount(TYPERT_REMOTE)` 是官方约定的挂载方式
 * （`dsh-client-ui-im-connector/src/client/mount.ts:91-95`）。挂载失败不得拖垮
 * 面板：面板会渲染"Host 未暴露策略 Remote"，而不是白屏或假数据。
 */
export async function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ecpan-policy-ui: dictionaries');

  try {
    const dispose = await ctx.remote.$mount(TYPERT_REMOTE);
    ctx.effect(() => dispose, 'ecpan-policy-ui: remote');
    let registered = false;
    // $mount 创建的是嵌套服务 remote.ecpanPolicy，而当前 Context 只声明了
    // `remote`。必须在显式 inject 嵌套服务的 Context 中读取；直接在面板
    // render 里读 ctx.remote.ecpanPolicy 会被 Cordis 拒绝，再被 Slot 隔离。
    await ctx.inject(['remote.ecpanPolicy', 'slots'], (scoped) => {
      const policy = scoped.get('remote.ecpanPolicy');
      if (!policy || typeof policy !== 'object') return;
      registerPanel(scoped, { ecpanPolicy: policy }, true);
      registered = true;
    });
    if (registered) return;
  } catch (error) {
    ctx.logger?.warn?.('[ecpan-policy] Remote 挂载失败，面板只显示提示', error);
  }

  registerPanel(ctx, {}, false);
}

export { EcpanPolicyPanel } from './panel.mjs';
export { en, NS, zh, translator } from './locales.mjs';
export { TYPERT_REMOTE } from './remote-contribution.mjs';
