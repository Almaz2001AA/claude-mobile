import { h, toast } from '../ui.js';
import { api } from '../api.js';
import { connectWs } from '../ws.js';
import { getEndpoint } from '../push.js';
import { renderMarkdown, outputView, diffView, copy } from '../rich.js';
import { parseUnified, lineDiff } from '../diff.js';
import { approvalChoices, activityText, formContent } from '../codex-model.js';
import { codexState } from '../codex-state.js';
import { keyedList } from '../keyed-list.js';
import { codexHeader, downloadLink } from './files.js';
import { t } from '../i18n.js';

// A Codex file change as the same coloured diff card Claude's edits get: `diff` is a unified
// diff for edits, or the plain new content for a freshly added file.
function changeView(change) {
  const diff = change.diff || '';
  return diffView(parseUnified(diff) || lineDiff('', diff), change.path || '');
}

export function renderCodex(root, { id }) {
  const base = `/api/codex/threads/${encodeURIComponent(id)}`;
  let snapshot = null;
  let stopped = false;
  let endpoint = null;
  let connected = false;
  let { sending, uploading, uploadStatus = '' } = codexState.busy(id);
  const draft = codexState.draft(id);
  let attachments = draft.attachments;
  let firstRender = true;
  let unread = false;
  const expanded = new Set();
  const title = h('h1', {}, 'Codex');
  const status = h('div', { class: 'status-line' }, t('Подключаемся к Codex…'));
  const offline = h('div', { class: 'offline', hidden: true });
  const messages = h('div', { class: 'messages' });
  const jumpButton = h('button', { class: 'jump-latest', hidden: true, onclick: () => {
    messages.scrollTop = messages.scrollHeight; unread = false; updateJump();
  } }, t('↓ В конец'));
  messages.addEventListener('scroll', updateJump, { passive: true });
  const requests = h('div', { class: 'permission codex-requests', hidden: true });
  const files = h('div', { class: 'quick-chips' });
  const textarea = h('textarea', { rows: '1', placeholder: t('Сообщение Codex…'), 'aria-label': t('Сообщение Codex'), oninput: () => { grow(); saveDraft(); } });
  textarea.value = draft.text;
  const sendButton = h('button', { class: 'icon-btn', 'aria-label': t('Отправить'), onclick: send, disabled: true }, '➤');
  const stopButton = h('button', { class: 'danger', onclick: interrupt, disabled: true }, t('Стоп'));
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: upload });
  const attachButton = h('button', { class: 'icon-btn', 'aria-label': t('Прикрепить файл'), onclick: () => fileInput.click(), disabled: true }, '📎');
  root.append(h('div', { class: 'screen' },
    codexHeader(id, 'chat', title),
    status, offline, h('div', { class: 'codex-feed' }, messages, jumpButton), requests,
    h('div', { class: 'composer' }, files,
      h('div', { class: 'composer-row' }, attachButton, textarea, sendButton),
      h('div', { class: 'composer-row keys' }, stopButton), fileInput)));
  renderFiles(); grow();
  const reconcile = keyedList(messages, itemView);
  const reconcileRequests = keyedList(requests, entry => requestCard(entry.request));
  const unsubscribeDraft = codexState.subscribe(id, () => {
    const next = codexState.draft(id);
    if (textarea.value !== next.text) { textarea.value = next.text; grow(); }
    attachments = next.attachments;
    ({ sending, uploading, uploadStatus = '' } = codexState.busy(id));
    renderFiles(); controls();
  });

  function saveDraft() { codexState.saveDraft(id, { text: textarea.value, attachments }); }
  function nearBottom() { return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80; }
  function updateJump() {
    const bottom = nearBottom();
    if (bottom) unread = false;
    jumpButton.hidden = bottom;
    jumpButton.textContent = unread ? t('↓ Новые сообщения') : t('↓ В конец');
  }

  function grow() {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }
  function itemView(item) {
    if (item.kind === 'empty') return h('p', { class: 'empty' }, t('Отправьте сообщение, чтобы начать разговор.'));
    if (item.kind === 'diff') return h('details', { class: 'tool', ontoggle: (event) => {
      if (event.currentTarget.open) expanded.add(item.id); else expanded.delete(item.id);
    }, open: expanded.has(item.id) }, h('summary', { class: 'tool-head' }, t('Изменения файлов')), h('div', { class: 'tool-body' }, outputView(item.text)));
    if (item.kind === 'user') return h('div', { class: 'bubble user' }, item.text);
    if (item.kind === 'notice') return h('div', { class: `notice${item.isError ? ' error' : ''}` }, item.text);
    if (item.kind === 'assistant') return h('div', { class: 'bubble assistant md' }, renderMarkdown(item.text || ''),
      h('button', { class: 'copy-answer', onclick: () => copy(item.text || '') }, t('Копировать ответ')));
    const open = expanded.has(item.id);
    const body = [];
    if (item.image) body.push(h('img', { class: 'codex-image', src: `${base}/image?item=${encodeURIComponent(item.id)}`, alt: item.input?.prompt || '', loading: 'lazy' }));
    if (item.input?.prompt) body.push(h('p', { class: 'file-meta' }, item.input.prompt));
    else if (item.input?.command) body.push(h('pre', {}, `$ ${item.input.command}`));
    else if (item.input?.changes?.length) {
      for (const change of item.input.changes) {
        if (change.path) body.push(downloadLink(base, change.path, t('⬇ Скачать {name}', { name: change.path.split('/').pop() }), 'tool-download'));
        body.push(changeView(change));
      }
    } else if (item.input) body.push(h('pre', {}, JSON.stringify(item.input, null, 2)));
    // A file change's output just repeats the diff shown above.
    if (item.result?.text && !item.input?.changes?.length) body.push(h('div', { class: `tool-output${item.result.isError ? ' error' : ''}` }, outputView(item.result.text)));
    return h('div', { class: 'tool' }, h('button', { class: 'tool-head', onclick: () => {
      if (open) expanded.delete(item.id); else expanded.add(item.id);
      renderMessages(item.id);
    } }, `${open ? '▾' : '▸'} ${item.summary || item.name || t('Инструмент')}${item.status === 'inProgress' || !item.result ? ' …' : item.result.isError ? ' ✗' : ' ✓'}`), open ? h('div', { class: 'tool-body' }, body) : null);
  }
  function renderMessages(toggledId) {
    const follow = firstRender || nearBottom();
    const previousTop = messages.scrollTop;
    const items = snapshot.items?.length ? snapshot.items.map(item => ({ ...item, expanded: expanded.has(item.id) })) : [{ id: '$empty', kind: 'empty' }];
    if (snapshot.diff) items.push({ id: '$diff', kind: 'diff', text: snapshot.diff });
    const changed = reconcile(items);
    firstRender = false;
    if (follow) messages.scrollTop = messages.scrollHeight;
    else { messages.scrollTop = previousTop; if (changed && !toggledId) unread = true; }
    updateJump();
  }
  async function answer(request, result, card) {
    if (!connected || snapshot?.controllable === false || card.dataset.answering) return;
    card.dataset.answering = 'true';
    const buttons = [...card.querySelectorAll('button')];
    buttons.forEach((button) => { button.disabled = true; });
    try { await api('POST', `${base}/answer`, { requestId: request.id, result }); }
    catch (err) { if (!stopped) { delete card.dataset.answering; toast(err.message); buttons.forEach((button) => { button.disabled = false; }); } }
  }
  function requestCard(request) {
    const p = request.params || {};
    const card = h('div', { class: 'tool' },
      h('div', { class: 'permission-title' }, p.reason || p.message || t('Codex ждёт вашего ответа')));
    const choices = approvalChoices(request);
    if (choices.length) {
      const details = p.networkApprovalContext || p.command || p.permissions || p.grantRoot || request.method;
      if (request.method === 'item/fileChange/requestApproval') {
        const item = snapshot?.items?.find((item) => item.id === p.itemId);
        for (const change of item?.input?.changes || []) card.append(changeView(change));
      }
      card.append(h('pre', {}, typeof details === 'string' ? details : JSON.stringify(details, null, 2)),
        h('div', { class: 'permission-options' }, choices.map((choice, i) => h('button', { class: i === 0 ? 'primary' : '', onclick: () => answer(request, choice.result, card) }, choice.label))));
    } else if (request.method === 'item/tool/requestUserInput') {
      const values = new Map();
      const form = h('form', { onsubmit: (e) => {
        e.preventDefault();
        const answers = Object.fromEntries([...values].map(([key, input]) => [key, { answers: [input.value] }]));
        answer(request, { answers }, card);
      } });
      for (const question of p.questions || []) {
        const input = h('input', { type: question.isSecret ? 'password' : 'text', required: true, autocomplete: 'off' });
        values.set(question.id, input);
        form.append(h('label', {}, question.question, input));
        if (question.options?.length) form.append(h('div', { class: 'permission-options' }, question.options.map((option) => h('button', { type: 'button', onclick: () => { input.value = option.label; } }, `${option.label}${option.description ? ` — ${option.description}` : ''}`))));
      }
      form.append(h('button', { type: 'submit', class: 'primary' }, t('Ответить')));
      card.append(form);
    } else if (request.method === 'mcpServer/elicitation/request') {
      const schema = p.requestedSchema;
      if (p.mode === 'url' && /^https?:\/\//i.test(p.url || '')) card.append(h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, t('Открыть страницу подтверждения')));
      const fields = new Map();
      const supported = schema?.type === 'object' && Object.values(schema.properties || {}).every((field) => ['string', 'number', 'integer', 'boolean'].includes(field.type));
      if (supported) {
        const form = h('form', { onsubmit: (e) => {
          e.preventDefault();
          answer(request, { action: 'accept', content: formContent(fields) }, card);
        } });
        for (const [key, field] of Object.entries(schema.properties || {})) {
          const input = field.type === 'boolean' ? h('select', {}, h('option', { value: '' }, t('Выберите…')), (field.enum || [true, false]).map((value) => h('option', { value: String(value) }, value ? t('Да') : t('Нет')))) : field.enum ? h('select', {}, h('option', { value: '' }, t('Выберите…')), field.enum.map((value) => h('option', { value }, value))) : h('input', { type: field.type === 'boolean' ? 'checkbox' : ['integer', 'number'].includes(field.type) ? 'number' : 'text', step: field.type === 'integer' ? '1' : 'any' });
          input.required = (schema.required || []).includes(key);
          fields.set(key, { input, field });
          form.append(h('label', {}, field.title || key, input));
        }
        form.append(h('button', { class: 'primary', type: 'submit' }, t('Подтвердить')));
        card.append(form);
      } else card.append(h('p', {}, p.mode === 'url' ? t('После подтверждения на странице нажмите «Готово».') : t('Эту форму нужно заполнить на компьютере.')));
      card.append(h('div', { class: 'permission-options' },
        p.mode === 'url' ? h('button', { onclick: () => answer(request, { action: 'accept', content: null }, card) }, t('Готово')) : null,
        h('button', { onclick: () => answer(request, { action: 'decline', content: null }, card) }, t('Отказать'))));
    } else card.append(h('p', {}, t('Этот запрос нужно обработать на компьютере.')), h('pre', {}, request.method));
    return card;
  }
  function controls() {
    const allowed = connected && snapshot && snapshot.controllable !== false;
    sendButton.disabled = !allowed || sending || uploading;
    const active = snapshot?.thread?.status?.type === 'active';
    sendButton.setAttribute('aria-label', active ? t('Уточнить текущую задачу') : t('Отправить'));
    sendButton.title = active ? t('Уточнить текущую задачу') : t('Отправить');
    textarea.placeholder = active ? t('Уточнить текущую задачу…') : t('Сообщение Codex…');
    attachButton.disabled = !allowed || uploading || sending;
    stopButton.disabled = !allowed || snapshot.thread?.status?.type !== 'active';
    for (const button of requests.querySelectorAll('button')) button.disabled = !allowed || Boolean(button.closest('.tool')?.dataset.answering);
  }
  function apply(next) {
    snapshot = next;
    connected = true;
    offline.hidden = !next.error;
    offline.textContent = next.error || '';
    // Like a Claude session's header: just the name; the Codex badge sits next to it.
    title.replaceChildren(next.thread?.name || next.thread?.cwd?.split('/').pop() || 'Codex', ' ', h('span', { class: 'badge' }, 'Codex'));
    status.textContent = activityText(next.thread, next.requests, next.items);
    if (next.controllable === false) status.textContent = t('Управление этим активным разговором недоступно через подключённый сервер');
    renderMessages();
    const cards = (next.requests || []).map((request) => {
      const changes = request.method === 'item/fileChange/requestApproval'
        ? next.items?.find(item => item.id === request.params?.itemId)?.input?.changes || [] : [];
      return { id: `${typeof request.id}:${request.id}`, request, changes };
    });
    reconcileRequests(cards);
    requests.hidden = cards.length === 0;
    controls();
  }
  async function send() {
    if (sending || uploading || !connected || snapshot?.controllable === false || (!textarea.value.trim() && !attachments.length)) return;
    const submittedText = textarea.value;
    const submittedFiles = [...attachments];
    codexState.setBusy(id, 'sending', true);
    try {
      await api('POST', `${base}/input`, { text: submittedText, attachments: submittedFiles.map((file) => file.path) });
      // Also clear the submitted draft if navigation happened while awaiting the server.
      const current = stopped ? codexState.draft(id) : { text: textarea.value, attachments };
      const remaining = current.attachments.filter(file => !submittedFiles.some(sent => sent.path === file.path));
      const text = current.text === submittedText ? '' : current.text;
      codexState.saveDraft(id, { text, attachments: remaining });
      if (!stopped) { textarea.value = text; attachments = remaining; renderFiles(); grow(); }
    } catch (err) { if (!stopped) toast(err.message); }
    finally { codexState.setBusy(id, 'sending', false); }
  }
  async function interrupt() {
    try { await api('POST', `${base}/stop`, {}); }
    catch (err) { if (!stopped) toast(err.message); }
  }
  function renderFiles() {
    files.replaceChildren(...attachments.map((file) => h('button', { class: 'chip attachment', 'aria-label': t('Убрать {name}', { name: file.name }), onclick: () => {
      attachments = attachments.filter(f => f !== file); saveDraft(); renderFiles();
    } }, file.type?.startsWith('image/') ? h('img', { src: `${base}/download?path=${encodeURIComponent(file.path)}`, alt: '', loading: 'lazy' }) : null, `${file.name} ×`)),
    ...(uploadStatus ? [h('span', { class: 'upload-status', role: 'status' }, uploadStatus)] : []));
  }
  async function upload() {
    const selected = [...fileInput.files]; fileInput.value = '';
    if (!selected.length || uploading || sending) return;
    if (selected.length + attachments.length > 10) { toast('Можно прикрепить до 10 файлов к одному сообщению'); return; }
    codexState.setBusy(id, 'uploading', true);
    try {
      for (const [index, file] of selected.entries()) {
        codexState.setBusy(id, 'uploadStatus', t('Загрузка {i} из {n}: {name}', { i: index + 1, n: selected.length, name: file.name }));
        const uploaded = await api('POST', `${base}/upload?filename=${encodeURIComponent(file.name)}`, file);
        const attachment = { ...uploaded, name: file.name, type: file.type };
        const current = codexState.draft(id);
        if (current.attachments.length < 10) codexState.saveDraft(id, { ...current, attachments: [...current.attachments, attachment] });
      }
    } catch (err) { toast(err.message); }
    finally { codexState.setBusy(id, 'uploadStatus', ''); codexState.setBusy(id, 'uploading', false); }
  }
  const socket = connectWs(`/ws/codex/${encodeURIComponent(id)}`, {
    onMessage(raw) {
      const msg = JSON.parse(raw);
      if (msg.type === 'snapshot') apply(msg);
      else if (msg.type === 'error' || msg.type === 'offline') { offline.hidden = false; offline.textContent = msg.error; connected = false; controls(); }
    },
    onStatus(state) {
      if (state === 'offline') { offline.hidden = false; offline.textContent = t('Нет связи. Подключаемся…'); connected = false; controls(); }
      if (state === 'open') getEndpoint().then((value) => { if (!stopped) { endpoint = value; visibility(); } });
      if (state === 'gone') location.hash = '#/';
    },
  });
  function visibility() { socket.send({ type: 'visibility', visible: document.visibilityState === 'visible', endpoint }); }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', visibility);
  // Read-only error reporting complements the websocket's retry behavior when the daemon is absent.
  api('GET', base).catch((err) => { if (!stopped) { offline.hidden = false; offline.textContent = err.message; } });
  return () => { stopped = true; unsubscribeDraft(); socket.close(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', visibility); };
}
