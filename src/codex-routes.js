const fs = require('node:fs');
const path = require('node:path');
const { UserError } = require('./errors');
const { readJsonBody, sendJson, serveFile } = require('./http');
const { saveUpload } = require('./uploads');
const { listDir, recentFiles, sendDownload } = require('./files');
const { readJson, writeJson } = require('./config');

const ID_PATTERN = '[a-zA-Z0-9_-]{1,128}';
const CODEX_WS_RE = new RegExp(`^/ws/codex/(${ID_PATTERN})$`);
const threadPath = (suffix = '') => new RegExp(`^/api/codex/threads/(?<id>${ID_PATTERN})${suffix}$`);
const viewerName = (id) => `codex:${id}`;

function registerCodexRoutes(on, { codex, uploadsFile }) {
  const storedUploads = uploadsFile ? readJson(uploadsFile, []) : [];
  const uploads = new Map(Array.isArray(storedUploads) ? storedUploads.filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1]?.id === 'string' && typeof entry[1]?.realPath === 'string') : []);
  function adapter() {
    if (!codex) throw new UserError('Codex app-server недоступен', 503);
    return codex;
  }
  on('GET', /^\/api\/codex\/threads$/, async (_req, res, _params, url) => {
    const cursor = url.searchParams.get('cursor');
    if (cursor && cursor.length > 4096) throw new UserError('Некорректная страница разговоров');
    sendJson(res, 200, await adapter().list({ limit: 100, ...(cursor ? { cursor } : {}) }));
  });
  on('POST', /^\/api\/codex\/threads$/, async (req, res) => {
    const { cwd } = await readJsonBody(req);
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new UserError('Укажите абсолютный путь к папке');
    try { if (!fs.statSync(cwd).isDirectory()) throw new Error(); }
    catch { throw new UserError('Папка не найдена'); }
    sendJson(res, 201, await adapter().create(cwd));
  });
  on('GET', threadPath(), async (_req, res, { id }) => sendJson(res, 200, await adapter().read(id)));
  on('POST', threadPath('/open'), async (_req, res, { id }) => sendJson(res, 200, await adapter().open(id)));
  on('POST', threadPath('/input'), async (req, res, { id }) => {
    const { text = '', attachments = [] } = await readJsonBody(req);
    if (typeof text !== 'string' || text.length > 100000 || !Array.isArray(attachments) || attachments.length > 10 || (!text.trim() && !attachments.length)) throw new UserError('Введите сообщение или прикрепите файл');
    for (const file of attachments) {
      const record = uploads.get(file);
      if (typeof file !== 'string' || record?.id !== id) throw new UserError('Прикрепите файл через кнопку загрузки в этом разговоре');
      try { if (fs.realpathSync(file) !== record.realPath || !fs.statSync(file).isFile()) throw new Error(); }
      catch { throw new UserError('Загруженный файл недоступен'); }
    }
    await adapter().send(id, text, attachments);
    sendJson(res, 200, { ok: true });
  });
  on('POST', threadPath('/stop'), async (_req, res, { id }) => {
    await adapter().stop(id);
    sendJson(res, 200, { ok: true });
  });
  on('POST', threadPath('/answer'), async (req, res, { id }) => {
    const { requestId, result } = await readJsonBody(req);
    if (!(typeof requestId === 'string' || Number.isSafeInteger(requestId)) || !result || typeof result !== 'object' || Array.isArray(result)) throw new UserError('Некорректный ответ');
    await adapter().answer(id, requestId, result);
    sendJson(res, 200, { ok: true });
  });
  on('POST', threadPath('/upload'), async (req, res, { id }, url) => {
    const { thread } = await adapter().read(id);
    if (!thread.cwd || !path.isAbsolute(thread.cwd)) throw new UserError('Папка разговора недоступна');
    const file = await saveUpload(req, path.join(thread.cwd, 'uploads'), { filename: url.searchParams.get('filename') || '' });
    // Only explicit uploads for this conversation may be turned into localImage inputs.
    uploads.set(file, { id, realPath: fs.realpathSync(file) });
    if (uploadsFile) writeJson(uploadsFile, [...uploads]);
    sendJson(res, 201, { path: file });
  });
  // Same Files tab as Claude sessions, confined to the conversation's folder (see src/files.js).
  async function threadRoot(id) {
    const { thread } = await adapter().read(id);
    if (!thread.cwd || !path.isAbsolute(thread.cwd)) throw new UserError('Папка разговора недоступна');
    return thread.cwd;
  }
  on('GET', threadPath('/files'), async (_req, res, { id }, url) => sendJson(res, 200, await listDir(await threadRoot(id), url.searchParams.get('path') || '')));
  on('GET', threadPath('/files/recent'), async (_req, res, { id }) => sendJson(res, 200, await recentFiles(await threadRoot(id))));
  on('GET', threadPath('/image'), async (_req, res, { id }, url) => {
    await adapter().read(id);
    const file = adapter().imagePath(id, url.searchParams.get('item') || '');
    if (!file) throw new UserError('Изображение не найдено', 404);
    serveFile(res, file);
  });
  on('GET', threadPath('/download'), async (_req, res, { id }, url) => sendDownload(res, await threadRoot(id), url.searchParams.get('path') || ''));
}

