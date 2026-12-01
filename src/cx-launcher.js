const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { CodexAdapter } = require('./codex');

const HELP = `cx — Codex в терминале и на телефоне\n\n  cx                 продолжить разговор текущей папки\n  cx <путь|избранное> открыть разговор указанной папки\n  cx -n [папка]      начать новый разговор\n  cx ls              список разговоров\n\nПодключается к общему Codex daemon; автоматически его не запускает.\n`;

function readConfig(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

function settings(env) {
  const home = env.CLAUDE_MOBILE_HOME || path.join(env.HOME || os.homedir(), '.config', 'claude-mobile');
  const config = {};
  for (const line of readConfig(path.join(home, 'env')).split('\n')) {
    const match = line.match(/^\s*(CLAUDE_MOBILE_CODEX_SOCKET|CODEX_HOME)=(.*?)\s*$/);
    if (match) config[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  const codexHome = env.CODEX_HOME || config.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
  const socketPath = env.CLAUDE_MOBILE_CODEX_SOCKET || config.CLAUDE_MOBILE_CODEX_SOCKET || path.join(codexHome, 'app-server-control', 'app-server-control.sock');
  if (!path.isAbsolute(socketPath)) throw new Error('Сокет Codex должен быть абсолютным путём');
  return { home, socketPath, codexHome };
}

function realFolder(folder) {
  const real = fs.realpathSync(folder);
  if (!fs.statSync(real).isDirectory()) throw new Error(`Это не папка: ${folder}`);
  return real;
}

function resolveFolder(argument, cwd, home) {
  if (!argument) return realFolder(cwd);
  const raw = readConfig(path.join(home, 'favorites.json'));
  const favorites = raw ? JSON.parse(raw) : [];
  const favorite = Array.isArray(favorites) && favorites.find(f => f?.name === argument && typeof f.cwd === 'string');
  try { return realFolder(favorite ? favorite.cwd : path.resolve(cwd, argument)); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error(`Не найдено: ${argument}. Укажите папку или имя из избранного.`); throw error; }
}

async function allThreads(adapter) {
  const threads = new Map(), cursors = new Set(); let cursor;
  do {
    const page = await adapter.list({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const thread of page.data || []) {
      if (!thread.parentThreadId && !(typeof thread.source === 'object' && thread.source?.subAgent)) threads.set(thread.id, thread);
    }
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('Codex вернул повторяющийся курсор истории');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return [...threads.values()];
}

async function prepareLaunch(argv, { cwd = process.cwd(), env = process.env, adapter } = {}) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) return { help: HELP };
  const list = argv.length === 1 && argv[0] === 'ls';
  const fresh = argv.includes('-n');
  const folders = argv.filter(arg => arg !== '-n');
  const unknown = folders.find(arg => arg.startsWith('-'));
  if (unknown) throw new Error(`Неизвестный параметр: ${unknown}. Используйте cx --help.`);
  if (!list && folders.length > 1) throw new Error('Укажите только одну папку');
  const { home, socketPath, codexHome } = settings(env);
  const folder = list ? null : resolveFolder(folders[0], cwd, home);
  const connection = adapter || new CodexAdapter({ socketPath });
  try {
    await connection.connect?.();
    const threads = fresh ? [] : await allThreads(connection);
    if (list) return { threads };
    const candidates = threads.filter(thread => {
      if (!thread.cwd || thread.canAcceptDirectInput === false) return false;
      try { return realFolder(thread.cwd) === folder; } catch { return false; }
    }).sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0) || Number(!!b.loaded) - Number(!!a.loaded));
    const selected = candidates[0];
    if (selected?.status?.type === 'active' && !selected.loaded) throw new Error('Разговор занят другим процессом Codex. Подключитесь к нему через общий daemon или используйте cx -n.');
    return { cwd: folder, codexHome, args: ['--remote', `unix://${socketPath}`, '-C', folder, ...(selected ? ['resume', selected.id] : [])] };
  } finally { connection.close(); }
}

async function run(argv, options = {}) {
  const result = await prepareLaunch(argv, options);
  const stdout = options.stdout || process.stdout;
  if (result.help) { stdout.write(result.help); return 0; }
  if (result.threads) {
    stdout.write(result.threads.length ? result.threads.map(t => `${t.id}\t${t.loaded ? 'loaded' : 'saved'} / ${t.status?.type || 'idle'}\t${t.cwd || ''}\t${(t.name || t.preview || '').replace(/[\r\n\t]/g, ' ').slice(0, 80)}\n`).join('') : 'Нет разговоров Codex\n');
    return 0;
  }
  const child = (options.spawn || spawnSync)('codex', result.args, { stdio: 'inherit', cwd: result.cwd, env: { ...(options.env || process.env), CODEX_HOME: result.codexHome } });
  if (child.error) throw new Error(`Не удалось запустить codex: ${child.error.message}`);
  return child.status ?? 1;
}

module.exports = { prepareLaunch, run };
