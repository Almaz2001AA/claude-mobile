const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareLaunch, run } = require('../src/cx-launcher');

function fixture(t, pages = [{ data: [] }]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-test-'));
  const cwd = path.join(dir, 'project with spaces'); fs.mkdirSync(cwd);
  const home = path.join(dir, 'config'); fs.mkdirSync(home);
  const socketPath = path.join(dir, 'control.sock');
  fs.writeFileSync(path.join(home, 'env'), `CLAUDE_MOBILE_CODEX_SOCKET=${socketPath}\n`);
  fs.writeFileSync(path.join(home, 'favorites.json'), JSON.stringify([{ name: 'proj', cwd }]));
  const calls = []; let closed = 0;
  const adapter = { list: async options => { calls.push(options); return pages[calls.length - 1]; }, close: () => closed++ };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { cwd, home, socketPath, calls, adapter, closed: () => closed, options: { cwd, env: { HOME: dir, CLAUDE_MOBILE_HOME: home }, adapter } };
}

test('cx resolves a favorite and resumes newer saved history instead of an old open terminal', async t => {
  const f = fixture(t); f.adapter.list = async () => ({ data: [
    { id: 'saved', cwd: f.cwd, updatedAt: 100 },
    { id: 'loaded', cwd: f.cwd, updatedAt: 1, loaded: true },
    { id: 'child', cwd: f.cwd, loaded: true, parentThreadId: 'loaded', updatedAt: 200 },
  ] });
  const result = await prepareLaunch(['proj'], f.options);
  assert.deepEqual(result.args, ['--remote', `unix://${f.socketPath}`, '-C', f.cwd, 'resume', 'saved']);
  assert.equal(f.closed(), 1);
});

test('cx prefers a loaded conversation only when activity timestamps tie', async t => {
  const f=fixture(t);
  f.adapter.list=async()=>({data:[
    {id:'saved',cwd:f.cwd,updatedAt:100},
    {id:'loaded',cwd:f.cwd,updatedAt:100,loaded:true},
  ]});
  assert.equal((await prepareLaunch([],f.options)).args.at(-1),'loaded');
});

test('cx does not silently switch to a stale loaded thread when newest conversation is busy elsewhere', async t => {
  const f=fixture(t);
  f.adapter.list=async()=>({data:[
    {id:'old',cwd:f.cwd,updatedAt:1,loaded:true,status:{type:'idle'}},
    {id:'new',cwd:f.cwd,updatedAt:100,status:{type:'active'}},
  ]});
  await assert.rejects(prepareLaunch([],f.options),/занят другим процессом/);
});

test('cx walks history pages and resumes only a conversation in the selected real folder', async t => {
  const f = fixture(t); const alias = path.join(f.home, 'alias'); fs.symlinkSync(f.cwd, alias);
  f.adapter.list = async options => { f.calls.push(options); return options.cursor ? { data: [{ id: 'old', cwd: alias, updatedAt: 2 }] } : { data: [{ id: 'wrong', cwd: f.home }], nextCursor: 'page2' }; };
  assert.equal((await prepareLaunch([], f.options)).args.at(-1), 'old');
  assert.equal(f.calls[1].cursor, 'page2');
});

test('cx -n and a fresh folder launch a new TUI conversation without sending a prompt', async t => {
  const f = fixture(t);
  assert.deepEqual((await prepareLaunch([], f.options)).args, ['--remote', `unix://${f.socketPath}`, '-C', f.cwd]);
  f.adapter.list = async () => { throw new Error('new must not inspect history'); };
  assert.deepEqual((await prepareLaunch(['-n', f.cwd], f.options)).args, ['--remote', `unix://${f.socketPath}`, '-C', f.cwd]);
});

test('cx honors environment socket override and rejects invalid arguments and missing folders', async t => {
  const f = fixture(t); f.options.env.CLAUDE_MOBILE_CODEX_SOCKET = '/tmp/override.sock';
  assert.equal((await prepareLaunch([], f.options)).args[1], 'unix:///tmp/override.sock');
  await assert.rejects(prepareLaunch(['missing-folder'], f.options), /Не найдено/);
  await assert.rejects(prepareLaunch(['--no-daemon'], f.options), /Неизвестный/);
  await assert.rejects(prepareLaunch([f.cwd, f.cwd], f.options), /одну папку/);
});

