const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../public/js/codex-state.js');
function storage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
}
test('drafts survive reopening, stay separate per thread, and clear after sending', async () => {
  const { createCodexState } = await load(); const disk = storage();
  const first = createCodexState(disk);
  first.saveDraft('one', { text: 'Не потерять', attachments: [{ name: 'photo.png', path: '/tmp/uploads/photo.png', type: 'image/png' }] });
  first.saveDraft('two', { text: 'Другой проект', attachments: [] });
  const reopened = createCodexState(disk);
  assert.equal(reopened.draft('one').text, 'Не потерять');
  assert.equal(reopened.draft('one').attachments[0].name, 'photo.png');
  reopened.saveDraft('one', { text: '', attachments: [] });
  assert.deepEqual(createCodexState(disk).draft('one'), { text: '', attachments: [] });
  assert.equal(reopened.draft('two').text, 'Другой проект');
});
test('unavailable or corrupted browser storage does not block drafts and pins', async () => {
  const { createCodexState } = await load();
  const state = createCodexState({ getItem() { throw Error('blocked'); }, setItem() { throw Error('full'); }, removeItem() { throw Error('blocked'); } });
  state.saveDraft('one', { text: 'still here', attachments: [] });
  assert.equal(state.draft('one').text, 'still here');
  state.togglePin('one'); assert.deepEqual(state.pins(), ['one']);
  state.togglePin('one'); assert.deepEqual(state.pins(), []);
  const broken = createCodexState({ getItem: () => '{bad json' });
  assert.deepEqual(broken.draft('one'), { text: '', attachments: [] });
});
test('pins and list preferences survive reopening', async () => {
  const { createCodexState } = await load(); const disk = storage(); const state = createCodexState(disk);
  state.togglePin('two'); state.savePreferences({ query: 'app', filter: 'waiting' });
  const next = createCodexState(disk);
  assert.deepEqual(next.pins(), ['two']);
  assert.deepEqual(next.preferences(), { query: 'app', filter: 'waiting' });
});
test('reopened views observe late send and upload completion and share pending operations', async () => {
  const { createCodexState } = await load(); const state = createCodexState(storage());
  let updates=0; const unsubscribe=state.subscribe('one',()=>updates++);
  state.setBusy('one','sending',true);
  assert.equal(state.busy('one').sending,true);
  state.saveDraft('one',{text:'',attachments:[]});
  state.setBusy('one','sending',false);
  assert.equal(state.busy('one').sending,false); assert.equal(updates,3);
  state.saveDraft('two',{text:'other',attachments:[]}); assert.equal(updates,3);
  unsubscribe(); state.saveDraft('one',{text:'new',attachments:[]}); assert.equal(updates,3);
});
