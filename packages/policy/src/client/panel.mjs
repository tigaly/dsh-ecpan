import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { translator } from './locales.mjs';

const h = React.createElement;

const styles = `
.ecpan-policy,.ecpan-policy *{box-sizing:border-box}
.ecpan-policy{display:grid;gap:14px;width:100%;max-width:760px;min-width:0;color:var(--dsw-alias-label-primary);font:inherit}
.ecpan-policy__intro{display:grid;gap:7px;min-width:0}
.ecpan-policy__title{margin:0;font-size:16px;line-height:1.4;font-weight:650}
.ecpan-policy__copy{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.ecpan-policy__status{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.5}
.ecpan-policy__status-label{font-weight:650;flex:0 0 auto}
.ecpan-policy__status-value{min-width:0;flex:1 1 220px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.ecpan-policy__card{display:grid;gap:12px;min-width:0;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.ecpan-policy__card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.ecpan-policy__chatkey{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;font-weight:650;overflow-wrap:anywhere;min-width:0}
.ecpan-policy__field{display:grid;gap:6px;min-width:0}
.ecpan-policy__label{font-size:13px;font-weight:600}
.ecpan-policy__input,.ecpan-policy__select{width:100%;min-width:0;margin:0;padding:7px 9px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.45}
.ecpan-policy__input:focus,.ecpan-policy__select:focus{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ecpan-policy__input:disabled,.ecpan-policy__select:disabled{opacity:.58}
.ecpan-policy__hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.ecpan-policy__users{display:grid;gap:8px;min-width:0}
.ecpan-policy__user{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:8px;min-width:0}
.ecpan-policy__check{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.ecpan-policy__toggle{display:grid;gap:4px;min-width:0}
.ecpan-policy__toggle-label{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600}
.ecpan-policy__actions{display:flex;gap:8px;flex-wrap:wrap;min-width:0}
.ecpan-policy__button{min-height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.ecpan-policy__button--primary{border-color:var(--dsw-alias-border-l4)}
.ecpan-policy__button--danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-policy__button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ecpan-policy__button:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.ecpan-policy__button:disabled{opacity:.5;cursor:not-allowed}
.ecpan-policy__message{margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.ecpan-policy__message--error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-policy__message--success{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.ecpan-policy__message-title{display:block;font-weight:650;margin-bottom:4px}
@media(max-width:420px){.ecpan-policy__user{grid-template-columns:minmax(0,1fr)}.ecpan-policy__actions{display:grid;grid-template-columns:minmax(0,1fr)}.ecpan-policy__button{width:100%}}
`;

