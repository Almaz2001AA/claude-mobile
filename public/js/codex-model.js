export function statusText(thread, requests = []) {
  if (requests.length || thread?.status?.activeFlags?.some((f) => f === 'waitingOnApproval' || f === 'waitingOnUserInput')) return '◐ Ждёт вашего ответа';
  if (thread?.status?.type === 'active') return '● Работает…';
  if (thread?.status?.type === 'notLoaded') return '○ Разговор сохранён';
  return '○ Свободен';
}

export function activityText(thread, requests = [], items = []) {
  const status = statusText(thread, requests);
  if (!status.startsWith('●')) return status;
  const tool = items.findLast(item => item.kind === 'tool' && item.status === 'inProgress');
  if (!tool) return status;
  const command = tool.input?.command;
  return `● ${command ? `Выполняет: ${command.split('\n')[0].slice(0, 100)}` : tool.summary || tool.name || 'Работает…'}`;
}

export function filterThreads(threads, { query = '', filter = 'all', pins = [] } = {}) {
  const needle = query.trim().toLocaleLowerCase();
  return threads.filter(thread => {
    const status = statusText(thread);
    return (!needle || [thread.name, thread.preview, thread.cwd].some(value => String(value || '').toLocaleLowerCase().includes(needle))) &&
      (filter === 'all' || (filter === 'working' && status.startsWith('●')) || (filter === 'waiting' && status.startsWith('◐')));
  }).sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
    (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

export function latestThread(threads, cwd) {
  const folder = value => String(value || '').replace(/\/+$/, '') || '/';
  return filterThreads(threads).find(thread => thread.cwd && folder(thread.cwd) === folder(cwd) && thread.canAcceptDirectInput !== false) || null;
}

export function changedFiles(items = []) {
  const files = new Map();
  for (const item of items) {
    if (item.result?.isError || (item.status && item.status !== 'completed')) continue;
    for (const change of item.input?.changes || []) {
    if (typeof change.path !== 'string' || !change.path) continue;
    const kind = typeof change.kind === 'string' ? change.kind : change.kind?.type;
    const moved = change.kind?.move_path || change.kind?.movePath;
    if (typeof moved === 'string' && moved) files.delete(change.path);
    const target = typeof moved === 'string' && moved ? moved : change.path;
    files.set(target, { path: target, deleted: kind === 'delete' });
    }
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export function approvalChoices(request) {
  if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(request.method)) {
    const choices = [
      { label: 'Разрешить один раз', result: { decision: 'accept' } },
      { label: 'Разрешить для этой сессии', result: { decision: 'acceptForSession' } },
      { label: 'Отказать', result: { decision: 'decline' } },
      { label: 'Остановить работу', result: { decision: 'cancel' } },
    ];
    const params = request.params || {};
    if (request.method === 'item/commandExecution/requestApproval') {
      if (Array.isArray(params.proposedExecpolicyAmendment)) choices.push({ label: 'Разрешить и запомнить команду', result: { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: params.proposedExecpolicyAmendment } } } });
      for (const amendment of params.proposedNetworkPolicyAmendments || []) choices.push({ label: 'Применить правило сети', result: { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } } } });
    }
    return Array.isArray(params.availableDecisions)
      ? choices.filter(choice => params.availableDecisions.some(decision => JSON.stringify(decision) === JSON.stringify(choice.result.decision)))
      : choices;
  }
  if (request.method === 'item/permissions/requestApproval') {
    return [
      { label: 'Разрешить на время этой работы', result: { permissions: request.params.permissions, scope: 'turn' } },
      { label: 'Разрешить для этой сессии', result: { permissions: request.params.permissions, scope: 'session' } },
      { label: 'Отказать', result: { permissions: {}, scope: 'turn' } },
    ];
  }
  return [];
}

export function formContent(fields) {
  const content = {};
  for (const [key, { input, field }] of fields) {
    if (input.value === '') continue;
    content[key] = field.type === 'boolean' ? input.value === 'true'
      : ['integer', 'number'].includes(field.type) ? Number(input.value) : input.value;
  }
  return content;
}
