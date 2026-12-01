const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { CodexAdapter } = require('../src/codex');

async function fixture(t) {
  const dir = await fs.mkdtemp('/tmp/codex-adapter-');
  const socketPath = `${dir}/control.sock`;
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  const messages = [], replies = [], sockets = [], replayRequests = [], loadedIds = ['thr_test'], resumeExtras = {}, pageDelay = { ms: 0 }, missingRollout = { value: false }, missingResume = { value: false };
  const thread = { id: 'thr_test', cwd: '/tmp', turns: [{ id: 'turn_live', status: 'inProgress', items: [{ id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'hello' }] }, { id: 'a', type: 'agentMessage', text: 'Hi' }] }] };
  wss.on('connection', ws => {
    sockets.push(ws);
    ws.on('message', raw => {
      const m = JSON.parse(raw); messages.push(m);
      if (!m.method) { replies.push(m); return; }
      if (m.id === undefined) return;
      let result = {};
      if (m.method === 'thread/list') result = { data: [thread, { id: 'thr_saved', turns: [] }] };
      if (m.method === 'thread/loaded/list') result = { data: loadedIds };
      if (['thread/read', 'thread/resume', 'thread/start'].includes(m.method)) result = { thread: structuredClone(thread) };
      if (m.method === 'thread/resume') result = { ...result, ...resumeExtras };
      if (m.method === 'thread/turns/list') result = { data: [{ id: 'older', status: 'completed', items: [{ id: 'old', type: 'agentMessage', text: 'old history' }] }] };
      if (m.method === 'thread/items/list') result = { data: [{ turnId: 'older', item: { id: 'old-item', type: 'agentMessage', text: 'older item' } }] };
      if (m.method === 'turn/start') result = { turn: { id: 'new_turn', status: 'inProgress', items: [] } };
      if (m.method === 'thread/read' && m.params.threadId === 'thr_empty') ws.send(JSON.stringify({ id: m.id, error: { code: -32600, message: 'no rollout found for thread id' } }));
      else if (m.method === 'thread/resume' && missingResume.value) ws.send(JSON.stringify({ id: m.id, error: { code: -32600, message: 'no rollout found for thread id' } }));
      else if (m.method === 'thread/read' && missingRollout.value) ws.send(JSON.stringify({ id: m.id, error: { code: -32600, message: 'no rollout found for thread id' } }));
      else if (m.method === 'fail') ws.send(JSON.stringify({ id: m.id, error: { code: -123, message: 'precise failure' } }));
      else if (m.method === 'thread/turns/list' && pageDelay.ms) setTimeout(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, result })); }, pageDelay.ms);
      else if (m.method !== 'hang') {
        ws.send(JSON.stringify({ id: m.id, result }));
        if (m.method === 'thread/resume') for (const request of replayRequests) ws.send(JSON.stringify(request));
      }
    });
  });
  server.listen(socketPath); await once(server, 'listening');
  const adapter = new CodexAdapter({ socketPath, requestTimeoutMs: 200, reconnectDelayMs: 10 });
  t.after(async () => { adapter.close(); for (const ws of sockets) ws.terminate(); await new Promise(r => wss.close(r)); await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); });
  const broadcast = m => { for (const ws of sockets) if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  return { adapter, messages, replies, sockets, thread, broadcast, socketPath, replayRequests, loadedIds, resumeExtras, pageDelay, missingRollout, missingResume };
}
const tick = () => new Promise(r => setTimeout(r, 20));

test('connect initializes once with experimental protocol and correlates errors', async t => {
  const { adapter, messages } = await fixture(t);
  await Promise.all([adapter.connect(), adapter.connect()]);
  await Promise.all([adapter.rpc('one', {}), adapter.rpc('two', {})]);
  assert.equal(messages.filter(m => m.method === 'initialize').length, 1);
  assert.equal(messages[0].params.capabilities.experimentalApi, true);
  assert.equal(messages[1].method, 'initialized');
  assert.ok(messages.filter(m => m.id !== undefined).every(m => m.params));
  await assert.rejects(adapter.rpc('fail'), /precise failure/);
  await assert.rejects(adapter.rpc('hang'), /timed out/);
});

