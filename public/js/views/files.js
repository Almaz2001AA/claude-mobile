import { h, toast, formatAgo, sessionHeader } from '../ui.js';
import { api } from '../api.js';
import { changedFiles } from '../codex-model.js';
import { t } from '../i18n.js';

export function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return '';
  if (bytes < 1024) return t('{b} Б', { b: bytes });
  if (bytes < 1024 * 1024) return t('{kb} КБ', { kb: (bytes / 1024).toFixed(1) });
  return t('{mb} МБ', { mb: (bytes / 1024 / 1024).toFixed(1) });
}

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml',
  pdf: 'application/pdf', zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv', html: 'text/html', json: 'application/json',
};
const TEXT_EXT = /^(txt|md|markdown|log|csv|tsv|json|jsonl|ya?ml|toml|ini|env|conf|cfg|xml|html?|css|s?js|mjs|cjs|tsx?|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|vue|svelte|gitignore|dockerfile)$/;
const ext = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : name.toLowerCase());

// The file opens inside the app, never by navigating to it: in a home-screen PWA a navigation
// to a file replaces the whole app with no way back. The viewer has a Back button and a
// Save/Share button (the iOS share sheet: "Save to Files", Telegram, …).
async function openViewer(href, path) {
  const name = path.split('/').pop();
  let objectUrl = null;
  let file = null;
  const body = h('div', { class: 'viewer-body' }, h('p', { class: 'empty' }, t('Загрузка…')));
  const shareBtn = h('button', { class: 'primary', disabled: true, onclick: share }, t('Сохранить / Поделиться'));
  const close = () => {
    overlay.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    window.removeEventListener('hashchange', close);
  };
  const overlay = h('div', { class: 'viewer' },
    h('header', { class: 'bar' },
      h('button', { class: 'back-btn', onclick: close }, t('‹ Назад')),
      h('h1', {}, name)),
    body,
    h('div', { class: 'viewer-actions' }, shareBtn));
  document.body.append(overlay);
  window.addEventListener('hashchange', close);

  async function share() {
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
      } catch (err) {
        if (err.name !== 'AbortError') toast(err.message);
      }
      return;
    }
    // No Web Share with files (desktop browsers): an ordinary download of the in-memory copy.
    const a = h('a', { href: objectUrl, download: name });
    document.body.append(a);
    a.click();
    a.remove();
  }

  try {
    const res = await fetch(href, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Ошибка ${res.status}`);
    const blob = await res.blob();
    if (!overlay.isConnected) return;
    const type = TYPES[ext(name)] || (TEXT_EXT.test(ext(name)) ? 'text/plain' : 'application/octet-stream');
    file = new File([blob], name, { type });
    objectUrl = URL.createObjectURL(file);
    const info = h('p', { class: 'file-meta viewer-info' }, `${path} · ${formatSize(blob.size)}`);
    let preview;
    if (type.startsWith('image/')) preview = h('img', { src: objectUrl, alt: name });
    else if (type.startsWith('video/')) preview = h('video', { src: objectUrl, controls: true, playsinline: true });
    else if (type === 'application/pdf') preview = h('iframe', { src: objectUrl, title: name });
    else if ((type.startsWith('text/') || type === 'application/json') && blob.size <= 2 * 1024 * 1024) preview = h('pre', {}, await blob.text());
    else preview = h('p', { class: 'empty' }, t('Предпросмотр недоступен — нажмите «Сохранить / Поделиться».'));
    body.replaceChildren(info, preview);
    shareBtn.disabled = false;
  } catch (err) {
    body.replaceChildren(h('p', { class: 'empty' }, t(err.message || 'Не удалось загрузить файл')));
  }
}

// `path` may be relative to the session folder or absolute (the server refuses anything
// outside the folder). `apiBase` is the session's or Codex thread's API prefix
// (/api/sessions/<name>, /api/codex/threads/<id>).
export function downloadLink(apiBase, path, children, cls = 'file-row') {
  const href = `${apiBase}/download?path=${encodeURIComponent(path)}`;
  return h('a', { class: cls, href, onclick: (e) => { e.preventDefault(); openViewer(href, path); } }, children);
}

// The header's Chat/Files tabs for a Codex thread (Claude sessions use sessionHeader).
export function codexHeader(id, active, title = 'Codex') {
  return h('header', { class: 'bar' },
    h('a', { href: '#/', class: 'icon-btn', 'aria-label': t('Назад') }, '‹'),
    title instanceof Node ? title : h('h1', {}, title),
    h('nav', { class: 'tabs' },
      h('a', { href: `#/codex/${id}`, class: active === 'chat' ? 'active' : '' }, t('Чат')),
      h('a', { href: `#/codex/${id}/files`, class: active === 'files' ? 'active' : '' }, t('Файлы'))));
}

