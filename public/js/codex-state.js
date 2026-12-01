// Device-local convenience data. Storage denial/quota errors must never break chat.
export function createCodexState(storage) {
  const memory = new Map();
  const listeners = new Map();
  const operations = new Map();
  const notify = id => { for (const listener of listeners.get(id) || []) listener(); };
  function read(key, fallback) {
    if (memory.has(key)) return memory.get(key);
    try {
      const raw = storage?.getItem(`cm-codex:${key}`);
      if (raw != null) return JSON.parse(raw);
    } catch {}
    return memory.get(key) ?? fallback;
  }
  function write(key, value, empty = false) {
    memory.set(key, value);
    try {
      if (empty) storage?.removeItem(`cm-codex:${key}`);
      else storage?.setItem(`cm-codex:${key}`, JSON.stringify(value));
    } catch {}
  }
  return {
    draft(id) {
      const value = read(`draft:${id}`, {});
      return {
        text: typeof value?.text === 'string' ? value.text : '',
        attachments: Array.isArray(value?.attachments) ? value.attachments.filter(f => f && typeof f.path === 'string' && typeof f.name === 'string').slice(0, 10) : [],
      };
    },
    saveDraft(id, value) { write(`draft:${id}`, value, !value.text && !value.attachments.length); notify(id); },
    busy(id) { return { sending: false, uploading: false, ...operations.get(id) }; },
    setBusy(id, kind, value) { operations.set(id, { ...this.busy(id), [kind]: value }); notify(id); },
    subscribe(id, listener) {
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id).add(listener);
      return () => { listeners.get(id)?.delete(listener); if (!listeners.get(id)?.size) listeners.delete(id); };
    },
    pins() { const value = read('pins', []); return Array.isArray(value) ? value.filter(id => typeof id === 'string') : []; },
    togglePin(id) {
      const pins = this.pins();
      write('pins', pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id]);
    },
    preferences() {
      const value = read('preferences', {});
      return { query: typeof value?.query === 'string' ? value.query : '', filter: ['all', 'working', 'waiting'].includes(value?.filter) ? value.filter : 'all' };
    },
    savePreferences(value) { write('preferences', value); },
  };
}
let storage;
try { storage = globalThis.localStorage; } catch {}
export const codexState = createCodexState(storage);
