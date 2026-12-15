import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { translator } from './locales.mjs';

const h = React.createElement;

const styles = `
.ecpan-policy,.ecpan-policy *{box-sizing:border-box}
.ecpan-policy{display:grid;gap:14px;width:100%;max-width:760px;min-width:0;color:var(--dsw-alias-label-primary);font:inherit}
.ecpan-policy__intro{display:grid;gap:7px;min-width:0}
.ecpan-policy__title{margin:0;font-size:16px;line-height:1.4;font-weight:650}
.ecpan-policy__copy,.ecpan-policy__hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.ecpan-policy__status{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.5}
.ecpan-policy__status-copy{min-width:0;flex:1 1 260px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.ecpan-policy__status-label{font-weight:650;color:var(--dsw-alias-label-primary);margin-right:7px}
.ecpan-policy__card{display:grid;gap:12px;min-width:0;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.ecpan-policy__card--current{border-color:var(--dsw-alias-border-l4)}
.ecpan-policy__heading{margin:0;font-size:14px;line-height:1.45;font-weight:650;overflow-wrap:anywhere}
.ecpan-policy__field{display:grid;gap:6px;min-width:0}
.ecpan-policy__label{font-size:13px;font-weight:600}
.ecpan-policy__input,.ecpan-policy__select{width:100%;min-width:0;margin:0;padding:7px 9px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.45}
.ecpan-policy__input:focus,.ecpan-policy__select:focus{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ecpan-policy__input:disabled,.ecpan-policy__select:disabled{opacity:.58}
.ecpan-policy__picker{display:grid;gap:8px;min-width:0}
.ecpan-policy__chips{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-height:40px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform)}
.ecpan-policy__chip{display:inline-flex;align-items:center;gap:3px;max-width:100%;padding:2px 3px 2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px}
.ecpan-policy__chip[data-active="true"]{border-color:var(--dsw-alias-state-business-primary)}
.ecpan-policy__chip-name{min-width:0;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 2px;color:var(--dsw-alias-label-primary)}
.ecpan-policy__chip-scope{min-width:0;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px}
.ecpan-policy__chip-select,.ecpan-policy__chip-command,.ecpan-policy__chip-remove{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}
.ecpan-policy__chip-select{padding:0;text-align:left;min-width:0}
.ecpan-policy__chip-command{flex:0 0 auto;padding:1px 6px;border:1px solid var(--dsw-alias-border-l3);border-radius:4px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11px}
.ecpan-policy__chip-command[aria-pressed="true"]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);font-weight:600}
.ecpan-policy__chip-remove{flex:0 0 auto;min-width:24px;min-height:22px;padding:0 4px;border-radius:4px;color:var(--dsw-alias-label-secondary);font-size:15px}
.ecpan-policy__chip-remove:hover:not(:disabled){color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover)}
.ecpan-policy__chip-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5}
.ecpan-policy__search-row{display:flex;min-width:0}
.ecpan-policy__search-row .ecpan-policy__input{flex:1 1 auto;border:0;background:var(--dsw-alias-bg-layer-1)}
.ecpan-policy__results{display:grid;gap:2px;max-height:216px;overflow-y:auto;margin:0;padding:4px;list-style:none;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.ecpan-policy__hit{display:grid;gap:2px;width:100%;min-width:0;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;font:inherit;cursor:pointer}
.ecpan-policy__hit[data-active="true"],.ecpan-policy__hit:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ecpan-policy__hit-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.ecpan-policy__hit-detail{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px}
.ecpan-policy__note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.ecpan-policy__note[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
.ecpan-policy__note[data-tone="warning"]{color:var(--dsw-alias-state-warn-primary)}
.ecpan-policy__actions{display:flex;gap:8px;flex-wrap:wrap;min-width:0}
.ecpan-policy__button{min-height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.ecpan-policy__button--primary{border-color:var(--dsw-alias-border-l4)}
.ecpan-policy__button--danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-policy__button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ecpan-policy__button:focus-visible,.ecpan-policy__chip button:focus-visible,.ecpan-policy__hit:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.ecpan-policy__button:disabled,.ecpan-policy__chip button:disabled{opacity:.5;cursor:not-allowed}
.ecpan-policy__toggle{display:grid;gap:4px;min-width:0}
.ecpan-policy__toggle-label{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600}
.ecpan-policy__message{margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.ecpan-policy__message--error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-policy__message--success{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.ecpan-policy__message-title{display:block;font-weight:650;margin-bottom:4px}
.ecpan-policy__legacy-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
@media(max-width:420px){.ecpan-policy__chip-name{max-width:160px}}
`;