test('read never resumes saved threads, open subscribes and snapshots preserve streamed deltas', async t => {
  const { adapter, messages, broadcast } = await fixture(t);
  const listed = await adapter.list();
  assert.equal(listed.data[0].controllable, true); assert.equal(listed.data[1].controllable, false);
  const history = await adapter.read('thr_test');
  assert.equal(history.items[0].kind, 'user'); assert.equal(history.items[1].text, 'Hi');
  assert.equal(messages.some(m => m.method === 'thread/resume'), false);
  await adapter.open('thr_test');
  const changed = once(adapter, 'update');
  broadcast({ method: 'item/agentMessage/delta', params: { threadId: 'thr_test', turnId: 'turn_live', itemId: 'a', delta: ' there' } });
  await changed;
  assert.equal(adapter.snapshot('thr_test').items[1].text, 'Hi there');
  assert.equal((await adapter.read('thr_test')).items[1].text, 'Hi there');
  broadcast({ method: 'item/started', params: { threadId: 'thr_test', item: { id: 'cmd', type: 'commandExecution', command: 'pwd', aggregatedOutput: '', status: 'inProgress' } } });
  broadcast({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thr_test', itemId: 'cmd', delta: '/tmp\n' } });
  await tick();
  assert.equal(adapter.snapshot('thr_test').items.at(-1).result.text, '/tmp\n');
});

test('send steers the active turn, interrupt uses its id and idle send starts with attachments', async t => {
  const { adapter, messages, broadcast } = await fixture(t);
  await adapter.open('thr_test'); await adapter.send('thr_test', 'go'); await adapter.stop('thr_test');
  assert.equal(messages.find(m => m.method === 'turn/steer').params.expectedTurnId, 'turn_live');
  assert.equal(messages.find(m => m.method === 'turn/interrupt').params.turnId, 'turn_live');
  const done = once(adapter, 'completed');
  broadcast({ method: 'turn/completed', params: { threadId: 'thr_test', turn: { id: 'turn_live', status: 'completed' } } }); await done;
  await adapter.send('thr_test', 'new', [{ path: '/tmp/a.png', mime: 'image/png' }, { path: '/tmp/a.txt', mime: 'text/plain' }]);
  const input = messages.find(m => m.method === 'turn/start').params.input;
  assert.deepEqual(input[1], { type: 'localImage', path: '/tmp/a.png' }); assert.match(input[2].text, /\/tmp\/a.txt/);
});

test('requests are thread scoped, validated, cleared on resolution and cannot be answered twice', async t => {
  const { adapter, broadcast, replies } = await fixture(t); await adapter.open('thr_test');
  const waiting = once(adapter, 'request');
  broadcast({ id: 71, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr_test', turnId: 'turn_live', itemId: 'cmd' } }); await waiting;
  await assert.rejects(adapter.answer('thr_other', 71, { decision: 'accept' }), /pending|thread/i);
  await assert.rejects(adapter.answer('thr_test', 71, { decision: 'anything' }), /decision/i);
  await adapter.answer('thr_test', 71, { decision: 'accept' }); await tick();
  assert.deepEqual(replies[0], { id: 71, result: { decision: 'accept' } });
  await assert.rejects(adapter.answer('thr_test', 71, { decision: 'accept' }), /pending|stale/i);
  broadcast({ id: 72, method: 'item/fileChange/requestApproval', params: { threadId: 'thr_test' } }); await tick();
  broadcast({ method: 'serverRequest/resolved', params: { threadId: 'thr_test', requestId: 72 } }); await tick();
  assert.equal(adapter.snapshot('thr_test').requests.length, 0);
});

test('two clients receive same thread notifications; disconnect rejects mutations and reconnect subscribes without replay', async t => {
  const { adapter, socketPath, sockets, messages, broadcast } = await fixture(t);
  const second = new CodexAdapter({ socketPath, reconnectDelayMs: 10 }); t.after(() => second.close());
  await Promise.all([adapter.open('thr_test'), second.open('thr_test')]);
  const changes = Promise.all([once(adapter, 'update'), once(second, 'update')]);
  broadcast({ method: 'item/agentMessage/delta', params: { threadId: 'thr_test', itemId: 'a', delta: '!' } }); await changes;
  assert.equal(second.snapshot('thr_test').items[1].text, 'Hi!');
  const disconnected = once(adapter, 'disconnected'); const pending = adapter.rpc('hang'); await tick(); sockets[0].terminate();
  await disconnected; await assert.rejects(pending, /disconnect/i);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(messages.filter(m => m.method === 'hang').length, 1);
  assert.ok(messages.filter(m => m.method === 'thread/resume').length >= 3);
});

test('missing daemon returns a user facing 503', async () => {
  const adapter = new CodexAdapter({ socketPath: '/tmp/does-not-exist-codex.sock', requestTimeoutMs: 50 });
  await assert.rejects(adapter.connect(), e => e.status === 503); adapter.close();
});

test('validates proposed command amendments, permission subsets and user input question IDs', async t => {
  const { adapter, broadcast, replies } = await fixture(t); await adapter.open('thr_test');
  const request = async (id, method, params) => { const event = once(adapter, 'request'); broadcast({ id, method, params: { threadId: 'thr_test', ...params } }); await event; };
  await request(81, 'item/commandExecution/requestApproval', { proposedExecpolicyAmendment: ['npm', 'test'] });
  await assert.rejects(adapter.answer('thr_test', 81, { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['sh'] } } }), /decision|amendment/i);
  await adapter.answer('thr_test', 81, { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } } });
  await request(82, 'item/permissions/requestApproval', { permissions: { fileSystem: { write: ['/tmp/project'] }, network: { enabled: true } } });
  await assert.rejects(adapter.answer('thr_test', 82, { permissions: { fileSystem: { write: ['/'] } } }), /exceed/i);
  await adapter.answer('thr_test', 82, { permissions: { fileSystem: { write: ['/tmp/project'] }, network: { enabled: false } }, scope: 'turn' });
  await request(83, 'item/tool/requestUserInput', { questions: [{ id: 'q', question: 'Choose' }] });
  await assert.rejects(adapter.answer('thr_test', 83, { answers: { wrong: { answers: ['yes'] } } }), /answers/i);
  await adapter.answer('thr_test', 83, { answers: { q: { answers: ['yes'] } } }); await tick();
  assert.equal(replies.length, 3);
});

