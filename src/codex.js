const { EventEmitter } = require('node:events');
const path = require('node:path');
const WS = require('ws');
const { UserError } = require('./errors');

const DEFAULT_SOCKET = path.join(process.env.CODEX_HOME || path.join(process.env.HOME || '', '.codex'), 'app-server-control', 'app-server-control.sock');
const copy = value => structuredClone(value);
const requestKey = id => `${typeof id}:${id}`;
const missingRollout = error => error instanceof UserError && /no rollout found for thread id.*\(-32600\)/i.test(error.message);

const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const changeKind = c => (typeof c.kind === 'string' ? c.kind : c.kind?.type);

// Card titles in the same style as Claude's (src/transcript.js toolSummary).
function codexSummary(item, name) {
  if (item.type === 'commandExecution') return `⚙️ ${short(String(item.command || '').split('\n')[0], 60)}`;
  if (item.type === 'fileChange') {
    const changes = item.changes || [];
    const files = changes.map(c => path.basename(String(c.path || ''))).filter(Boolean).join(', ');
    const allNew = changes.length > 0 && changes.every(c => changeKind(c) === 'add');
    return `${allNew ? '📝 Записал' : '✏️ Изменил'} ${short(files, 60)}`;
  }
  if (/search/i.test(name)) return `🌐 ${short(String(item.query || name), 50)}`;
  return `🔧 ${name}`;
}