const EMPTY_GROUP = Object.freeze({
  mode: 'allowlist',
  users: Object.freeze([]),
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

/** Remote 失败按 code 判别（官方约定：绝不用 instanceof）。 */
function failureKey(error) {
  const text = String(error?.code ?? error?.message ?? '');
  if (text.includes('ecpan-policy-directory-unavailable') || text.includes('ecpan-client-forbidden')) return 'errorDirectory';
  if (text.includes('ecpan-policy-unknown-bot')) return 'errorUnknownBot';
  if (text.includes('ecpan-search-failed') || text.includes('ecpan-group-search-failed')) return 'errorSearch';
  if (text.includes('ecpan-policy-invalid')) return 'errorInvalid';
  if (text.includes('ecpan-policy-unavailable')) return 'errorUnavailable';
  return 'errorGeneric';
}

/** 官方 ClientRemote 的一元端点返回 RemoteResult，业务拒绝不会 reject。 */
async function unwrapRemote(call) {
  const result = await call;
  if (result?.ok === true) return result.value;
  if (result?.ok === false) throw result.error;
  throw new Error('ecpan-policy: Remote returned an invalid result envelope');
}

function nameKey(botKey, kind, id) {
  return `${botKey}\u0000${kind}\u0000${id}`;
}

function readableLabel(t, kind, id, label) {
  return label && label !== id
    ? label
    : t(kind === 'group' ? 'unknownGroup' : 'unknownPerson', { id });
}

function upsertUser(users, id, canExecuteCommands) {
  const entry = { id, canExecuteCommands: canExecuteCommands === true };
  const known = users.some((user) => user.id === id);
  return known
    ? users.map((user) => (user.id === id ? { ...user, ...entry } : user))
    : [...users, entry];
}

function viewOf(record, satoriId) {
  const segments = typeof record?.chatKey === 'string' ? record.chatKey.split('|') : [];
  if (segments.length !== 2 || segments[0] !== satoriId) return { record, kind: 'unknown', id: record?.chatKey ?? '' };
  const chatId = segments[1];
  if (chatId.startsWith('u') && chatId.length > 1) return { record, kind: 'user', id: chatId.slice(1) };
  if (chatId.startsWith('g') && chatId.length > 1) return { record, kind: 'group', id: chatId.slice(1) };
  return { record, kind: 'unknown', id: record.chatKey };
}

function PolicySwitch({ t, label, hint, checked, disabled, onChange, testId }) {
  return h('div', { className: 'ecpan-policy__toggle' },
    h('label', { className: 'ecpan-policy__toggle-label' },
      h('input', {
        type: 'checkbox',
        checked: checked === true,
        disabled,
        'data-testid': testId,
        onChange: (event) => onChange(event.target.checked),
      }),
      t(label)),
    h('p', { className: 'ecpan-policy__hint' }, t(hint)));
}

/**
 * 人/群共用的目录选择器。唯一文本输入是搜索关键字；只有点击真实目录命中项
 * 才能新增，因此不存在“输入裸 id / 会话键再保存”的旁路。
 */
function DirectoryPicker({
  t,
  kind,
  scopeKey,
  testPrefix,
  selected,
  names,
  disabled,
  searchAvailable,
  revision,
  search,
  resolve,
  onAdd,
  onRemove,
  onToggleCommand,
  onSelect,
  activeId,
  emptyText,
  matchChatKey = false,
  extraIds = [],
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [expanded, setExpanded] = useState(false);
  const sequence = useRef(0);
  const timer = useRef(null);
  const composing = useRef(false);
  const alive = useRef(true);
  const listId = useId();
  const idKey = selected.map((entry) => entry.id).join(',');
  const extraIdKey = extraIds.join(',');
  const canSearch = searchAvailable && typeof search === 'function';

  useEffect(() => () => {
    alive.current = false;
    clearTimeout(timer.current);
    sequence.current += 1;
  }, []);

  // 保存的 users[] / 群记录只有裸 id；加载时用同一共享客户端解析成名字。
  useEffect(() => {
    if (typeof resolve !== 'function') return undefined;
    const wanted = [...new Set([...selected.map((entry) => entry.id), ...extraIds])];
    const missing = wanted.filter((id) => !names[nameKey(scopeKey, kind, id)]);
    if (missing.length === 0) return undefined;
    let cancelled = false;
    Promise.resolve(resolve(missing, kind)).catch(() => {
      if (!cancelled && alive.current) setNote({ tone: 'warning', text: t('nameResolutionFailed') });
    });
    return () => { cancelled = true; };
  }, [idKey, extraIdKey, kind, resolve, revision, scopeKey]);

  const available = hits.filter((hit) => !selected.some((entry) => (
    entry.id === hit.id && (!matchChatKey || entry.chatKey === hit.chatKey)
  )));
  const controlsDisabled = disabled || adding;

  const runSearch = (raw, immediate = false) => {
    clearTimeout(timer.current);
    const keyword = String(raw ?? '').trim();
    const ticket = ++sequence.current;
    setHits([]);
    setHasMore(false);
    setActiveIndex(-1);
    setNote(null);
    if (!keyword || !canSearch || composing.current) {
      setSearching(false);
      return;
    }
    setSearching(true);
    timer.current = setTimeout(async () => {
      try {
        const found = await search(keyword, kind);
        if (!alive.current || ticket !== sequence.current) return;
        const list = Array.isArray(found?.contacts) ? found.contacts : [];
        setHits(list);
        setHasMore(found?.hasMore === true);
        setActiveIndex(list.length > 0 ? 0 : -1);
        setNote(list.length === 0 ? {
          tone: 'warning',
          text: t(kind === 'group' ? 'searchNoGroup' : 'searchNoPerson', { query: keyword }),
        } : null);
      } catch (error) {
        if (!alive.current || ticket !== sequence.current) return;
        setHits([]);
        setHasMore(false);
        setActiveIndex(-1);
        setNote({ tone: 'error', text: t(failureKey(error)) });
      } finally {
        if (alive.current && ticket === sequence.current) setSearching(false);
      }
    }, immediate ? 0 : 300);
  };

  const choose = async (hit) => {
    if (controlsDisabled || typeof onAdd !== 'function') return;
    clearTimeout(timer.current);
    sequence.current += 1;
    setSearching(false);
    setAdding(true);
    setNote(null);
    try {
      const saved = await onAdd(hit);
      if (saved === false || !alive.current) return;
      setQuery('');
      setHits([]);
      setHasMore(false);
      setActiveIndex(-1);
    } catch (error) {
      if (alive.current) setNote({ tone: 'error', text: t(failureKey(error)) });
    } finally {
      if (alive.current) setAdding(false);
    }
  };

  const collapsed = !expanded && selected.length > 12;
  const visible = collapsed ? selected.slice(0, 12) : selected;
  const searchLabel = t(kind === 'group' ? 'groupSearch' : 'personSearch');

  return h('div', { className: 'ecpan-policy__picker', 'data-testid': `${testPrefix}-picker` },
    h('div', { className: 'ecpan-policy__chips', 'aria-label': searchLabel },
      visible.length === 0
        ? h('span', { className: 'ecpan-policy__chip-empty' },
          emptyText ?? t(kind === 'group' ? 'groupsEmpty' : 'peopleEmpty'))
        : visible.map((entry) => {
          const label = readableLabel(t, kind, entry.id, names[nameKey(scopeKey, kind, entry.id)]);
          const testKey = entry.testKey ?? entry.id;
          const scopeName = entry.showScope
            ? readableLabel(t, 'user', entry.ownerId, names[nameKey(scopeKey, 'user', entry.ownerId)])
            : null;
          const fullLabel = scopeName ? `${label} · ${t('directScope', { name: scopeName })}` : label;
          return h('span', {
            className: 'ecpan-policy__chip',
            key: entry.key ?? entry.id,
            title: fullLabel,
            'data-active': kind === 'group' && entry.id === activeId ? 'true' : undefined,
            'data-testid': `${testPrefix}-chip-${testKey}`,
          },
          onSelect
            ? h('button', {
              type: 'button',
              className: 'ecpan-policy__chip-select ecpan-policy__chip-name',
              disabled: controlsDisabled,
              'aria-pressed': entry.id === activeId,
              'aria-label': t('selectGroup', { label }),
              onClick: () => onSelect(entry.id),
            }, label)
            : h('span', { className: 'ecpan-policy__chip-name' }, label),
          scopeName ? h('span', { className: 'ecpan-policy__chip-scope' }, t('directScope', { name: scopeName })) : null,
          typeof onToggleCommand === 'function'
            ? h('button', {
              type: 'button',
              className: 'ecpan-policy__chip-command',
              disabled: controlsDisabled,
              'aria-pressed': entry.canExecuteCommands === true,
              'aria-label': t('toggleCommand', { label: fullLabel }),
              'data-testid': `${testPrefix}-command-${testKey}`,
              onClick: () => onToggleCommand(entry, entry.canExecuteCommands !== true),
            }, t(entry.canExecuteCommands === true ? 'commandOn' : 'commandOff'))
            : null,
          h('button', {
            type: 'button',
            className: 'ecpan-policy__chip-remove',
            disabled: controlsDisabled,
            'aria-label': t(kind === 'group' ? 'removeGroup' : 'removePerson', { label: fullLabel }),
            'data-testid': `${testPrefix}-remove-${testKey}`,
            onClick: () => onRemove(entry),
          }, '×'));
        }),
      collapsed
        ? h('button', {
          type: 'button', className: 'ecpan-policy__button',
          onClick: () => setExpanded(true),
        }, t('expand', { count: selected.length - 12 }))
        : (expanded && selected.length > 12
          ? h('button', {
            type: 'button', className: 'ecpan-policy__button',
            onClick: () => setExpanded(false),
          }, t('collapse'))
          : null)),
    h('div', { className: 'ecpan-policy__search-row' },
      h('input', {
        className: 'ecpan-policy__input',
        value: query,
        disabled: controlsDisabled || !canSearch,
        placeholder: t(kind === 'group' ? 'groupSearchPlaceholder' : 'personSearchPlaceholder'),
        autoComplete: 'off',
        spellCheck: false,
        maxLength: 128,
        role: 'combobox',
        'aria-label': searchLabel,
        'aria-expanded': available.length > 0,
        'aria-controls': listId,
        'aria-autocomplete': 'list',
        'aria-busy': searching || undefined,
        'aria-activedescendant': available[activeIndex]
          ? `${listId}-${available[activeIndex].id}` : undefined,
        'data-testid': `${testPrefix}-search-input`,
        onChange: (event) => {
          setQuery(event.target.value);
          runSearch(event.target.value);
        },
        onCompositionStart: () => {
          composing.current = true;
          clearTimeout(timer.current);
          sequence.current += 1;
          setSearching(false);
          setHits([]);
          setHasMore(false);
          setActiveIndex(-1);
          setNote(null);
        },
        onCompositionEnd: (event) => {
          composing.current = false;
          const value = event.target?.value ?? query;
          setQuery(value);
          runSearch(value);
        },
        onKeyDown: (event) => {
          if (event.key === 'ArrowDown' && available.length > 0) {
            event.preventDefault();
            setActiveIndex((current) => (current + 1) % available.length);
          } else if (event.key === 'ArrowUp' && available.length > 0) {
            event.preventDefault();
            setActiveIndex((current) => (current - 1 + available.length) % available.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (event.nativeEvent?.isComposing || event.isComposing) return;
            if (available.length > 0) void choose(available[Math.max(0, activeIndex)]);
            else if (query.trim()) runSearch(query, true);
          } else if (event.key === 'Escape') {
            clearTimeout(timer.current);
            sequence.current += 1;
            setSearching(false);
            setHits([]);
            setHasMore(false);
            setActiveIndex(-1);
          }
        },
      })),
    !canSearch ? h('p', { className: 'ecpan-policy__hint' }, t('searchUnavailable')) : null,
    available.length > 0
      ? h('ul', {
        className: 'ecpan-policy__results', id: listId, role: 'listbox', 'aria-label': searchLabel,
      }, available.map((hit, index) => h('li', { key: hit.id },
        h('button', {
          id: `${listId}-${hit.id}`,
          type: 'button',
          role: 'option',
          className: 'ecpan-policy__hit',
          'aria-selected': index === activeIndex,
          'data-active': index === activeIndex ? 'true' : 'false',
          'data-testid': `${testPrefix}-hit-${hit.id}`,
          onClick: () => void choose(hit),
          onMouseEnter: () => setActiveIndex(index),
        },
        h('span', { className: 'ecpan-policy__hit-name' },
          readableLabel(t, kind, hit.id, names[nameKey(scopeKey, kind, hit.id)] ?? hit.label)),
        hit.deptName || hit.memberCount !== null && hit.memberCount !== undefined
          ? h('span', { className: 'ecpan-policy__hit-detail' },
            hit.deptName ?? t('groupMemberCount', { count: hit.memberCount }))
          : null))))
      : null,
    hits.length > 0 && available.length === 0
      ? h('p', { className: 'ecpan-policy__note', role: 'status' },
        t(kind === 'group' ? 'searchAllKnownGroup' : 'searchAllKnownPerson'))
      : null,
    hasMore ? h('p', { className: 'ecpan-policy__note', role: 'note' }, t('searchMore')) : null,
    note ? h('p', {
      className: 'ecpan-policy__note', role: note.tone === 'error' ? 'alert' : 'status', 'data-tone': note.tone,
    }, note.text) : null);
}

export function EcpanPolicyPanel({ t: suppliedT, locale, remote, mounted: remoteMounted = true }) {
  const fallbackT = useMemo(() => translator(locale), [locale]);
  const t = typeof suppliedT === 'function' ? suppliedT : fallbackT;
  // Cordis 的 Service 属性访问可返回新代理；仅持有已授权的嵌套命名空间。
  const policy = useMemo(() => remoteMounted ? remote?.ecpanPolicy : undefined, [remote, remoteMounted]);
  const [state, setState] = useState({
    phase: policy ? 'loading' : 'unavailable', records: [], status: null, bots: [],
  });
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const [names, setNames] = useState({});
  const [selectedSatori, setSelectedSatori] = useState('');
  const [activeGroup, setActiveGroup] = useState('');
  const [revision, setRevision] = useState(0);
  const mounted = useRef(true);

  useEffect(() => () => { mounted.current = false; }, []);

  const reload = useCallback(async () => {
    if (!policy) return;
    try {
      const [records, status, bots] = await Promise.all([
        unwrapRemote(policy.list()),
        unwrapRemote(policy.status()),
        unwrapRemote(policy.directoryBots()),
      ]);
      if (!mounted.current) return;
      setState({
        phase: 'ready',
        records: Array.isArray(records) ? records : [],
        status: status ?? null,
        bots: Array.isArray(bots) ? bots : [],
      });
      setRevision((current) => current + 1);
    } catch (error) {
      if (!mounted.current) return;
      setState((previous) => ({ ...previous, phase: 'failed' }));
      setFailure(error);
    }
  }, [policy]);

  useEffect(() => {
    if (!policy) {
      setState({ phase: 'unavailable', records: [], status: null, bots: [] });
      return;
    }
    void reload();
  }, [reload, policy]);

  const run = async (key, task, noticeKey) => {
    if (busy) return false;
    setBusy(key);
    setFailure(null);
    setNotice(null);
    try {
      await task();
      await reload();
      if (mounted.current) setNotice(t(noticeKey));
      return true;
    } catch (error) {
      if (mounted.current) setFailure(error);
      return false;
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const rememberContacts = useCallback((botKey, contacts) => {
    if (!botKey || !Array.isArray(contacts) || contacts.length === 0) return;
    setNames((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const contact of contacts) {
        if (!contact?.id || !contact?.kind) continue;
        const key = nameKey(botKey, contact.kind, contact.id);
        if (next[key] === contact.label) continue;
        next[key] = contact.label;
        changed = true;
      }
      return changed ? next : previous;
    });
  }, []);

  const bot = state.bots.find((entry) => entry.satoriId === selectedSatori) ?? state.bots[0] ?? null;
  useEffect(() => {
    if (bot && bot.satoriId !== selectedSatori) setSelectedSatori(bot.satoriId);
    if (!bot && selectedSatori) setSelectedSatori('');
  }, [bot?.satoriId, selectedSatori]);

  const searchDirectory = useCallback(async (keyword, kind) => {
    if (mounted.current) {
      setNotice(null);
      setFailure(null);
    }
    const result = await unwrapRemote(policy.searchDirectory(bot.botId, keyword, kind));
    rememberContacts(bot.satoriId, result?.contacts);
    return result;
  }, [policy, bot?.botId, bot?.satoriId, rememberContacts]);

  const resolveDirectory = useCallback(async (ids, kind) => {
    if (!bot?.botId || !bot?.ready) return [];
    const contacts = await unwrapRemote(policy.resolveDirectory(bot.botId, kind, ids));
    rememberContacts(bot.satoriId, contacts);
    return contacts;
  }, [policy, bot?.botId, bot?.ready, bot?.satoriId, rememberContacts]);

  const views = bot ? state.records.map((record) => viewOf(record, bot.satoriId)) : [];
  // 私聊记录可能由旧面板写入多个 users[]。逐条展开，绝不能只显示 chatKey
  // 对应的那个人，否则移除该人会连带删掉其他仍被隐藏的用户。
  const directPeople = views.filter((view) => view.kind === 'user').flatMap((view) => {
    const stored = view.record.users.map((user) => ({
      id: user.id, canExecuteCommands: user.canExecuteCommands === true,
    }));
    // 空的旧记录仍保留一个可见对象，删除它时不会带走任何隐藏用户。
    const entries = stored.length > 0 ? stored : [{ id: view.id, canExecuteCommands: false }];
    return entries.map((entry) => ({
      ...entry,
      record: view.record,
      chatKey: view.record.chatKey,
      ownerId: view.id,
    }));
  });
  const directCounts = new Map();
  for (const entry of directPeople) directCounts.set(entry.id, (directCounts.get(entry.id) ?? 0) + 1);
  const people = directPeople.map((entry) => {
    const repeated = directCounts.get(entry.id) > 1;
    const key = repeated ? `${entry.chatKey}=>${entry.id}` : entry.id;
    return {
      ...entry,
      key,
      testKey: key,
      showScope: repeated || entry.id !== entry.ownerId,
    };
  });
  const groups = views.filter((view) => view.kind === 'group');
  const unknown = views.filter((view) => view.kind === 'unknown' && view.record.chatKey.startsWith(`${bot?.satoriId ?? ''}|`));
  const active = groups.find((view) => view.record.chatKey === activeGroup) ?? groups[0] ?? null;
  const activeGroupKey = active?.record.chatKey ?? '';
  const groupKeys = groups.map((view) => view.record.chatKey).join('\u0000');
  useEffect(() => {
    if (activeGroupKey !== activeGroup) setActiveGroup(activeGroupKey);
  }, [activeGroupKey, activeGroup, groupKeys]);

  const findRecord = (chatKey) => state.records.find((record) => record.chatKey === chatKey);
  const searchAvailable = Boolean(bot?.botId && bot?.ready);
  const disabled = busy !== null;

  const addDirectPerson = (hit) => {
    const users = upsertUser(findRecord(hit.chatKey)?.users ?? [], hit.id, false);
    return run(`add-person:${hit.chatKey}`, () => unwrapRemote(
      policy.set(hit.chatKey, { users }),
    ), 'personAddedNotice');
  };
  const changePerson = (chatKey, id, enabled) => {
    const users = upsertUser(findRecord(chatKey)?.users ?? [], id, enabled);
    return run(`permission:${chatKey}:${id}`, () => unwrapRemote(
      policy.set(chatKey, { users }),
    ), 'permissionNotice');
  };
  const removePersonFromRecord = (chatKey, id) => {
    const users = (findRecord(chatKey)?.users ?? []).filter((user) => user.id !== id);
    return run(`remove-person:${chatKey}:${id}`, () => unwrapRemote(
      policy.set(chatKey, { users }),
    ), 'personRemovedNotice');
  };
  const removeRecord = (chatKey, noticeKey) => run(`remove:${chatKey}`, () => unwrapRemote(
    policy.removeChat(chatKey),
  ), noticeKey);
  const addGroup = async (hit) => {
    const saved = await run(`add-group:${hit.chatKey}`, () => unwrapRemote(
      policy.set(hit.chatKey, { ...EMPTY_GROUP, users: [] }),
    ), 'groupAddedNotice');
    if (saved && mounted.current) setActiveGroup(hit.chatKey);
    return saved;
  };
  const updateGroup = (chatKey, patch) => run(`group:${chatKey}`, () => unwrapRemote(
    policy.set(chatKey, patch),
  ), 'savedNotice');

  const backend = state.status?.backend === 'storage' ? 'storage' : 'memory';
  const activeName = active
    ? readableLabel(t, 'group', active.id, names[nameKey(bot.satoriId, 'group', active.id)])
    : '';

  return h('section', { className: 'ecpan-policy', 'aria-busy': disabled },
    h('style', null, styles),
    h('div', { className: 'ecpan-policy__intro' },
      h('h4', { className: 'ecpan-policy__title' }, t('title')),
      h('p', { className: 'ecpan-policy__copy' }, t('description'))),
    state.phase === 'unavailable'
      ? h('div', { className: 'ecpan-policy__message ecpan-policy__message--error', role: 'alert', 'data-testid': 'remote-missing' },
        h('span', { className: 'ecpan-policy__message-title' }, t('remoteMissingTitle')),
        t('remoteMissingBody'))
      : h('div', { className: 'ecpan-policy__status' },
        h('span', { className: 'ecpan-policy__status-copy', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'ecpan-policy__status-label' }, t('storageLabel')),
          t(backend === 'storage' ? 'storageStorage' : 'storageMemory'),
          state.status ? ` ${t('statusLine', { chats: state.status.chats ?? state.records.length })}` : ''),
        h('button', {
          type: 'button', className: 'ecpan-policy__button', disabled,
          'data-testid': 'refresh-policy', onClick: () => { void reload(); },
        }, t('refresh'))),
    state.phase !== 'unavailable' && state.status?.damaged?.length
      ? h('p', { className: 'ecpan-policy__message ecpan-policy__message--error' },
        t('damagedLine', { count: state.status.damaged.length }))
      : null,
    failure
      ? h('div', { className: 'ecpan-policy__message ecpan-policy__message--error', role: 'alert', 'data-testid': 'policy-failure' },
        h('span', { className: 'ecpan-policy__message-title' }, t('failedTitle')),
        t(failureKey(failure)))
      : null,
    notice
      ? h('p', { className: 'ecpan-policy__message ecpan-policy__message--success', role: 'status', 'data-testid': 'policy-notice' }, notice)
      : null,
    state.phase === 'loading' ? h('p', { className: 'ecpan-policy__hint', role: 'status' }, t('loading')) : null,
    state.phase !== 'ready' && state.phase !== 'failed' ? null : !bot
      ? h('div', { className: 'ecpan-policy__card', 'data-testid': 'bots-empty' },
        h('h5', { className: 'ecpan-policy__heading' }, t('noBotsTitle')),
        h('p', { className: 'ecpan-policy__hint' }, t('noBotsBody')))
      : h(React.Fragment, null,
        h('div', { className: 'ecpan-policy__field' },
          h('label', { className: 'ecpan-policy__label', htmlFor: 'ecpan-policy-bot' }, t('botLabel')),
          h('select', {
            id: 'ecpan-policy-bot', className: 'ecpan-policy__select', value: bot.satoriId, disabled,
            'data-testid': 'policy-bot',
            onChange: (event) => { setSelectedSatori(event.target.value); setActiveGroup(''); setNotice(null); setFailure(null); },
          }, state.bots.map((entry) => h('option', { key: entry.satoriId, value: entry.satoriId }, entry.label))),
          h('p', { className: 'ecpan-policy__hint' },
            t(bot.ready ? 'botReady' : bot.connected ? 'botNotReady' : 'botOffline'))),
        h('section', { className: 'ecpan-policy__card', 'data-testid': 'people-section' },
          h('h5', { className: 'ecpan-policy__heading' }, t('peopleTitle')),
          h('p', { className: 'ecpan-policy__hint' }, t('peopleHint')),
          h(DirectoryPicker, {
            key: `direct:${bot.satoriId}`, t, kind: 'user', scopeKey: bot.satoriId, testPrefix: 'direct-person',
            selected: people,
            matchChatKey: true,
            extraIds: people.filter((entry) => entry.showScope).map((entry) => entry.ownerId),
            names, disabled, searchAvailable, revision, search: searchDirectory, resolve: resolveDirectory,
            onAdd: addDirectPerson,
            onRemove: (entry) => {
              const record = findRecord(entry.chatKey);
              if (!record) return;
              if (record.users.length > 1) void removePersonFromRecord(entry.chatKey, entry.id);
              else void removeRecord(entry.chatKey, 'personRemovedNotice');
            },
            onToggleCommand: (entry, enabled) => {
              void changePerson(entry.chatKey, entry.id, enabled);
            },
          })),
        h('section', { className: 'ecpan-policy__card', 'data-testid': 'groups-section' },
          h('h5', { className: 'ecpan-policy__heading' }, t('groupsTitle')),
          h('p', { className: 'ecpan-policy__hint' }, t('groupsHint')),
          h(DirectoryPicker, {
            key: `groups:${bot.satoriId}`, t, kind: 'group', scopeKey: bot.satoriId, testPrefix: 'group',
            selected: groups.map((entry) => ({ id: entry.id })), names, disabled, searchAvailable, revision,
            search: searchDirectory, resolve: resolveDirectory, onAdd: addGroup,
            activeId: active?.id,
            onSelect: (id) => {
              const record = groups.find((entry) => entry.id === id)?.record;
              if (record) setActiveGroup(record.chatKey);
            },
            onRemove: (entry) => {
              const record = groups.find((candidate) => candidate.id === entry.id)?.record;
              if (record) void removeRecord(entry.chatKey ?? record.chatKey, 'groupRemovedNotice');
            },
          })),
        active ? h('section', {
          className: 'ecpan-policy__card ecpan-policy__card--current', 'data-testid': 'current-group',
        },
        h('h5', { className: 'ecpan-policy__heading' }, t('groupSettings', { name: activeName })),
        h('p', { className: 'ecpan-policy__hint' }, t('groupScope')),
        h('div', { className: 'ecpan-policy__field' },
          h('label', { className: 'ecpan-policy__label', htmlFor: 'ecpan-policy-mode' }, t('mode')),
          h('select', {
            id: 'ecpan-policy-mode', className: 'ecpan-policy__select', value: active.record.mode, disabled,
            'data-testid': 'group-mode',
            onChange: (event) => { void updateGroup(active.record.chatKey, { mode: event.target.value }); },
          },
          h('option', { value: 'allowlist' }, t('modeAllowlist')),
          h('option', { value: 'open' }, t('modeOpen')))),
        h('div', { className: 'ecpan-policy__field' },
          h('h6', { className: 'ecpan-policy__heading' }, t('groupMembers')),
          h('p', { className: 'ecpan-policy__hint' }, t('groupMembersHint')),
          h(DirectoryPicker, {
            key: `members:${active.record.chatKey}`, t, kind: 'user', scopeKey: bot.satoriId, testPrefix: 'group-member',
            selected: active.record.users.map((user) => ({ id: user.id, canExecuteCommands: user.canExecuteCommands })),
            names, disabled, searchAvailable, revision, search: searchDirectory, resolve: resolveDirectory,
            emptyText: t('groupMembersEmpty'),
            onAdd: (hit) => {
              const users = upsertUser(findRecord(active.record.chatKey)?.users ?? [], hit.id, false);
              return run(`add-group-person:${active.record.chatKey}:${hit.id}`, () => unwrapRemote(
                policy.set(active.record.chatKey, { users }),
              ), 'personAddedNotice');
            },
            onRemove: (entry) => { void removePersonFromRecord(active.record.chatKey, entry.id); },
            onToggleCommand: (entry, enabled) => { void changePerson(active.record.chatKey, entry.id, enabled); },
          })),
        h(PolicySwitch, {
          t, label: 'freeResponse', hint: 'freeResponseHint', checked: active.record.freeResponse, disabled,
          testId: 'free-response', onChange: (value) => { void updateGroup(active.record.chatKey, { freeResponse: value }); },
        }),
        h(PolicySwitch, {
          t, label: 'steerRequiresCommand', hint: 'steerRequiresCommandHint', checked: active.record.steerRequiresCommand, disabled,
          testId: 'steer', onChange: (value) => { void updateGroup(active.record.chatKey, { steerRequiresCommand: value }); },
        }),
        h(PolicySwitch, {
          t, label: 'privateOnlyCommands', hint: 'privateOnlyCommandsHint', checked: active.record.privateOnlyCommands, disabled,
          testId: 'private-only', onChange: (value) => { void updateGroup(active.record.chatKey, { privateOnlyCommands: value }); },
        })) : null,
        unknown.length > 0 ? h('section', { className: 'ecpan-policy__card', 'data-testid': 'legacy-records' },
          h('p', { className: 'ecpan-policy__hint' }, t('unknownRecords', { count: unknown.length })),
          unknown.map((view, index) => h('div', { className: 'ecpan-policy__legacy-row', key: view.record.chatKey },
            h('span', null, t('unknownRecord', { index: index + 1 })),
            h('button', {
              type: 'button', className: 'ecpan-policy__button ecpan-policy__button--danger', disabled,
              'data-testid': `remove-legacy-${index}`,
              onClick: () => { void removeRecord(view.record.chatKey, 'removedNotice'); },
            }, t('remove'))))) : null),
  );
}
