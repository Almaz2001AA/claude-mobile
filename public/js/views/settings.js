import { h, toast } from '../ui.js';
import { api } from '../api.js';
import { pushSupported, isStandalone, getSubscription, enablePush, disablePush, updatePrefs, loadPrefs } from '../push.js';
import { t, getLang, setLang } from '../i18n.js';
import { getTheme, setTheme } from '../theme.js';

export function renderSettings(root) {
  const prefs = loadPrefs();
  const langRow = h('div', { class: 'lang-row' },
    h('button', { class: getLang() === 'ru' ? 'active' : '', onclick: () => setLang('ru') }, 'Русский'),
    h('button', { class: getLang() === 'en' ? 'active' : '', onclick: () => setLang('en') }, 'English'));
  const themeModes = [['auto', t('Авто')], ['light', t('Светлая')], ['dark', t('Тёмная')]];
  const themeButtons = themeModes.map(([mode, label]) => h('button', { onclick: () => { setTheme(mode); markTheme(); } }, label));
  const themeRow = h('div', { class: 'lang-row' }, ...themeButtons);
  function markTheme() { const cur = getTheme(); themeButtons.forEach((b, i) => { b.className = themeModes[i][0] === cur ? 'active' : ''; }); }
  markTheme();
  const state = h('p', { class: 'hint' });
  const stopBox = h('input', { type: 'checkbox' });
  const permissionBox = h('input', { type: 'checkbox' });
  stopBox.checked = prefs.stop;
  permissionBox.checked = prefs.permission;
  const currentPrefs = () => ({ stop: stopBox.checked, permission: permissionBox.checked });

  const enableBtn = h('button', {
    class: 'primary wide',
    onclick: async () => {
      try {
        await enablePush(currentPrefs());
        toast('Уведомления включены');
      } catch (err) {
        toast(err.message);
      }
      refreshState();
    },
  }, t('Включить уведомления'));

  const disableBtn = h('button', {
    class: 'wide',
    onclick: async () => {
      try {
        await disablePush();
      } catch (err) {
        toast(err.message);
      }
      refreshState();
    },
  }, t('Выключить уведомления'));

  const onPrefChange = () => updatePrefs(currentPrefs()).catch((err) => toast(err.message));
  stopBox.addEventListener('change', onPrefChange);
  permissionBox.addEventListener('change', onPrefChange);

  const quickList = h('div', { class: 'item-list' });
  const quickLabelInput = h('input', { placeholder: t('Название'), maxlength: '20' });
  const quickTextInput = h('input', { placeholder: t('Текст') });

  async function loadQuick() {
    try {
      renderQuick(await api('GET', '/api/quick'));
    } catch (err) {
      toast(err.message);
    }
  }

  function renderQuick(items) {
    quickList.replaceChildren(...(items.length ? items.map((item, index) => h('div', { class: 'item-row' },
      h('div', { class: 'item-info' },
        h('div', { class: 'item-label' }, item.label),
        h('div', { class: 'item-text' }, item.text)),
      h('button', { class: 'danger', onclick: () => deleteQuick(items, index) }, t('Удалить')))) : [h('p', { class: 'hint' }, t('Нет быстрых кнопок'))]));
  }

  async function saveQuick(items) {
    try {
      renderQuick(await api('PUT', '/api/quick', { items }));
    } catch (err) {
      toast(err.message);
    }
  }

  function deleteQuick(items, index) {
    saveQuick(items.filter((_, i) => i !== index));
  }

  async function addQuickCmd() {
    const label = quickLabelInput.value.trim();
    const text = quickTextInput.value;
    if (!label || !text) return;
    try {
      const items = await api('GET', '/api/quick');
      renderQuick(await api('PUT', '/api/quick', { items: [...items, { label, text }] }));
      quickLabelInput.value = '';
      quickTextInput.value = '';
    } catch (err) {
      toast(err.message);
    }
  }

  async function resetQuick() {
    try {
      renderQuick(await api('PUT', '/api/quick', { reset: true }));
    } catch (err) {
      toast(err.message);
    }
  }

  const favList = h('div', { class: 'item-list' });

  async function loadFavorites() {
    try {
      renderFavorites(await api('GET', '/api/favorites'));
    } catch (err) {
      toast(err.message);
    }
  }

  function renderFavorites(items) {
    favList.replaceChildren(...(items.length ? items.map((fav) => h('div', { class: 'item-row' },
      h('div', { class: 'item-info' },
        h('div', { class: 'item-label' }, fav.name),
        h('div', { class: 'item-text' }, fav.cwd)),
      h('button', { class: 'danger', onclick: () => deleteFavorite(items, fav.name) }, t('Удалить')))) : [h('p', { class: 'hint' }, t('Нет избранных папок'))]));
  }

  async function deleteFavorite(items, name) {
    try {
      renderFavorites(await api('PUT', '/api/favorites', { items: items.filter((f) => f.name !== name) }));
    } catch (err) {
      toast(err.message);
    }
  }

  const TG_DELAYS = [[0, 'Выключено'], [5, 'Через 5 минут'], [10, 'Через 10 минут'], [30, 'Через 30 минут']];
  const tgHint = h('p', { class: 'hint left' });
  const tgSelect = h('select', {
    onchange: async () => {
      try {
        renderTelegram(await api('PUT', '/api/telegram', { delayMinutes: Number(tgSelect.value) }));
        toast('Сохранено');
      } catch (err) {
        toast(err.message);
      }
    },
  }, TG_DELAYS.map(([value, label]) => h('option', { value: String(value) }, t(label))));
  const tgTestBtn = h('button', {
    class: 'wide',
    onclick: async () => {
      try {
        await api('POST', '/api/telegram/test');
        toast('Отправлено — проверьте Telegram');
      } catch (err) {
        toast(err.message);
      }
    },
  }, t('Отправить проверочное сообщение'));
  const tgSection = h('div', { hidden: true },
    h('h2', {}, t('Дублировать в Telegram')),
    tgHint,
    tgSelect,
    tgTestBtn);

  function renderTelegram(tg) {
    tgSection.hidden = !tg.available;
    if (!tg.available) return;
    tgSelect.value = String(tg.delayMinutes);
    tgSelect.disabled = !tg.configured;
    tgTestBtn.hidden = !tg.configured;
    tgHint.textContent = tg.configured
      ? t('Если вы не ответили Claude и не открыли чат сессии, уведомление придёт ещё и в Telegram (без текста ответа).')
      : t('Telegram-бот Claude Code не настроен на сервере.');
  }

  async function loadTelegram() {
    try {
      renderTelegram(await api('GET', '/api/telegram'));
    } catch (err) {
      toast(err.message);
    }
  }

  async function refreshState() {
    if (!pushSupported()) {
      state.textContent = isStandalone()
        ? t('Это устройство не поддерживает уведомления (нужна iOS 16.4 или новее).')
        : t('Чтобы включить уведомления, откройте сайт в Safari → «Поделиться» → «На экран Домой» и запустите приложение с экрана Домой.');
      enableBtn.hidden = true;
      disableBtn.hidden = true;
      return;
    }
    const sub = await getSubscription().catch(() => null);
    state.textContent = sub ? t('Уведомления включены на этом устройстве.') : t('Уведомления выключены.');
    enableBtn.hidden = Boolean(sub);
    disableBtn.hidden = !sub;
  }

  root.append(h('div', { class: 'screen' },
    h('header', { class: 'bar' },
      h('a', { href: '#/', class: 'icon-btn', 'aria-label': t('Назад') }, '‹'),
      h('h1', {}, t('Настройки'))),
    h('div', { class: 'scroll settings' },
      h('h2', {}, t('Тема')),
      themeRow,
      h('h2', {}, t('Язык')),
      langRow,
      h('h2', {}, t('Уведомления')),
      state,
      h('label', { class: 'check' }, stopBox, t('Claude закончил работу')),
      h('label', { class: 'check' }, permissionBox, t('Нужно подтверждение')),
      enableBtn,
      disableBtn,
      tgSection,
      h('h2', {}, t('Быстрые кнопки')),
      quickList,
      h('div', { class: 'quick-add' },
        quickLabelInput,
        quickTextInput,
        h('button', { onclick: addQuickCmd }, t('Добавить'))),
      h('button', { class: 'wide', onclick: resetQuick }, t('Сбросить по умолчанию')),
      h('h2', {}, t('Избранные папки')),
      favList,
      h('button', {
        class: 'danger wide',
        onclick: async () => {
          await api('POST', '/api/logout').catch(() => {});
          location.hash = '#/login';
        },
      }, t('Выйти')))));

  refreshState();
  loadQuick();
  loadFavorites();
  loadTelegram();
}