test('create returns controllable snapshot and diff notifications survive snapshot reads', async t => {
  const { adapter, messages, broadcast } = await fixture(t);
  const snapshot = await adapter.create('/tmp/project'); assert.equal(snapshot.controllable, true);
  assert.equal(messages.find(m => m.method === 'thread/start').params.cwd, '/tmp/project');
  const update = once(adapter, 'update'); broadcast({ method: 'turn/diff/updated', params: { threadId: snapshot.thread.id, diff: 'diff --git a/a b/a' } }); await update;
  assert.match((await adapter.read(snapshot.thread.id)).diff, /diff --git/);
});


test('reconnect rehydrates outstanding daemon requests and completion invalidates answers', async t => {
  const { adapter, sockets, replayRequests } = await fixture(t);
  replayRequests.push({ id: 'approval-live', method: 'item/fileChange/requestApproval', params: { threadId: 'thr_test', turnId: 'turn_live' } });
  await adapter.open('thr_test'); await tick();
  assert.equal(adapter.snapshot('thr_test').requests.length, 1);
  const disconnected = once(adapter, 'disconnected'); sockets[0].terminate(); await disconnected;
  assert.equal(adapter.snapshot('thr_test').requests.length, 0);
  const restored = once(adapter, 'request'); await restored;
  assert.equal(adapter.snapshot('thr_test').requests[0].id, 'approval-live');
  const completed = once(adapter, 'completed');
  sockets.at(-1).send(JSON.stringify({ method: 'turn/completed', params: { threadId: 'thr_test', turn: { id: 'turn_live', status: 'completed' } } })); await completed;
  await assert.rejects(adapter.answer('thr_test', 'approval-live', { decision: 'accept' }), /pending/);
});


test('attachment path strings become image inputs or file text', async t => {
  const { adapter, messages, broadcast } = await fixture(t); await adapter.open('thr_test');
  const done = once(adapter, 'completed'); broadcast({ method: 'turn/completed', params: { threadId: 'thr_test', turn: { id: 'turn_live' } } }); await done;
  await adapter.send('thr_test', 'files', ['/tmp/photo.png', '/tmp/document.pdf']);
  const input = messages.find(m => m.method === 'turn/start').params.input;
  assert.equal(input[1].type, 'localImage'); assert.equal(input[1].path, '/tmp/photo.png'); assert.match(input[2].text, /document.pdf/);
});

test('open refuses an active thread outside this daemon and honors direct input restrictions', async t => {
  const { adapter, thread, loadedIds, messages } = await fixture(t);
  thread.status = { type: 'active', activeFlags: [] }; loadedIds.length = 0;
  await assert.rejects(adapter.open('thr_test'), /daemon|active/i);
  assert.equal(messages.some(m => m.method === 'thread/resume'), false);
  loadedIds.push('thr_test'); thread.canAcceptDirectInput = false;
  assert.equal((await adapter.open('thr_test')).controllable, false);
  await assert.rejects(adapter.send('thr_test', 'hi'), /Open|input/i);
});

