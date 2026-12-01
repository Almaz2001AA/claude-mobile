const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { listDir, recentFiles, sendDownload, contentDisposition } = require('../src/files');
const { tmpDir } = require('./helpers');

function setup() {
  const dir = tmpDir();
  const root = path.join(dir, 'project');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'old.txt'), 'old');
  fs.utimesSync(path.join(root, 'src', 'old.txt'), new Date(1000), new Date(1000));
  fs.writeFileSync(path.join(root, 'отчёт.pdf'), 'pdf-bytes');
  fs.writeFileSync(path.join(root, 'node_modules', 'x', 'index.js'), 'skip me');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside');
  fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(root, 'link-out'));
  return { dir, root };
}

// Runs sendDownload behind a tiny HTTP server and returns { status, headers, body }.
async function download(root, rel) {
  const server = http.createServer(async (req, res) => {
    try {
      await sendDownload(res, root, rel);
    } catch (err) {
      res.writeHead(err.status || 500);
      res.end(err.message);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
    return { status: res.status, headers: res.headers, body: await res.text() };
  } finally {
    server.close();
  }
}

test('listDir lists folders first and refuses paths outside the session folder', async () => {
  const { root } = setup();
  const top = await listDir(root, '');
  assert.equal(top.path, '');
  assert.deepEqual(top.entries.map((e) => [e.name, e.dir]).slice(0, 2), [['node_modules', true], ['src', true]]);
  assert.ok(top.entries.some((e) => e.name === 'отчёт.pdf' && e.size === 9));
  assert.equal((await listDir(root, 'src')).path, 'src');
  await assert.rejects(listDir(root, '..'), { status: 403 });
  await assert.rejects(listDir(root, '/etc'), { status: 403 });
  await assert.rejects(listDir(root, 'nope'), { status: 404 });
});

test('recentFiles returns newest first and skips node_modules', async () => {
  const { root } = setup();
  const files = await recentFiles(root);
  const names = files.map((f) => f.path);
  assert.ok(!names.some((n) => n.startsWith('node_modules')));
  assert.equal(names[names.length - 1], path.join('src', 'old.txt'));
  assert.ok(names.includes('отчёт.pdf'));
});

test('sendDownload streams files inside the folder, by relative or absolute path', async () => {
  const { root } = setup();
  const rel = await download(root, 'отчёт.pdf');
  assert.equal(rel.status, 200);
  assert.equal(rel.body, 'pdf-bytes');
  assert.match(rel.headers.get('content-disposition'), /^attachment; .*filename\*=UTF-8''%D0%BE%D1%82%D1%87%D1%91%D1%82\.pdf$/);
  assert.equal((await download(root, path.join(root, 'src', 'old.txt'))).body, 'old');
});

test('sendDownload refuses traversal, outside absolute paths, symlinks out and folders', async () => {
  const { dir, root } = setup();
  assert.equal((await download(root, '../secret.txt')).status, 403);
  assert.equal((await download(root, path.join(dir, 'secret.txt'))).status, 403);
  assert.equal((await download(root, 'link-out')).status, 403);
  assert.equal((await download(root, 'src')).status, 400);
  assert.equal((await download(root, 'missing.txt')).status, 404);
});

test('contentDisposition keeps a quote-safe ASCII fallback', () => {
  assert.equal(contentDisposition('a"b.txt'), `attachment; filename="a_b.txt"; filename*=UTF-8''a%22b.txt`);
});
