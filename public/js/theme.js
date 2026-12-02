// Theme: 'auto' follows the OS (prefers-color-scheme); 'light'/'dark' force it via a
// data-theme attribute on <html>. A tiny inline script in index.html sets the initial
// attribute before this module loads, so there is no flash of the wrong palette.
const KEY = 'cm_theme';

export function getTheme() {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'auto') return v;
  } catch {}
  return 'auto';
}

export function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === 'light' || mode === 'dark') root.dataset.theme = mode;
  else delete root.dataset.theme;
  // Match the iOS status-bar / PWA chrome colour to the active background.
  try {
    const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && bg) meta.setAttribute('content', bg);
  } catch {}
}

export function setTheme(mode) {
  if (mode !== 'auto' && mode !== 'light' && mode !== 'dark') return;
  try { localStorage.setItem(KEY, mode); } catch {}
  applyTheme(mode);
}