test('resume hydrates backwards turn and item pages in chronological order', async t => {
  const { adapter, resumeExtras } = await fixture(t);
  resumeExtras.turnsBackwardsCursor = 'turn-cursor'; resumeExtras.itemsBackwardsCursor = 'item-cursor';
  const snapshot = await adapter.open('thr_test');
  assert.deepEqual(snapshot.items.slice(0,2).map(item=>item.text), ['older item','old history']);
  assert.ok(snapshot.items.some(i => i.text === 'older item'));
  assert.ok(snapshot.items.some(i => i.text === 'Hi'));
});

test('MCP form answers validate primitive types, enums, required and extra fields', async t => {
  const { adapter, broadcast } = await fixture(t); await adapter.open('thr_test');
  const request = once(adapter, 'request');
  broadcast({ id: 90, method: 'mcpServer/elicitation/request', params: { threadId: 'thr_test', mode: 'form', requestedSchema: { type: 'object', required: ['count', 'choice'], properties: { count: { type: 'integer', minimum: 1 }, choice: { type: 'string', enum: ['a', 'b'] }, enabled: { type: 'boolean' } } } } }); await request;
  for (const content of [{ count: 0, choice: 'a' }, { count: 1.5, choice: 'a' }, { count: 2, choice: 'c' }, { count: 2 }, { count: 2, choice: 'a', extra: true }]) await assert.rejects(adapter.answer('thr_test', 90, { action: 'accept', content }), /form|schema|input/i);
  await adapter.answer('thr_test', 90, { action: 'accept', content: { count: 2, choice: 'a', enabled: true } });
});

test('tool status distinguishes streaming output from a completed result and file diffs are visible', async t => {
  const { adapter, broadcast } = await fixture(t); await adapter.open('thr_test');
  broadcast({ method: 'item/started', params: { threadId: 'thr_test', item: { id: 'edit', type: 'fileChange', status: 'inProgress', changes: [{ path: '/tmp/a', diff: '+new' }] } } }); await tick();
  const item = adapter.snapshot('thr_test').items.at(-1);
  assert.equal(item.status, 'inProgress'); assert.match(item.result.text, /\+new/);
});


test('live lifecycle notifications remain authoritative during delayed history hydration', async t => {
  const { adapter, resumeExtras, pageDelay, messages, broadcast } = await fixture(t);
  resumeExtras.turnsBackwardsCursor = 'older'; pageDelay.ms = 80;
  const opening = adapter.open('thr_test');
  while (!messages.some(m => m.method === 'thread/turns/list')) await tick();
  broadcast({ method: 'turn/completed', params: { threadId: 'thr_test', turn: { id: 'turn_live' } } });
  broadcast({ method: 'turn/started', params: { threadId: 'thr_test', turn: { id: 'turn_new', status: 'inProgress' } } });
  const snapshot = await opening;
  assert.equal(snapshot.activeTurnId, 'turn_new'); assert.equal(snapshot.thread.status.type, 'active');
  await adapter.stop('thr_test'); assert.equal(messages.find(m => m.method === 'turn/interrupt').params.turnId, 'turn_new');
});

test('mutations wait for reconnect hydration before using the active turn', async t => {
  const { adapter, sockets, thread, resumeExtras, pageDelay, messages } = await fixture(t);
  await adapter.open('thr_test');
  thread.turns[0].id = 'turn_reconnected';
  resumeExtras.turnsBackwardsCursor = 'older'; pageDelay.ms = 80;
  const disconnected = once(adapter, 'disconnected'); sockets[0].terminate(); await disconnected;
  while (messages.filter(m => m.method === 'thread/turns/list').length < 1) await tick();
  let settled = false; const stopping = adapter.stop('thr_test').then(() => { settled = true; });
  await tick(); assert.equal(settled, false);
  await stopping; assert.equal(messages.find(m => m.method === 'turn/interrupt').params.turnId, 'turn_reconnected');
});

test('permission response rejects malformed profiles and unknown fields even when false or null', async t => {
  const { adapter, broadcast } = await fixture(t); await adapter.open('thr_test');
  const waiting = once(adapter, 'request'); broadcast({ id: 101, method: 'item/permissions/requestApproval', params: { threadId: 'thr_test', permissions: { network: { enabled: true } } } }); await waiting;
  for (const permissions of [{ network: false }, { unknown: null }, { fileSystem: { write: false } }, { network: { enabled: 'yes' } }]) await assert.rejects(adapter.answer('thr_test', 101, { permissions }), /permission/i);
  await adapter.answer('thr_test', 101, { permissions: {}, scope: 'turn' });
});