const EMPTY_DRAFT = Object.freeze({
  mode: 'allowlist',
  users: [],
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

function draftOf(record) {
  return {
    mode: record.mode === 'open' ? 'open' : 'allowlist',
    users: record.users.map((user) => ({ id: user.id, canExecuteCommands: user.canExecuteCommands === true })),
    freeResponse: record.freeResponse === true,
    steerRequiresCommand: record.steerRequiresCommand === true,
    privateOnlyCommands: record.privateOnlyCommands === true,
  };
}

/** Remote 失败按 code 判别（官方约定：绝不用 instanceof）。 */
function failureKey(error) {
  const text = String(error?.code ?? error?.message ?? '');
  if (text.includes('ecpan-policy-invalid')) return 'errorInvalid';
  if (text.includes('ecpan-policy-unavailable')) return 'errorUnavailable';
  return 'errorGeneric';
}

function patchOf(draft) {
  return {
    mode: draft.mode,
    users: draft.users
      .map((user) => ({ id: user.id.trim(), canExecuteCommands: user.canExecuteCommands === true }))
      .filter((user) => user.id.length > 0),
    freeResponse: draft.freeResponse,
    steerRequiresCommand: draft.steerRequiresCommand,
    privateOnlyCommands: draft.privateOnlyCommands,
  };
}

function ChatCard({ t, record, draft, busy, disabled, onChange, onSave, onRemove }) {
  const users = draft.users;
  const setUser = (index, patch) => {
    onChange({
      users: users.map((user, position) => (position === index ? { ...user, ...patch } : user)),
    });
  };
  return h('section', { className: 'ecpan-policy__card', 'data-testid': `chat-${record.chatKey}` },
    h('div', { className: 'ecpan-policy__card-head' },
      h('h5', { className: 'ecpan-policy__chatkey' }, record.chatKey),
      h('button', {
        type: 'button',
        className: 'ecpan-policy__button ecpan-policy__button--danger',
        disabled: disabled,
        'data-testid': `remove-${record.chatKey}`,
        onClick: onRemove,
      }, busy === 'remove' ? t('removing') : t('remove')),
    ),
    h('div', { className: 'ecpan-policy__field' },
      h('label', { className: 'ecpan-policy__label', htmlFor: `mode-${record.chatKey}` }, t('mode')),
      h('select', {
        id: `mode-${record.chatKey}`,
        className: 'ecpan-policy__select',
        value: draft.mode,
        disabled,
        'data-testid': `mode-${record.chatKey}`,
        onChange: (event) => onChange({ mode: event.target.value }),
      },
      h('option', { value: 'allowlist' }, t('modeAllowlist')),
      h('option', { value: 'open' }, t('modeOpen'))),
    ),
    h('div', { className: 'ecpan-policy__field' },
      h('span', { className: 'ecpan-policy__label' }, t('users')),
      users.length === 0
        ? h('p', { className: 'ecpan-policy__hint', 'data-testid': `users-empty-${record.chatKey}` }, t('usersEmpty'))
        : h('div', { className: 'ecpan-policy__users' }, users.map((user, index) => h('div', {
          className: 'ecpan-policy__user',
          key: `${record.chatKey}-${index}`,
        },
        h('input', {
          className: 'ecpan-policy__input',
          value: user.id,
          disabled,
          placeholder: t('userId'),
          'aria-label': t('userId'),
          'data-testid': `user-id-${record.chatKey}-${index}`,
          onChange: (event) => setUser(index, { id: event.target.value }),
        }),
        h('label', { className: 'ecpan-policy__check' },
          h('input', {
            type: 'checkbox',
            checked: user.canExecuteCommands,
            disabled,
            'data-testid': `user-commands-${record.chatKey}-${index}`,
            onChange: (event) => setUser(index, { canExecuteCommands: event.target.checked }),
          }),
          t('canExecuteCommands')),
        h('button', {
          type: 'button',
          className: 'ecpan-policy__button',
          disabled,
          'data-testid': `remove-user-${record.chatKey}-${index}`,
          onClick: () => onChange({ users: users.filter((_, position) => position !== index) }),
        }, t('removeUser')))),
      ),
      h('p', { className: 'ecpan-policy__hint' }, t('usersHint')),
      h('div', { className: 'ecpan-policy__actions' },
        h('button', {
          type: 'button',
          className: 'ecpan-policy__button',
          disabled,
          'data-testid': `add-user-${record.chatKey}`,
          onClick: () => onChange({ users: [...users, { id: '', canExecuteCommands: false }] }),
        }, t('addUser'))),
    ),
    h('div', { className: 'ecpan-policy__toggle' },
      h('label', { className: 'ecpan-policy__toggle-label' },
        h('input', {
          type: 'checkbox',
          checked: draft.freeResponse,
          disabled,
          'data-testid': `free-response-${record.chatKey}`,
          onChange: (event) => onChange({ freeResponse: event.target.checked }),
        }),
        t('freeResponse')),
      h('p', { className: 'ecpan-policy__hint' }, t('freeResponseHint'))),
    h('div', { className: 'ecpan-policy__toggle' },
      h('label', { className: 'ecpan-policy__toggle-label' },
        h('input', {
          type: 'checkbox',
          checked: draft.steerRequiresCommand,
          disabled,
          'data-testid': `steer-${record.chatKey}`,
          onChange: (event) => onChange({ steerRequiresCommand: event.target.checked }),
        }),
        t('steerRequiresCommand')),
      h('p', { className: 'ecpan-policy__hint' }, t('steerRequiresCommandHint'))),
    h('div', { className: 'ecpan-policy__toggle' },
      h('label', { className: 'ecpan-policy__toggle-label' },
        h('input', {
          type: 'checkbox',
          checked: draft.privateOnlyCommands,
          disabled,
          'data-testid': `private-only-${record.chatKey}`,
          onChange: (event) => onChange({ privateOnlyCommands: event.target.checked }),
        }),
        t('privateOnlyCommands')),
      h('p', { className: 'ecpan-policy__hint' }, t('privateOnlyCommandsHint'))),
    h('div', { className: 'ecpan-policy__actions' },
      h('button', {
        type: 'button',
        className: 'ecpan-policy__button ecpan-policy__button--primary',
        disabled,
        'data-testid': `save-${record.chatKey}`,
        onClick: onSave,
      }, busy === 'save' ? t('saving') : t('save'))),
  );
}

export function EcpanPolicyPanel({ t: suppliedT, locale, remote }) {
  const fallbackT = useMemo(() => translator(locale), [locale]);
  const t = typeof suppliedT === 'function' ? suppliedT : fallbackT;
  const policy = remote?.ecpanPolicy;
  const [state, setState] = useState({ phase: policy ? 'loading' : 'unavailable', records: [], status: null });
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const [newChatKey, setNewChatKey] = useState('');
  const mounted = useRef(true);

  useEffect(() => () => { mounted.current = false; }, []);

  const applyRecords = useCallback((records) => {
    const next = {};
    for (const record of records) next[record.chatKey] = draftOf(record);
    setDrafts(next);
  }, []);

  const reload = useCallback(async () => {
    if (!policy) return;
    try {
      const [records, status] = await Promise.all([policy.list(), policy.status()]);
      if (!mounted.current) return;
      applyRecords(Array.isArray(records) ? records : []);
      setState({ phase: 'ready', records: Array.isArray(records) ? records : [], status: status ?? null });
    } catch (error) {
      if (!mounted.current) return;
      setState((previous) => ({ ...previous, phase: 'failed' }));
      setFailure(error);
    }
  }, [policy, applyRecords]);

  useEffect(() => { void reload(); }, [reload]);

  const run = async (key, task, noticeKey) => {
    if (busy) return;
    setBusy(key);
    setFailure(null);
    setNotice(null);
    try {
      await task();
      await reload();
      if (mounted.current) setNotice(t(noticeKey));
    } catch (error) {
      if (mounted.current) setFailure(error);
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const disabled = busy !== null;
  const backend = state.status?.backend === 'storage' ? 'storage' : 'memory';

  return h('section', { className: 'ecpan-policy' },
    h('style', null, styles),
    h('div', { className: 'ecpan-policy__intro' },
      h('h4', { className: 'ecpan-policy__title' }, t('title')),
      h('p', { className: 'ecpan-policy__copy' }, t('description')),
    ),
    state.phase === 'unavailable'
      ? h('div', { className: 'ecpan-policy__message ecpan-policy__message--error', role: 'alert', 'data-testid': 'remote-missing' },
        h('span', { className: 'ecpan-policy__message-title' }, t('remoteMissingTitle')),
        t('remoteMissingBody'))
      : h('div', { className: 'ecpan-policy__status' },
        h('span', { className: 'ecpan-policy__status-label' }, t('storageLabel')),
        h('span', { className: 'ecpan-policy__status-value', role: 'status', 'aria-live': 'polite' },
          t(backend === 'storage' ? 'storageStorage' : 'storageMemory'),
          state.status
            ? ` ${t('statusLine', { chats: state.status.chats ?? state.records.length, backend })}`
            : ''),
      ),
    state.phase !== 'unavailable' && state.status?.damaged?.length
      ? h('p', { className: 'ecpan-policy__message ecpan-policy__message--error' },
        t('damagedLine', { keys: state.status.damaged.join(', ') }))
      : null,
    failure
      ? h('div', { className: 'ecpan-policy__message ecpan-policy__message--error', role: 'alert', 'data-testid': 'policy-failure' },
        h('span', { className: 'ecpan-policy__message-title' }, t('failedTitle')),
        t(failureKey(failure)))
      : null,
    notice
      ? h('p', { className: 'ecpan-policy__message ecpan-policy__message--success', role: 'status', 'data-testid': 'policy-notice' }, notice)
      : null,
    state.phase === 'unavailable' ? null : h('div', { className: 'ecpan-policy__intro' },
      h('h5', { className: 'ecpan-policy__label' }, t('chatsLabel')),
      state.records.length === 0
        ? h('p', { className: 'ecpan-policy__hint', 'data-testid': 'chats-empty' }, t('chatsEmpty'))
        : null,
    ),
    state.phase === 'unavailable' ? null : state.records.map((record) => h(ChatCard, {
      key: record.chatKey,
      t,
      record,
      draft: drafts[record.chatKey] ?? draftOf(record),
      busy,
      disabled,
      onChange: (patch) => setDrafts((previous) => {
        const current = previous[record.chatKey] ?? draftOf(record);
        return { ...previous, [record.chatKey]: { ...current, ...patch } };
      }),
      onSave: () => run(record.chatKey, () => policy.set(record.chatKey, patchOf(drafts[record.chatKey] ?? EMPTY_DRAFT)), 'savedNotice'),
      onRemove: () => run('remove', () => policy.remove(record.chatKey), 'removedNotice'),
    })),
    state.phase === 'unavailable' ? null : h('div', { className: 'ecpan-policy__field' },
      h('h5', { className: 'ecpan-policy__label' }, t('addTitle')),
      h('input', {
        className: 'ecpan-policy__input',
        value: newChatKey,
        disabled,
        placeholder: t('chatKeyPlaceholder'),
        'aria-label': t('chatKey'),
        'data-testid': 'new-chat-key',
        onChange: (event) => setNewChatKey(event.target.value),
      }),
      h('p', { className: 'ecpan-policy__hint' }, t('chatKeyHint')),
      h('div', { className: 'ecpan-policy__actions' },
        h('button', {
          type: 'button',
          className: 'ecpan-policy__button ecpan-policy__button--primary',
          disabled: disabled || newChatKey.trim().length === 0,
          'data-testid': 'add-chat',
          onClick: () => {
            const chatKey = newChatKey.trim();
            void run('new', async () => {
              await policy.set(chatKey, { ...EMPTY_DRAFT });
              setNewChatKey('');
            }, 'addedNotice');
          },
        }, t('add')),
        h('button', {
          type: 'button',
          className: 'ecpan-policy__button',
          disabled,
          'data-testid': 'refresh-policy',
          onClick: () => { void reload(); },
        }, t('refresh'))),
    ),
  );
}
