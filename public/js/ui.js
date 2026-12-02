import { t, localeTag } from './i18n.js';

// Tiny DOM helper. Children are always inserted as text or nodes, never as HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

let toastTimer;
// Messages are translated here, so server error text (always Russian) is shown in the
// current language without touching the server.
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = t(message);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
}

export function formatAgo(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return t('только что');
  if (minutes < 60) return t('{n} мин назад', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('{n} ч назад', { n: hours });
  return new Date(ms).toLocaleDateString(localeTag());
}

export function sessionHeader(name, active) {
  return h('header', { class: 'bar' },
    h('a', { href: '#/', class: 'icon-btn', 'aria-label': t('Назад') }, '‹'),
    h('h1', {}, name),
    h('nav', { class: 'tabs' },
      h('a', { href: `#/s/${name}/chat`, class: active === 'chat' ? 'active' : '' }, t('Чат')),
      h('a', { href: `#/s/${name}/term`, class: active === 'term' ? 'active' : '' }, t('Терминал')),
      h('a', { href: `#/s/${name}/files`, class: active === 'files' ? 'active' : '' }, t('Файлы'))));
}

// A small banner for a view's live socket state: an amber pulsing "Reconnecting…" while the
// socket is down (it retries on its own), and a brief green "Online" when it comes back.
export function connectionBanner() {
  const el = h('div', { class: 'conn-banner', hidden: true });
  let hideTimer;
  function set(state) {
    clearTimeout(hideTimer);
    if (state === 'offline') {
      el.className = 'conn-banner reconnecting';
      el.textContent = t('Переподключаюсь…');
      el.hidden = false;
    } else if (state === 'open' && !el.hidden) {
      el.className = 'conn-banner online';
      el.textContent = t('В сети');
      hideTimer = setTimeout(() => { el.hidden = true; }, 1800);
    } else {
      el.hidden = true;
    }
  }
  return { el, set };
}