test('new loaded thread opens its existing subscription before its first rollout exists', async t => {
  const { adapter, messages, missingRollout, missingResume } = await fixture(t);
  const created = await adapter.create('/tmp/project'); missingRollout.value = true; missingResume.value = true;
  const before = messages.length;
  const opened = await adapter.open(created.thread.id);
  assert.equal(opened.controllable, true);
  assert.equal(messages.slice(before).some(m => m.method === 'thread/read'), false);
  assert.equal(messages.slice(before).some(m => m.method === 'thread/resume'), false);
});


test('loaded empty thread without rollout does not break persisted conversation list', async t => {
  const { adapter, loadedIds } = await fixture(t);
  loadedIds.push('thr_empty');
  const listed = await adapter.list();
  assert.ok(listed.data.some(thread => thread.id === 'thr_test'));
  assert.equal(listed.data.some(thread => thread.id === 'thr_empty'), false);
});

test('Codex tool cards get Claude-style titles', () => {
  const { normalize } = require('../src/codex');
  assert.equal(normalize({ id: 'c', type: 'commandExecution', command: 'npm test\nmore' }).summary, '⚙️ npm test');
  assert.equal(normalize({ id: 'f', type: 'fileChange', changes: [{ path: '/p/src/a.js', kind: { type: 'update' } }] }).summary, '✏️ Изменил a.js');
  assert.equal(normalize({ id: 'n', type: 'fileChange', changes: [{ path: '/p/new.md', kind: { type: 'add' } }] }).summary, '📝 Записал new.md');
  assert.equal(normalize({ id: 'm', type: 'mcpToolCall', tool: 'lookup' }).summary, '🔧 lookup');
});

test('Codex snapshots stay small: no raw turns, capped outputs, images by reference', () => {
  const { CodexAdapter, normalize, MAX_OUTPUT } = require('../src/codex');
  const image = normalize({ id: 'img', type: 'imageGeneration', status: 'completed', revisedPrompt: 'a cat', result: 'A'.repeat(100000), savedPath: '/x/generated_images/t/img.png' });
  assert.equal(image.summary, '🖼 Сгенерировал изображение');
  assert.ok(!JSON.stringify(image).includes('AAAA'));
  const c = new CodexAdapter();
  const snap = c._hydrate({ id: 't', cwd: '/p', turns: [{ id: 'turn', items: [
    { id: 'cmd', type: 'commandExecution', command: 'cat big', aggregatedOutput: 'x'.repeat(50000), status: 'completed' },
    { id: 'img', type: 'imageGeneration', status: 'completed', revisedPrompt: 'a cat', result: 'A'.repeat(100000), savedPath: '/x/generated_images/t/img.png' },
  ] }] }, true);
  assert.equal(snap.thread.turns, undefined);
  assert.equal(snap.items[0].result.text.length, MAX_OUTPUT);
  assert.equal(snap.items[1].imagePath, undefined, 'server-side path is not sent to the phone');
  assert.equal(snap.items[1].image, true);
  assert.equal(c.imagePath('t', 'img'), null, 'only files under ~/.codex/generated_images are served');
});

test('reconnect isolates unavailable conversations and still restores healthy ones', async t => {
  const { EventEmitter } = require('node:events');
  class FakeSocket extends EventEmitter {
    constructor() { super(); this.readyState = 1; queueMicrotask(() => this.emit('open')); }
    send(_raw, done) { done?.(); }
    terminate() { this.readyState = 3; this.emit('close'); }
    close() { this.terminate(); }
  }
  const adapter = new CodexAdapter({ WebSocket: FakeSocket, reconnectDelayMs: 100000 });
  t.after(() => adapter.close());
  adapter._hydrate({ id: 'deleted', turns: [] }, true);
  adapter.subscribed.add('deleted'); adapter.subscribed.add('healthy');
  adapter._rpc = async () => ({});
  adapter._checkOwnership = async id => { if (id === 'deleted') throw new Error('thread not found'); };
  const opened = [];
  adapter._open = async id => { opened.push(id); };
  await adapter.connect();
  assert.deepEqual(opened, ['healthy']);
  assert.equal(adapter.ready, true);
  assert.equal(adapter.subscribed.has('deleted'), false);
  assert.equal(adapter.snapshot('deleted').controllable, false);
  assert.match(adapter.snapshot('deleted').error, /not found/);
});