// Long outputs are cut for the phone, like Claude's (src/transcript.js MAX_CHARS); the whole
// snapshot is re-sent on every update, so a few huge outputs would make each one megabytes.
const MAX_OUTPUT = 4000;
const capText = text => (typeof text === 'string' && text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT - 1)}…` : text);
const GENERATED_IMAGES = path.join(process.env.CODEX_HOME || path.join(process.env.HOME || '', '.codex'), 'generated_images');

function turnNotice(turn) {
  if (turn.status === 'failed') return { id: `turn-error:${turn.id}`, kind: 'notice', isError: true, text: `Ошибка Codex: ${turn.error?.message || 'Не удалось завершить задачу'}` };
  if (turn.status === 'interrupted') return { id: `turn-stop:${turn.id}`, kind: 'notice', text: 'Работа остановлена' };
  return null;
}

function normalize(item) {
  if (item.type === 'userMessage') return { id: item.id, kind: 'user', text: (item.content || []).map(c => c.text || (c.type === 'localImage' || c.type === 'image' ? '🖼 Изображение' : '')).filter(Boolean).join('\n') };
  if (item.type === 'agentMessage') return { id: item.id, kind: 'assistant', text: item.text || '' };
  // The image itself (base64, megabytes) stays out of the snapshot: the chat loads it by URL.
  if (item.type === 'imageGeneration') {
    return { id: item.id, kind: 'tool', status: item.status || null, name: 'imageGeneration', summary: '🖼 Сгенерировал изображение', image: Boolean(item.savedPath), imagePath: item.savedPath || null, input: { prompt: item.revisedPrompt || '' }, result: { text: item.failure ? String(item.failure) : '', isError: Boolean(item.failure) } };
  }
  const name = item.type === 'commandExecution' ? 'Bash' : item.type === 'fileChange' ? 'Edit' : item.tool || item.name || item.type;
  const output = item.aggregatedOutput ?? item.output ?? item.result ?? (item.type === 'fileChange' ? (item.changes || []).map(c => `${c.path}\n${c.diff || ''}`).join('\n') : '');
  const text = typeof output === 'string' ? output : JSON.stringify(output);
  return { id: item.id, kind: 'tool', status: item.status || null, name, summary: codexSummary(item, name), input: item.arguments || { command: item.command, changes: item.changes }, result: { text, isError: item.status === 'failed' || (item.exitCode != null && item.exitCode !== 0) } };
}

// A connection to the existing managed daemon. It never starts or stops the daemon.
class CodexAdapter extends EventEmitter {
  constructor({ socketPath = DEFAULT_SOCKET, requestTimeoutMs = 15000, reconnectDelayMs = 1000, WebSocket = WS } = {}) {
    super();
    Object.assign(this, { socketPath, requestTimeoutMs, reconnectDelayMs, WebSocket });
    this.nextId = 1; this.pending = new Map(); this.threads = new Map(); this.requests = new Map(); this.subscribed = new Set();
    this.socket = null; this.connecting = null; this.ready = false; this.closed = false; this.reconnectTimer = null;
    this.opening = new Map(); this.resumeResolutions = new Map(); this.resumeNotifications = new Map();
  }

  async connect() {
    if (this.closed) throw new UserError('Codex connection is closed', 503);
    if (this.connecting) return this.connecting;
    if (this.ready) return;
    this.connecting = this._connect();
    try { await this.connecting; } finally { this.connecting = null; }
  }

  async _connect() {
    const socket = new this.WebSocket(`ws+unix://${this.socketPath}:/`);
    this.socket = socket;
    socket.on('message', raw => this._message(raw));
    socket.on('error', () => {});
    socket.on('close', () => this._disconnected(socket));
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.terminate(); reject(new UserError('Codex daemon connection timed out', 503)); }, this.requestTimeoutMs);
        socket.once('open', () => { clearTimeout(timer); resolve(); });
        socket.once('error', e => { clearTimeout(timer); reject(new UserError(`Codex daemon unavailable: ${e.message}`, 503)); });
      });
      await this._rpc('initialize', { clientInfo: { name: 'claude_mobile', version: '0.1.0' }, capabilities: { experimentalApi: true } });
      socket.send(JSON.stringify({ method: 'initialized', params: {} }));
      this.ready = true;
      for (const id of this.subscribed) {
        try { await this._checkOwnership(id, true); await this._open(id); }
        catch (error) {
          if (socket.readyState !== 1 || this.closed) throw error;
          // A conversation deleted/archived elsewhere must not poison every other chat.
          this.subscribed.delete(id);
          const state = this.threads.get(id);
          if (state) { state.controllable = false; state.error = error.message; }
          this.emit('update', id);
        }
      }
    } catch (e) { socket.terminate(); throw e; }
  }

  async rpc(method, params = {}) { await this.connect(); return this._rpc(method, params); }

  _rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.socket?.readyState !== 1) { reject(new UserError('Codex daemon disconnected', 503)); return; }
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new UserError(`Codex ${method} timed out`, 504)); }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer, method, params });
      this.socket.send(JSON.stringify({ id, method, params }), e => {
        if (e && this.pending.delete(id)) { clearTimeout(timer); reject(new UserError(`Codex ${method}: ${e.message}`, 503)); }
      });
    });
  }

  _disconnected(socket) {
    if (socket !== this.socket) return;
    this.ready = false;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new UserError('Codex daemon disconnected; the operation was not replayed', 503)); }
    this.pending.clear(); this.requests.clear();
    this.emit('disconnected');
    if (!this.closed && this.subscribed.size) this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this.reconnectTimer || this.closed) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try { await this.connect(); } catch { this._scheduleReconnect(); }
    }, this.reconnectDelayMs);
    this.reconnectTimer.unref?.();
  }

  _message(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (!message.method) {
      const pending = this.pending.get(message.id); if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(message.id);
      // Notifications that preceded the canonical resume response are already reflected
      // in that snapshot. Replay only frames arriving after this response, not both.
      if (!message.error && pending.method === 'thread/resume') this.resumeNotifications.get(pending.params.threadId)?.splice(0);
      if (message.error) pending.reject(new UserError(`Codex: ${message.error.message || 'Protocol error'} (${message.error.code})`, 502));
      else pending.resolve(message.result);
      return;
    }
    const p = message.params || {}, id = p.threadId;
    if (message.id !== undefined) {
      if (!id) return;
      const request = { id: message.id, method: message.method, params: copy(p) };
      this.requests.set(requestKey(message.id), request); this.emit('request', id, copy(request)); this.emit('update', id); return;
    }
    if (message.method === 'serverRequest/resolved') {
      const key = requestKey(p.requestId);
      const threadId = id || this.requests.get(key)?.params.threadId;
      if (threadId) this.resumeResolutions.get(threadId)?.add(key);
      else for (const resolved of this.resumeResolutions.values()) resolved.add(key);
      if (this.requests.get(key)?.params.threadId === threadId) this.requests.delete(key);
      this.emit('update', threadId); return;
    }
    // A single transport chunk can deliver a resume response and then live events before
    // its Promise continuation runs. Replay those events over the authoritative snapshot.
    const buffered = this.resumeNotifications.get(id);
    if (buffered) { buffered.push(copy(message)); return; }
    const state = this.threads.get(id); if (!state) return;
    if (message.method === 'turn/started') { state.activeTurnId = p.turn.id; state.thread.status = { type: 'active', activeFlags: [] }; }
    else if (message.method === 'turn/completed') {
      state.activeTurnId = null; state.thread.status = { type: 'idle' };
      for (const [key, request] of this.requests) if (request.params.threadId === id) this.requests.delete(key);
      for (const item of p.turn?.items || []) state.items.set(item.id, normalize(item));
      const notice = turnNotice(p.turn);
      if (notice) state.items.set(notice.id, notice);
      if (p.turn.status === 'failed') this.emit('failed', id);
      else if (p.turn.status !== 'interrupted') this.emit('completed', id);
    } else if (message.method === 'thread/status/changed') state.thread.status = p.status;
    else if (message.method === 'item/started' || message.method === 'item/completed') {
      const previous = state.items.get(p.item.id), next = normalize(p.item);
      // Completion payloads may omit output already delivered in delta notifications.
      if (previous?.result?.text && !next.result?.text && next.result) next.result.text = previous.result.text;
      state.items.set(p.item.id, next);
    } else if (message.method === 'item/agentMessage/delta') {
      const item = state.items.get(p.itemId) || { id: p.itemId, kind: 'assistant', text: '' };
      item.text += p.delta || ''; state.items.set(p.itemId, item);
    } else if (message.method === 'item/commandExecution/outputDelta' || message.method === 'item/fileChange/outputDelta') {
      const item = state.items.get(p.itemId) || { id: p.itemId, kind: 'tool', name: message.method.includes('commandExecution') ? 'Bash' : 'Edit', input: {}, summary: '', result: { text: '', isError: false } };
      item.result.text += p.delta || ''; state.items.set(p.itemId, item);
    } else if (message.method === 'turn/diff/updated') state.diff = p.diff;
    else return;
    this.emit('update', id);
  }

  async _loaded(raw = false) {
    const ids = new Set(); let cursor;
    do { const page = await (raw ? this._rpc('thread/loaded/list', cursor ? { cursor } : {}) : this.rpc('thread/loaded/list', cursor ? { cursor } : {})); for (const id of page.data || []) ids.add(id); cursor = page.nextCursor; } while (cursor);
    return ids;
  }

  async list(options = {}) {
    const [page, loaded] = await Promise.all([this.rpc('thread/list', { sortKey: 'updated_at', ...options }), this._loaded()]);
    const data = (page.data || []).filter(t => !t.parentThreadId).map(t => ({ ...t, loaded: loaded.has(t.id), controllable: loaded.has(t.id) }));
    // Loaded interactive sessions can be absent from persisted history until their first turn.
    for (const id of loaded) if (!data.some(t => t.id === id)) {
      let thread = this.threads.get(id)?.thread;
      if (!thread) {
        try { ({ thread } = await this.rpc('thread/read', { threadId: id, includeTurns: false })); }
        catch (error) { if (missingRollout(error)) continue; throw error; }
      }
      if (!thread.parentThreadId && !(typeof thread.source === 'object' && thread.source?.subAgent)) data.push({ ...thread, loaded: true, controllable: thread.canAcceptDirectInput !== false });
    }
    return { ...page, data };
  }

  _hydrate(thread, controllable, preserve = false) {
    const previous = this.threads.get(thread.id);
    const items = new Map(); let activeTurnId = null;
    for (const turn of thread.turns || []) {
      if (turn.status === 'inProgress') activeTurnId = turn.id;
      for (const item of turn.items || []) items.set(item.id, normalize(item));
      const notice = turnNotice(turn);
      if (notice) items.set(notice.id, notice);
    }
    if (preserve && previous) for (const [id, item] of previous.items) items.set(id, item);
    // `turns` is the raw history again (already in `items`) and can be megabytes.
    const { turns: _turns, ...rest } = thread;
    const metadata = copy(rest);
    if (preserve && previous) { activeTurnId = previous.activeTurnId; metadata.status = copy(previous.thread.status); }
    this.threads.set(thread.id, { thread: metadata, items, activeTurnId, controllable: controllable && thread.canAcceptDirectInput !== false, ...(previous?.diff === undefined ? {} : { diff: previous.diff }) });
    return this.snapshot(thread.id);
  }

  snapshot(id) {
    const state = this.threads.get(id); if (!state) return null;
    const items = [...state.items.values()].map(({ imagePath: _path, ...item }) => (item.result?.text?.length > MAX_OUTPUT ? { ...item, result: { ...item.result, text: capText(item.result.text) } } : item));
    return copy({ thread: state.thread, items, requests: [...this.requests.values()].filter(r => r.params.threadId === id), controllable: this.ready && state.controllable, activeTurnId: state.activeTurnId, ...(state.diff === undefined ? {} : { diff: state.diff }), ...(state.error ? { error: state.error } : {}) });
  }

  // Path of a generated image shown in the chat; only Codex's own generated_images folder.
  imagePath(id, itemId) {
    const file = this.threads.get(id)?.items.get(itemId)?.imagePath;
    if (!file || !path.resolve(file).startsWith(GENERATED_IMAGES + path.sep)) return null;
    return path.resolve(file);
  }

  async read(id) {
    await this.connect();
    if (this.opening.has(id)) return this.opening.get(id);
    if (this.subscribed.has(id) && this.threads.has(id)) return this.snapshot(id);
    const [result, loaded] = await Promise.all([this.rpc('thread/read', { threadId: id, includeTurns: true }), this._loaded()]);
    const history = await this._history(result);
    if (this.opening.has(id)) return this.opening.get(id);
    if (this.subscribed.has(id) && this.threads.has(id)) return this.snapshot(id);
    return this._hydrate(history, loaded.has(id));
  }

  async _open(id) {
    if (this.opening.has(id)) return this.opening.get(id);
    const pending = this._resume(id);
    this.opening.set(id, pending);
    try { return await pending; }
    finally { if (this.opening.get(id) === pending) this.opening.delete(id); }
  }

  async _resume(id) {
    const resolved = new Set(), notifications = [];
    this.resumeResolutions.set(id, resolved); this.resumeNotifications.set(id, notifications);
    try {
      const result = await this._rpc('thread/resume', { threadId: id });
      this._hydrate(result.thread, true);
      for (const request of result.pendingRequests || result.requests || []) {
        const key = requestKey(request.id);
        if (request.params?.threadId === id && !resolved.has(key)) this.requests.set(key, copy(request));
      }
      this.resumeNotifications.delete(id);
      for (const message of notifications.splice(0)) this._message(JSON.stringify(message));
      const history = await this._history(result);
      this._hydrate(history, true, true);
      this.emit('update', id); return this.snapshot(id);
    } finally {
      this.resumeNotifications.delete(id); this.resumeResolutions.delete(id);
      for (const message of notifications) this._message(JSON.stringify(message));
    }
  }

  async open(id) {
    await this.connect();
    if (this.subscribed.has(id) && this.threads.has(id) && this.threads.get(id).controllable) return this.snapshot(id);
    await this._checkOwnership(id);
    const result = await this._open(id); this.subscribed.add(id); return result;
  }

  async _checkOwnership(id, raw = false) {
    // Loaded IDs prove ownership even before a new thread's first rollout is written.
    const loaded = await this._loaded(raw);
    if (loaded.has(id)) return;
    const { thread } = await (raw ? this._rpc('thread/read', { threadId: id, includeTurns: false }) : this.rpc('thread/read', { threadId: id, includeTurns: false }));
    if (thread.status?.type === 'active') throw new UserError('This active Codex thread is outside the connected daemon', 409);
  }

  async _history(result) {
    const thread = copy(result.thread), turns = new Map((thread.turns || []).map(turn => [turn.id, turn]));
    let cursor = result.turnsBackwardsCursor;
    const paginated = thread.historyMode === 'paginated';
    if (cursor || paginated) {
      const pages = [];
      do {
        const page = await this._rpc('thread/turns/list', { threadId: thread.id, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
        pages.push(...(page.data || [])); cursor = page.nextCursor;
      } while (cursor);
      for (const turn of pages.reverse()) if (!turns.has(turn.id)) turns.set(turn.id, turn);
      // Newly hydrated older turns precede the resume snapshot, whose active turn is authoritative.
      const ordered = new Map(pages.map(turn => [turn.id, turn]));
      for (const [id, turn] of turns) ordered.set(id, turn);
      turns.clear(); for (const [id, turn] of ordered) turns.set(id, turn);
    }
    cursor = result.itemsBackwardsCursor;
    if (cursor) {
      const entries = [];
      do {
        const page = await this._rpc('thread/items/list', { threadId: thread.id, sortDirection: 'desc', cursor });
        entries.push(...(page.data || [])); cursor = page.nextCursor;
      } while (cursor);
      const older = new Map();
      for (const entry of entries.reverse()) {
        if (!older.has(entry.turnId)) older.set(entry.turnId, []);
        older.get(entry.turnId).push(entry.item);
      }
      const missing = new Map();
      for (const [id, items] of older) {
        const turn = turns.get(id) || { id, status: 'completed', items: [] };
        const merged = new Map(items.map(item => [item.id, item]));
        for (const item of turn.items || []) merged.set(item.id, item);
        const updated = { ...turn, items: [...merged.values()] };
        if (turns.has(id)) turns.set(id, updated);
        else missing.set(id, updated);
      }
      const ordered = new Map([...missing, ...turns]);
      turns.clear(); for (const [id, turn] of ordered) turns.set(id, turn);
    }
    thread.turns = [...turns.values()]; return thread;
  }

  async create(cwd) {
    const { thread } = await this.rpc('thread/start', { cwd });
    this.subscribed.add(thread.id); return this._hydrate(thread, true);
  }

  async send(id, text, attachments = []) {
    await this.connect();
    const state = this.threads.get(id);
    if (!this.subscribed.has(id) || !state?.controllable) throw new UserError('Open the Codex thread before sending');
    const input = [{ type: 'text', text, text_elements: [] }];
    for (const file of attachments) {
      const filePath = typeof file === 'string' ? file : file.path;
      const image = typeof file === 'string' ? /\.(png|jpe?g|webp|gif)$/i.test(filePath) : (file.mime || file.mimeType || '').startsWith('image/');
      input.push(image ? { type: 'localImage', path: filePath } : { type: 'text', text: `Attached file: ${filePath}`, text_elements: [] });
    }
    if (state.activeTurnId) return this.rpc('turn/steer', { threadId: id, expectedTurnId: state.activeTurnId, input });
    const result = await this.rpc('turn/start', { threadId: id, input });
    if (result.turn) state.activeTurnId = result.turn.id;
    return result;
  }

  async stop(id) {
    await this.connect(); const state = this.threads.get(id);
    if (!this.subscribed.has(id) || !state?.controllable) throw new UserError('Open the Codex thread before interrupting');
    if (!state.activeTurnId) throw new UserError('Codex thread has no active turn', 409);
    return this.rpc('turn/interrupt', { threadId: id, turnId: state.activeTurnId });
  }

  async answer(id, requestId, result) {
    const key = requestKey(requestId), request = this.requests.get(key);
    if (!this.ready || !request || request.params.threadId !== id) throw new UserError('Approval request is no longer pending for this thread', 409);
    validateAnswer(request, result);
    await new Promise((resolve, reject) => this.socket.send(JSON.stringify({ id: request.id, result }), e => e ? reject(new UserError(`Codex answer: ${e.message}`, 503)) : resolve()));
    this.resumeResolutions.get(id)?.add(key);
    this.requests.delete(key); this.emit('update', id);
    return { ok: true };
  }

  close() {
    this.closed = true; clearTimeout(this.reconnectTimer); this.reconnectTimer = null;
    this.socket?.close();
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new UserError('Codex connection closed', 503)); }
    this.pending.clear(); this.requests.clear(); this.ready = false;
  }
}

