import { h, toast, formatAgo } from '../ui.js';
import { api } from '../api.js';
import { statusText, filterThreads, latestThread } from '../codex-model.js';
import { codexState } from '../codex-state.js';
import { t } from '../i18n.js';

const STATUS = {
  working: { icon: '●', label: t('Работает…'), cls: 'working' },
  waiting_permission: { icon: '◐', label: t('Нужно подтверждение'), cls: 'waiting' },
  idle: { icon: '○', label: t('Свободна'), cls: 'idle' },
};
const SWIPE_WIDTH = 96;

function suggestName(dir) {
  const last = dir.split('/').filter(Boolean).pop() || '';
  return last.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
}

// Swipe left reveals the "Закрыть" button; a tap on an open row closes it instead of navigating.
function enableSwipe(wrap, card) {
  let startX = 0;
  let dx = 0;
  card.addEventListener('touchstart', (e) => {
    startX = e.touches[0].clientX;
    dx = 0;
    card.style.transition = 'none';
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    dx = e.touches[0].clientX - startX;
    const base = wrap.classList.contains('open') ? -SWIPE_WIDTH : 0;
    card.style.transform = `translateX(${Math.min(0, Math.max(-SWIPE_WIDTH, base + dx))}px)`;
  }, { passive: true });
  card.addEventListener('touchend', () => {
    card.style.transition = '';
    card.style.transform = '';
    if (dx < -40) wrap.classList.add('open');
    else if (dx > 40) wrap.classList.remove('open');
  });
  card.addEventListener('click', (e) => {
    if (Math.abs(dx) > 10) {
      e.preventDefault();
    } else if (wrap.classList.contains('open')) {
      e.preventDefault();
      wrap.classList.remove('open');
    }
    dx = 0;
  });
}