test('cx closes the adapter on unavailable daemon and never invokes a terminal', async t => {
  const f = fixture(t); f.adapter.list = async () => { throw new Error('daemon unavailable'); };
  await assert.rejects(prepareLaunch([], f.options), /daemon unavailable/);
  assert.equal(f.closed(), 1);
});

test('cx ls lists IDs, folders and status without spawning Codex', async t => {
  const f = fixture(t); f.adapter.list = async () => ({ data: [{ id: 'thread1', cwd: f.cwd, name: 'Work', loaded: true, status: { type: 'active' } }] });
  let output = ''; const result = await run(['ls'], { ...f.options, stdout: { write: value => output += value }, spawn: () => assert.fail('list launched terminal') });
  assert.equal(result, 0); assert.match(output, /thread1/); assert.match(output, /active/); assert.ok(output.includes(f.cwd));
});

test('cx forwards argument boundaries and terminal stdio and propagates exit status', async t => {
  const f = fixture(t); let invocation;
  const result = await run(['-n'], { ...f.options, spawn: (command, args, options) => { invocation = { command, args, options }; return { status: 7 }; } });
  assert.equal(result, 7); assert.equal(invocation.command, 'codex');
  assert.equal(invocation.options.stdio, 'inherit'); assert.equal(invocation.options.cwd, f.cwd);
  assert.equal(invocation.args[3], f.cwd);
});

test('cx passes configured CODEX_HOME to the TUI, with process environment taking priority', async t => {
  const f = fixture(t); const customHome = path.join(f.home, 'custom-codex');
  fs.appendFileSync(path.join(f.home, 'env'), `CODEX_HOME=${customHome}\n`);
  let childEnv;
  const options = { ...f.options, spawn: (_, __, config) => { childEnv = config.env; return { status: 0 }; } };
  await run(['-n'], options); assert.equal(childEnv.CODEX_HOME, customHome);
  options.env.CODEX_HOME = '/tmp/explicit-codex-home';
  await run(['-n'], options); assert.equal(childEnv.CODEX_HOME, '/tmp/explicit-codex-home');
});

test('installed CLI talks to the shared daemon and launches the TUI with the exact thread ID', async t => {
  const http = require('node:http');
  const { once } = require('node:events');
  const { spawn } = require('node:child_process');
  const { WebSocketServer } = require('ws');
  const f = fixture(t); const server = http.createServer();
  const wss = new WebSocketServer({ server }); const messages = [];
  wss.on('connection', ws => ws.on('message', raw => {
    const m = JSON.parse(raw); messages.push(m);
    if (m.id === undefined) return;
    const result = m.method === 'thread/list' ? { data: [{ id: 'shared-thread', cwd: f.cwd, updatedAt: 1 }] }
      : m.method === 'thread/loaded/list' ? { data: ['shared-thread'] } : {};
    ws.send(JSON.stringify({ id: m.id, result }));
  }));
  server.listen(f.socketPath); await once(server, 'listening');
  t.after(async () => { for (const ws of wss.clients) ws.terminate(); await new Promise(r => wss.close(r)); await new Promise(r => server.close(r)); });
  const fakeBin = path.join(f.home, 'bin'); fs.mkdirSync(fakeBin);
  fs.writeFileSync(path.join(fakeBin, 'codex'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));\n', { mode: 0o755 });
  const command = spawn(process.execPath, [path.resolve(__dirname, '../bin/cx'), 'proj'], {
    cwd: f.cwd, env: { ...process.env, ...f.options.env, PATH: `${fakeBin}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', errors = ''; command.stdout.on('data', b => output += b); command.stderr.on('data', b => errors += b);
  const [code] = await once(command, 'close'); assert.equal(code, 0, errors);
  assert.deepEqual(JSON.parse(output.trim()), ['--remote', `unix://${f.socketPath}`, '-C', f.cwd, 'resume', 'shared-thread']);
  assert.ok(messages.some(m => m.method === 'initialize'));
  assert.equal(messages.some(m => ['thread/start', 'thread/resume', 'turn/start', 'turn/steer'].includes(m.method)), false);
});
