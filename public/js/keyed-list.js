// Reconcile keyed children without touching unchanged DOM (selection, details, scroll).
export function keyedList(parent, createNode) {
  const records = new Map();
  return (items) => {
    let changed = false;
    const ids = new Set(items.map(item => item.id));
    for (const [id, record] of records) {
      if (!ids.has(id)) { record.node.remove(); records.delete(id); changed = true; }
    }
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const signature = JSON.stringify(item);
      let record = records.get(item.id);
      if (!record || record.signature !== signature) {
        const node = createNode(item);
        record?.node.remove();
        record = { node, signature }; records.set(item.id, record); changed = true;
      }
      const before = parent.childNodes[index] || null;
      if (before !== record.node) { parent.insertBefore(record.node, before); changed = true; }
    }
    return changed;
  };
}