function validateAnswer(request, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new UserError('Invalid Codex response');
  const method = request.method;
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const decision = result.decision;
    let valid = ['accept', 'acceptForSession', 'decline', 'cancel'].includes(decision);
    if (method === 'item/commandExecution/requestApproval' && decision && typeof decision === 'object' && Object.keys(decision).length === 1) {
      const exec = decision.acceptWithExecpolicyAmendment;
      const network = decision.applyNetworkPolicyAmendment;
      if (exec && Object.keys(exec).length === 1 && Array.isArray(request.params.proposedExecpolicyAmendment)) valid = JSON.stringify(exec.execpolicy_amendment) === JSON.stringify(request.params.proposedExecpolicyAmendment);
      if (network && Object.keys(network).length === 1) valid = (request.params.proposedNetworkPolicyAmendments || []).some(p => JSON.stringify(p) === JSON.stringify(network.network_policy_amendment));
    }
    if (!valid || Object.keys(result).some(k => k !== 'decision')) throw new UserError('Invalid approval decision or amendment');
    if (request.params.availableDecisions && !request.params.availableDecisions.some(d => JSON.stringify(d) === JSON.stringify(result.decision))) throw new UserError('Approval decision was not offered');
  } else if (method === 'item/permissions/requestApproval') {
    if (!validPermissions(result.permissions) || !['turn', 'session'].includes(result.scope || 'turn')) throw new UserError('Invalid permission response');
    if (Object.keys(result).some(k => !['permissions', 'scope', 'strictAutoReview'].includes(k)) || !permissionSubset(result.permissions, request.params.permissions || {})) throw new UserError('Granted permissions exceed the request');
    if (result.strictAutoReview != null && typeof result.strictAutoReview !== 'boolean') throw new UserError('Invalid permission response');
  } else if (method === 'item/tool/requestUserInput') {
    const questions = request.params.questions || [], answers = result.answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers) || Object.keys(result).some(k => k !== 'answers')) throw new UserError('Invalid user input answers');
    if (Object.keys(answers).some(id => !questions.some(q => q.id === id)) || questions.some(q => !Array.isArray(answers[q.id]?.answers) || answers[q.id].answers.some(a => typeof a !== 'string') || Object.keys(answers[q.id]).some(k => k !== 'answers'))) throw new UserError('Invalid user input answers');
  } else if (method === 'mcpServer/elicitation/request') {
    if (!['accept', 'decline', 'cancel'].includes(result.action) || Object.keys(result).some(k => !['action', 'content'].includes(k))) throw new UserError('Invalid MCP form response');
    if (result.action !== 'accept' || request.params.mode === 'url') {
      if (result.content != null) throw new UserError('MCP form response must have no content');
      return;
    }
    if (!['form', 'openai/form', 'openaiForm'].includes(request.params.mode) || !validForm(request.params.requestedSchema, result.content)) throw new UserError('Invalid or unsupported MCP form input schema');
  } else throw new UserError('This Codex request cannot be answered from mobile');
}