test('failed and interrupted turns never report successful completion; errors reach chat', () => {
  const adapter = new CodexAdapter();
  adapter._hydrate({ id: 't', turns: [{ id: 'turn', status: 'inProgress', items: [] }] }, true);
  let success = 0, failures = 0;
  adapter.on('completed', () => success++); adapter.on('failed', () => failures++);
  adapter._message(JSON.stringify({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'turn', status: 'failed', error: { message: 'Usage limit reached' } } } }));
  assert.equal(success, 0); assert.equal(failures, 1);
  assert.match(JSON.stringify(adapter.snapshot('t').items), /Usage limit reached/);
  adapter._message(JSON.stringify({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'turn', status: 'interrupted' } } }));
  assert.equal(success, 0);
  adapter.close();
});

test('approval resolved during history loading is not resurrected from resume snapshot', async () => {
  const adapter = new CodexAdapter();
  const request = { id: 'approval', method: 'item/fileChange/requestApproval', params: { threadId: 't' } };
  adapter._rpc = async () => ({ thread: { id: 't', turns: [] }, pendingRequests: [request] });
  adapter._history = async result => {
    adapter._message(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 't', requestId: 'approval' } }));
    return result.thread;
  };
  await adapter._open('t');
  assert.deepEqual(adapter.snapshot('t').requests, []);
  adapter.close();
});

test('approval resolved before the resume response is not resurrected either', async () => {
  const adapter = new CodexAdapter();
  const request = { id: 'approval', method: 'item/fileChange/requestApproval', params: { threadId: 't' } };
  adapter._rpc = async () => {
    adapter._message(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 't', requestId: 'approval' } }));
    return { thread: { id: 't', turns: [] }, pendingRequests: [request] };
  };
  adapter._history = async result => result.thread;
  await adapter._open('t');
  assert.deepEqual(adapter.snapshot('t').requests, []);
  adapter.close();
});

test('live delta before the resume promise continuation survives hydration', async () => {
  const adapter = new CodexAdapter();
  const thread={id:'t',turns:[{id:'turn',items:[{id:'a',type:'agentMessage',text:'old'}]}]};
  adapter._hydrate(thread,true);
  adapter._rpc=()=>new Promise(resolve=>{
    adapter.pending.set(100,{resolve,method:'thread/resume',params:{threadId:'t'}});
    adapter._message(JSON.stringify({id:100,result:{thread:structuredClone(thread)}}));
    adapter._message(JSON.stringify({method:'item/agentMessage/delta',params:{threadId:'t',itemId:'a',delta:' NEW'}}));
  });
  adapter._history=async result=>result.thread;
  await adapter._open('t');
  assert.equal(adapter.snapshot('t').items[0].text,'old NEW');
  adapter.close();
});

test('a delta already included in the resume snapshot is not replayed twice', async () => {
  const adapter=new CodexAdapter();
  const thread={id:'t',turns:[{id:'turn',items:[{id:'a',type:'agentMessage',text:'oldX'}]}]};
  adapter._rpc=()=>new Promise(resolve=>{
    adapter.pending.set(100,{resolve,method:'thread/resume',params:{threadId:'t'}});
    adapter._message(JSON.stringify({method:'item/agentMessage/delta',params:{threadId:'t',itemId:'a',delta:'X'}}));
    adapter._message(JSON.stringify({id:100,result:{thread}}));
  });
  adapter._history=async result=>result.thread;
  await adapter._open('t');
  assert.equal(adapter.snapshot('t').items[0].text,'oldX');
  adapter.close();
});

test('older item pages precede newer items in the same turn and older missing turns', async () => {
  const adapter=new CodexAdapter();
  adapter._rpc=async()=>({data:[
    {turnId:'current',item:{id:'old',type:'userMessage',content:[{type:'text',text:'old'}]}},
    {turnId:'previous',item:{id:'previous',type:'agentMessage',text:'previous turn'}},
  ]});
  const history=await adapter._history({thread:{id:'t',turns:[{id:'current',items:[{id:'new',type:'agentMessage',text:'new'}]}]},itemsBackwardsCursor:'earlier'});
  assert.deepEqual(history.turns.map(turn=>turn.id),['previous','current']);
  assert.deepEqual(history.turns[1].items.map(item=>item.id),['old','new']);
  adapter.close();
});