export function renderSessions(root) {
  const list = h('div', { class: 'session-list' });
  const codexList = h('div', { class: 'session-list codex-list' });
  const codexError = h('p', { class: 'empty', hidden: true });
  const favoritesSection = h('div', { class: 'favorites-section', hidden: true });
  const favoritesChips = h('div', { class: 'favorites-chips' });
  let stopped = false;
  let openDialog = null;
  let threads = [];
  const preferences = codexState.preferences();
  const search = h('input', { type: 'search', placeholder: t('Поиск разговоров Codex…'), 'aria-label': t('Поиск разговоров Codex'), oninput: renderCodexList });
  search.value = preferences.query;
  const filter = h('select', { 'aria-label': t('Фильтр разговоров Codex'), onchange: renderCodexList },
    h('option', { value: 'all' }, t('Все')), h('option', { value: 'working' }, t('Работает')), h('option', { value: 'waiting' }, t('Ждёт ответа')));
  filter.value = preferences.filter;

  favoritesSection.append(h('h2', {}, t('Избранное')), favoritesChips);

  root.append(h('div', { class: 'screen' },
    h('header', { class: 'bar' },
      h('h1', {}, t('Сессии')),
      h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': t('Настройки') }, '⚙️')),
    h('div', { class: 'scroll' }, favoritesSection, h('h2', {}, 'Claude'), list, h('h2', {}, 'Codex'),
      h('div', { class: 'codex-filters' }, search, filter), codexError, codexList,
      h('button', { class: 'primary wide', onclick: () => openCreate() }, t('+ Новая сессия')))));

  async function openFavoriteCodex(favorite, fresh, button) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      // Refresh before choosing so a recently opened desktop conversation is included.
      const current = fresh ? null : latestThread(await listCodexThreads(), favorite.cwd);
      const id = current?.id || (await api('POST', '/api/codex/threads', { cwd: favorite.cwd })).thread.id;
      if (!stopped) location.hash = `#/codex/${encodeURIComponent(id)}`;
    } catch (err) { if (!stopped) toast(err.message); }
    finally { button.disabled = false; }
  }

  async function listCodexThreads() {
    const found = new Map(), cursors = new Set();
    let cursor;
    do {
      const result = await api('GET', `/api/codex/threads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const thread of result.data || []) found.set(thread.id, thread);
      cursor = result.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error('Не удалось загрузить список разговоров');
      if (cursor) cursors.add(cursor);
    } while (cursor && !stopped);
    return [...found.values()];
  }

  let listSignature = '';
  function renderCodexList() {
    codexState.savePreferences({ query: search.value, filter: filter.value });
    const pins = codexState.pins();
    const visible = filterThreads(threads, { query: search.value, filter: filter.value, pins });
    const ages = visible.map(thread => formatAgo((thread.updatedAt || thread.createdAt || Date.now() / 1000) * 1000));
    const signature = JSON.stringify([visible, pins, ages]);
    if (signature === listSignature) return;
    listSignature = signature;
    codexList.replaceChildren(...(visible.length ? visible.map(codexRow) : [h('p', { class: 'empty' },
      threads.length ? t('По этому запросу разговоров нет') : t('Нет разговоров Codex'))]));
  }

  async function refreshFavorites() {
    try {
      const favorites = await api('GET', '/api/favorites');
      if (stopped) return;
      favoritesSection.hidden = favorites.length === 0;
      favoritesChips.replaceChildren(...favorites.map((fav) => h('div', { class: 'favorite-project' },
        h('div', { class: 'favorite-name' }, fav.name),
        h('div', { class: 'favorite-actions' }, h('button', {
        class: 'chip',
        onclick: async () => {
          try {
            await api('POST', `/api/favorites/${fav.name}/open`);
            location.hash = `#/s/${fav.name}/chat`;
          } catch (err) {
            toast(err.message);
          }
        },
      }, 'Claude'),
        h('button', { class: 'chip', onclick: (event) => openFavoriteCodex(fav, false, event.currentTarget) }, 'Codex'),
        h('button', { class: 'chip', 'aria-label': t('Новый разговор Codex: {name}', { name: fav.name }), onclick: (event) => openFavoriteCodex(fav, true, event.currentTarget) }, '+ Codex')))));
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    }
  }

  let refreshingClaude = false;
  let refreshingCodex = false;
  async function refresh() {
    if (!refreshingClaude) {
      refreshingClaude = true;
      api('GET', '/api/sessions').then((sessions) => {
        if (!stopped) list.replaceChildren(...(sessions.length ? sessions.map(row) : [h('p', { class: 'empty' }, t('Нет запущенных сессий'))]));
      }).catch((err) => { if (!stopped && err.status !== 401) toast(err.message); }).finally(() => { refreshingClaude = false; });
    }
    if (!refreshingCodex) {
      refreshingCodex = true;
      listCodexThreads().then((result) => {
        if (stopped) return;
        threads = result;
        codexError.hidden = true;
        renderCodexList();
      }).catch((err) => {
        if (!stopped) { codexError.hidden = false; codexError.textContent = t(err.message); }
      }).finally(() => { refreshingCodex = false; });
    }
  }

  function codexRow(thread) {
    // Same card as a Claude session's (row below): status dot + name, folder, status · time.
    const [icon, ...label] = statusText(thread).split(' ');
    const cls = icon === '◐' ? 'waiting' : icon === '●' ? 'working' : 'idle';
    const pinned = codexState.pins().includes(thread.id);
    const card = h('a', { class: `session ${cls}`, href: `#/codex/${encodeURIComponent(thread.id)}` },
      h('div', { class: 'session-title' }, h('span', { class: 'dot' }, icon), ' ', thread.name || thread.preview || thread.id.slice(0, 8)),
      h('div', { class: 'session-cwd' }, thread.cwd || ''),
      h('div', { class: 'session-meta' }, `${label.join(' ')} · ${formatAgo((thread.updatedAt || thread.createdAt || Date.now() / 1000) * 1000)}`));
    return h('div', { class: 'codex-session-row' }, card,
      h('button', { class: 'pin-thread', 'aria-label': pinned ? t('Открепить разговор {name}', { name: thread.name || thread.preview || thread.id }) : t('Закрепить разговор {name}', { name: thread.name || thread.preview || thread.id }), 'aria-pressed': String(pinned), onclick: () => {
        codexState.togglePin(thread.id); renderCodexList();
      } }, pinned ? '★' : '☆'));
  }

  function row(s) {
    const st = STATUS[s.status] || STATUS.idle;
    const close = h('button', {
      class: 'danger swipe-action',
      onclick: async () => {
        if (!confirm(t('Закрыть сессию «{name}»? Claude в ней будет остановлен.', { name: s.name }))) return;
        try {
          await api('DELETE', `/api/sessions/${s.name}`);
          refresh();
        } catch (err) {
          toast(err.message);
        }
      },
    }, t('Закрыть'));
    const card = h('a', { class: `session ${st.cls}`, href: `#/s/${s.name}/chat` },
      h('div', { class: 'session-title' }, h('span', { class: 'dot' }, st.icon), ' ', s.name),
      h('div', { class: 'session-cwd' }, s.cwd),
      h('div', { class: 'session-meta' }, `${st.label} · ${formatAgo(s.activity)}`));
    const wrap = h('div', { class: 'swipe' }, close, card);
    enableSwipe(wrap, card);
    return wrap;
  }

  async function addFavorite(name, cwd) {
    try {
      const favorites = await api('GET', '/api/favorites');
      if (favorites.some((f) => f.name === name)) return;
      await api('PUT', '/api/favorites', { items: [...favorites, { name, cwd }] });
      refreshFavorites();
    } catch (err) {
      toast(err.message);
    }
  }

  function openCreate() {
    let creating = false;
    const noAuto = { autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' };
    const provider = h('select', {}, h('option', { value: 'claude' }, 'Claude'), h('option', { value: 'codex' }, 'Codex'));
    const nameInput = h('input', { placeholder: 'my-app', ...noAuto });
    const cwdInput = h('input', { placeholder: '/home/user/projects/…', ...noAuto });
    const chips = h('div', { class: 'chips' });
    const resumeInput = h('input', { type: 'checkbox' });
    const favoriteInput = h('input', { type: 'checkbox' });
    const error = h('p', { class: 'error' });
    const dialog = h('dialog', { class: 'sheet' },
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          if (creating) return;
          creating = true;
          const submit = e.currentTarget.querySelector('[type=submit]');
          submit.disabled = true;
          error.textContent = '';
          const name = nameInput.value.trim();
          const cwd = cwdInput.value.trim();
          try {
            if (provider.value === 'codex') {
              const result = await api('POST', '/api/codex/threads', { cwd });
              if (favoriteInput.checked) await addFavorite(name || suggestName(cwd), cwd);
              dialog.close();
              location.hash = `#/codex/${result.thread.id}`;
              return;
            }
            await api('POST', '/api/sessions', { name, cwd, resume: resumeInput.checked });
          } catch (err) {
            error.textContent = t(err.message);
            creating = false; submit.disabled = false;
            return;
          }
          if (favoriteInput.checked) await addFavorite(name, cwd);
          dialog.close();
          location.hash = `#/s/${name}/chat`;
        },
      },
      h('h2', {}, t('Новая сессия')),
      h('label', {}, t('Агент'), provider),
      h('label', {}, t('Имя (латиница, цифры, дефис)'), nameInput),
      h('label', {}, t('Папка'), cwdInput),
      chips,
      h('label', { class: 'check' }, resumeInput, t('Продолжить последний разговор в этой папке')),
      h('label', { class: 'check' }, favoriteInput, t('Добавить в избранное')),
      error,
      h('div', { class: 'row' },
        h('button', { type: 'button', onclick: () => dialog.close() }, t('Отмена')),
        h('button', { type: 'submit', class: 'primary' }, t('Создать')))));
    function updateCreateFields() {
      const codex = provider.value === 'codex';
      resumeInput.disabled = codex; resumeInput.closest('label').hidden = codex;
      nameInput.disabled = codex && !favoriteInput.checked;
      nameInput.closest('label').hidden = nameInput.disabled;
    }
    provider.addEventListener('change', updateCreateFields);
    favoriteInput.addEventListener('change', updateCreateFields);
    dialog.addEventListener('close', () => {
      if (openDialog === dialog) openDialog = null;
      dialog.remove();
    });
    document.body.append(dialog);
    openDialog = dialog;
    dialog.showModal();
    api('GET', '/api/recent-cwds').then((dirs) => {
      chips.replaceChildren(...dirs.map((dir) => h('button', {
        type: 'button',
        class: 'chip',
        onclick: () => {
          cwdInput.value = dir;
          if (!nameInput.value) nameInput.value = suggestName(dir);
        },
      }, dir)));
    }).catch(() => {});
  }

  const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(refresh, 3000);
  refresh();
  refreshFavorites();

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    // Otherwise a dialog left open while navigating away (e.g. back-swipe, a favorite chip
    // tap) keeps sitting in the DOM on top of whatever view renders next.
    openDialog?.close();
  };
}