function validPermissions(profile) {
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(profile) || Object.keys(profile).some(k => !['network', 'fileSystem'].includes(k))) return false;
  if (profile.network != null) {
    if (!object(profile.network) || Object.keys(profile.network).some(k => k !== 'enabled') || profile.network.enabled != null && typeof profile.network.enabled !== 'boolean') return false;
  }
  if (profile.fileSystem != null) {
    const fs = profile.fileSystem;
    if (!object(fs) || Object.keys(fs).some(k => !['read', 'write', 'entries', 'globScanMaxDepth'].includes(k))) return false;
    for (const k of ['read', 'write']) if (fs[k] != null && (!Array.isArray(fs[k]) || fs[k].some(p => typeof p !== 'string'))) return false;
    if (fs.globScanMaxDepth != null && (!Number.isSafeInteger(fs.globScanMaxDepth) || fs.globScanMaxDepth < 1)) return false;
    if (fs.entries != null && (!Array.isArray(fs.entries) || fs.entries.some(e => !object(e) || !['read', 'write', 'deny'].includes(e.access) || !object(e.path) || Object.keys(e).some(k => !['access', 'path'].includes(k))))) return false;
  }
  return true;
}

// The mobile form supports primitive fields; reject unsupported schema constructs.
function validForm(schema, content) {
  if (schema?.type !== 'object' || !schema.properties || !content || typeof content !== 'object' || Array.isArray(content)) return false;
  if (Object.keys(schema).some(k => !['type', 'properties', 'required', 'additionalProperties', '$schema', 'title', 'description'].includes(k))) return false;
  if ((schema.required || []).some(k => !Object.hasOwn(content, k)) || Object.keys(content).some(k => !Object.hasOwn(schema.properties, k))) return false;
  for (const [key, value] of Object.entries(content)) {
    const field = schema.properties[key];
    if (!field || Object.keys(field).some(k => !['type', 'title', 'description', 'default', 'enum', 'enumNames', 'minLength', 'maxLength', 'minimum', 'maximum', 'format'].includes(k))) return false;
    if (field.type === 'integer' ? !Number.isSafeInteger(value) : field.type === 'number' ? typeof value !== 'number' || !Number.isFinite(value) : !['string', 'boolean'].includes(field.type) || typeof value !== field.type) return false;
    if (field.enum && !field.enum.includes(value)) return false;
    if (typeof value === 'string') {
      if (field.minLength != null && [...value].length < field.minLength || field.maxLength != null && [...value].length > field.maxLength) return false;
      if (field.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return false;
      if (field.format === 'uri') { try { new URL(value); } catch { return false; } }
      if (field.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      if (field.format === 'date-time' && !Number.isFinite(Date.parse(value))) return false;
      if (field.format && !['email', 'uri', 'date', 'date-time'].includes(field.format)) return false;
    }
    if (typeof value === 'number' && (field.minimum != null && value < field.minimum || field.maximum != null && value > field.maximum)) return false;
  }
  return true;
}

// Conservatively allow only exact entries from the proposed grant, never broader paths or access.
function permissionSubset(granted, requested) {
  if (granted == null || granted === false) return true;
  if (Array.isArray(granted)) return Array.isArray(requested) && granted.every(g => requested.some(r => JSON.stringify(r) === JSON.stringify(g)));
  if (typeof granted === 'object') return requested && typeof requested === 'object' && Object.entries(granted).every(([k, v]) => permissionSubset(v, requested[k]));
  return granted === requested;
}

module.exports = { CodexAdapter, normalize, MAX_OUTPUT };