function attachCodexChat(ws, { codex, id, viewers, initial }) {
  let closed = false;
  let timer = null;
  const name = viewerName(id);
  const send = (msg) => { if (!closed && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const update = (changed) => {
    if (changed !== id || timer) return;
    timer = setTimeout(() => {
      timer = null;
      const snapshot = codex.snapshot(id);
      if (snapshot) send({ type: 'snapshot', ...snapshot });
    }, 50);
  };
  const disconnected = () => send({ type: 'offline', error: 'Связь с Codex потеряна. Подключаемся…' });
  codex.on('update', update);
  codex.on('disconnected', disconnected);
  viewers.add(name, ws);
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'visibility') viewers.update(ws, { visible: Boolean(msg.visible), endpoint: typeof msg.endpoint === 'string' ? msg.endpoint : null });
    } catch {}
  });
  ws.on('close', () => {
    closed = true;
    clearTimeout(timer);
    codex.off('update', update);
    codex.off('disconnected', disconnected);
    viewers.remove(ws);
  });
  send({ type: 'snapshot', ...initial });
  update(id); // Include changes received between open() and listener attachment.
}

function wireCodexNotifications({ codex, push, viewers, telegram }) {
  if (!codex) return () => {};
  const reminderKinds = new Map();
  const notify = (kind, id, notice) => {
    notice = { ...notice, url: `/#/codex/${encodeURIComponent(id)}` };
    reminderKinds.set(id, kind);
    const name = viewerName(id);
    push?.notify(kind, { ...notice, url: `/#/codex/${encodeURIComponent(id)}` }, { skip: viewers.watchingEndpoints(name) })
      .catch((err) => console.error('Codex push:', err.message));
    telegram?.onEvent(name, notice);
  };
  const completed = (id) => notify('stop', id, { title: '✅ Codex', body: 'Codex закончил работу' });
  const failed = (id) => notify('stop', id, { title: '❌ Codex', body: 'Работа Codex завершилась ошибкой' });
  const request = (id) => notify('permission', id, { title: '⚠️ Codex', body: 'Codex ждёт вашего ответа' });
  const update = (id) => {
    const snapshot = codex.snapshot(id);
    if (!snapshot) return;
    const kind = reminderKinds.get(id);
    if ((kind === 'permission' && !snapshot.requests?.length) || (kind === 'stop' && snapshot.thread?.status?.type === 'active')) {
      reminderKinds.delete(id);
      telegram?.onEvent(viewerName(id), null);
    }
  };
  codex.on('update', update);
  codex.on('completed', completed);
  codex.on('failed', failed);
  codex.on('request', request);
  return () => { codex.off('update', update); codex.off('completed', completed); codex.off('failed', failed); codex.off('request', request); };
}

module.exports = { registerCodexRoutes, attachCodexChat, wireCodexNotifications, CODEX_WS_RE };