export function renderFiles(root, { name, codexId }) {
  const base = codexId ? `/api/codex/threads/${encodeURIComponent(codexId)}` : `/api/sessions/${encodeURIComponent(name)}`;
  let mode = 'recent';
  let dir = '';
  let stopped = false;
  let loadId = 0;

  const list = h('div', { class: 'file-list' });
  const crumbs = h('div', { class: 'file-crumbs' });
  const recentBtn = h('button', { onclick: () => { mode = 'recent'; load(); } }, t('Последние'));
  const browseBtn = h('button', { onclick: () => { mode = 'browse'; load(); } }, t('Все папки'));
  const changedBtn = codexId ? h('button', { onclick: () => { mode = 'changed'; load(); } }, t('В разговоре')) : null;

  root.append(h('div', { class: 'screen' },
    codexId ? codexHeader(codexId, 'files') : sessionHeader(name, 'files'),
    h('div', { class: 'file-modes' }, recentBtn, changedBtn, browseBtn),
    crumbs,
    list));

  function fileRow(path, size, mtime) {
    const parts = path.split('/');
    const file = parts.pop();
    return downloadLink(base, path, [
      h('span', { class: 'file-name' }, '📄 ', file),
      h('span', { class: 'file-meta' }, [parts.join('/'), formatSize(size), formatAgo(mtime)].filter(Boolean).join(' · ')),
    ]);
  }

  function renderCrumbs() {
    crumbs.hidden = mode !== 'browse';
    if (mode !== 'browse') return;
    const parts = dir ? dir.split('/') : [];
    const items = [h('button', { onclick: () => go('') }, '🏠')];
    parts.forEach((part, i) => items.push(' / ', h('button', { onclick: () => go(parts.slice(0, i + 1).join('/')) }, part)));
    crumbs.replaceChildren(...items);
  }

  function go(next) {
    dir = next;
    load();
  }

  async function load() {
    const requestId = ++loadId;
    recentBtn.className = mode === 'recent' ? 'active' : '';
    browseBtn.className = mode === 'browse' ? 'active' : '';
    if (changedBtn) changedBtn.className = mode === 'changed' ? 'active' : '';
    renderCrumbs();
    list.replaceChildren(h('p', { class: 'empty' }, t('Загрузка…')));
    try {
      if (mode === 'changed') {
        const snapshot = await api('GET', base);
        if (stopped || requestId !== loadId) return;
        const files = changedFiles(snapshot.items);
        list.replaceChildren(...(files.length ? files.map(file => file.deleted
          ? h('div', { class: 'file-row deleted-file' }, h('span', { class: 'file-name' }, file.path), h('span', { class: 'file-meta' }, t('Удалён в этом разговоре')))
          : downloadLink(base, file.path, h('span', { class: 'file-name' }, '📄 ', file.path)))
          : [h('p', { class: 'empty' }, t('В этом разговоре ещё нет изменений файлов'))]));
      } else if (mode === 'recent') {
        const files = await api('GET', `${base}/files/recent`);
        if (stopped || requestId !== loadId) return;
        list.replaceChildren(...(files.length
          ? files.map((f) => fileRow(f.path, f.size, f.mtime))
          : [h('p', { class: 'empty' }, t('Файлов нет'))]));
      } else {
        const { path, entries } = await api('GET', `${base}/files?path=${encodeURIComponent(dir)}`);
        if (stopped || requestId !== loadId) return;
        dir = path;
        renderCrumbs();
        list.replaceChildren(...(entries.length
          ? entries.map((e) => {
            const full = dir ? `${dir}/${e.name}` : e.name;
            if (e.dir) {
              return h('button', { class: 'file-row', onclick: () => go(full) },
                h('span', { class: 'file-name' }, '📁 ', e.name));
            }
            return fileRow(full, e.size, e.mtime);
          })
          : [h('p', { class: 'empty' }, t('Папка пуста'))]));
      }
    } catch (err) {
      if (stopped || requestId !== loadId) return;
      list.replaceChildren(h('p', { class: 'empty' }, t(err.message || 'Не удалось загрузить')));
      toast(err.message || 'Ошибка');
    }
  }

  load();
  return () => { stopped = true; loadId++; };
}
