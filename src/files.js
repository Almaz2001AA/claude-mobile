const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { UserError } = require('./errors');

// Folders that are never what the user wants to download and can be huge to walk.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', '.next', 'dist', 'build']);

// Resolves `rel` (relative to the session folder, or an absolute path such as a tool card's
// file_path) to a real path that stays inside it. Symlinks are followed first, so a link
// pointing outside the folder is refused too.
async function resolveInside(root, rel = '') {
  let realRoot;
  try {
    realRoot = await fsp.realpath(root);
  } catch {
    throw new UserError('Папка сессии не найдена', 404);
  }
  const target = path.isAbsolute(String(rel)) ? String(rel) : path.resolve(realRoot, String(rel));
  let real;
  try {
    real = await fsp.realpath(target);
  } catch {
    throw new UserError('Файл не найден', 404);
  }
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new UserError('Нет доступа', 403);
  return { real, realRoot, rel: path.relative(realRoot, real) };
}

async function listDir(root, rel = '') {
  const { real, rel: cleanRel } = await resolveInside(root, rel);
  const stat = await fsp.stat(real);
  if (!stat.isDirectory()) throw new UserError('Это не папка');
  const dirents = await fsp.readdir(real, { withFileTypes: true });
  const entries = [];
  for (const d of dirents) {
    let st;
    try {
      st = await fsp.stat(path.join(real, d.name));
    } catch {
      continue; // broken symlink and the like
    }
    if (!st.isFile() && !st.isDirectory()) continue;
    entries.push({ name: d.name, dir: st.isDirectory(), size: st.isFile() ? st.size : null, mtime: st.mtimeMs });
  }
  entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  return { path: cleanRel, entries };
}

// Files changed most recently anywhere in the session folder (what Claude just made or edited).
async function recentFiles(root, { limit = 30, maxFiles = 20000 } = {}) {
  const { realRoot } = await resolveInside(root, '');
  const found = [];
  let seen = 0;
  const stack = [realRoot];
  while (stack.length && seen < maxFiles) {
    const dir = stack.pop();
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) stack.push(full);
      } else if (d.isFile()) {
        seen += 1;
        try {
          const st = await fsp.stat(full);
          found.push({ path: path.relative(realRoot, full), size: st.size, mtime: st.mtimeMs });
        } catch {}
      }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, limit);
}

// RFC 6266/5987 so Cyrillic names survive; the ASCII fallback is for old clients.
function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function sendDownload(res, root, rel) {
  const { real } = await resolveInside(root, rel);
  const stat = await fsp.stat(real);
  if (!stat.isFile()) throw new UserError('Это не файл');
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': stat.size,
    'content-disposition': contentDisposition(path.basename(real)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  fs.createReadStream(real).on('error', () => res.destroy()).pipe(res);
}

module.exports = { resolveInside, listDir, recentFiles, sendDownload, contentDisposition };
