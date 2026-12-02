// Lightweight i18n. Russian is the source language and the key: t('Войти') returns the
// Russian string as-is in RU mode, and its English translation in EN mode. Strings with
// runtime values use {name} placeholders filled from the params object:
//   t('{n} мин назад', { n: 5 })  ->  "5 мин назад" / "5 min ago"
// The server stays Russian-only; the client translates server messages on display (see the
// toast() helper and api error handling), so no server code or tests change.

const STORAGE_KEY = 'cm_lang';

function detect() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {}
  const nav = (navigator.language || 'en').toLowerCase();
  return nav.startsWith('ru') ? 'ru' : 'en';
}

let lang = detect();
try { document.documentElement.lang = lang; } catch {}

export function getLang() {
  return lang;
}

export function setLang(next) {
  if (next !== 'ru' && next !== 'en') return;
  lang = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch {}
  document.documentElement.lang = next;
  // A full reload is the simplest reliable way to re-render every view in the new language.
  location.reload();
}

export function localeTag() {
  return lang === 'ru' ? 'ru-RU' : 'en-US';
}

// English translations keyed by the Russian source string. Missing keys fall back to the
// Russian text, so an untranslated string is still shown (never a blank or a raw key).
const EN = {
  // --- app shell / navigation ---
  'Чат': 'Chat',
  'Терминал': 'Terminal',
  'Файлы': 'Files',
  'Назад': 'Back',
  '‹ Назад': '‹ Back',
  'Сессии': 'Sessions',
  'Настройки': 'Settings',
  'Повторить': 'Retry',
  'Подключаюсь к Tailscale…': 'Connecting to Tailscale…',
  'Жду подключения VPN, чтобы открыть Claude.': 'Waiting for the VPN so Claude can load.',
  'Проверьте, что Tailscale включён на устройстве.': 'Make sure Tailscale is enabled on this device.',
  'Тема': 'Theme',
  'Авто': 'Auto',
  'Светлая': 'Light',
  'Тёмная': 'Dark',
  'Переподключаюсь…': 'Reconnecting…',
  'В сети': 'Online',
  'Поиск по чату…': 'Search chat…',
  'Поиск': 'Search',
  'Ничего не найдено': 'Nothing found',

  // --- login ---
  'Войти': 'Log in',
  'Выйти': 'Log out',

  // --- sessions list ---
  '+ Новая сессия': '+ New session',
  'Избранное': 'Favorites',
  'Нет запущенных сессий': 'No running sessions',
  'Закрыть': 'Close',
  'Закрыть сессию «{name}»? Claude в ней будет остановлен.': 'Close session "{name}"? Claude in it will be stopped.',
  'Работает': 'Working',
  'Работает…': 'Working…',
  'Свободна': 'Idle',
  'Свободен': 'Idle',
  'Ждёт ответа': 'Waiting for you',
  'Сессия завершена': 'Session ended',
  '● Работает…': '● Working…',
  '○ Свободна': '○ Idle',
  '○ Свободен': '○ Idle',
  '○ Разговор сохранён': '○ Conversation saved',
  '◐ Ждёт вашего ответа': '◐ Waiting for you',
  '◐ Ждёт подтверждения': '◐ Awaiting permission',

  // --- chat / tools / permissions ---
  'Инструмент': 'Tool',
  'Отправить': 'Send',
  'Остановить работу': 'Stop',
  'Ответить': 'Reply',
  'Отказать': 'Deny',
  'Подтвердить': 'Confirm',
  'Разрешить один раз': 'Allow once',
  'Разрешить для этой сессии': 'Allow for this session',
  'Разрешить на время этой работы': 'Allow for this run',
  'Разрешить и запомнить команду': 'Allow and remember the command',
  'Открыть страницу подтверждения': 'Open the permission page',
  'После подтверждения на странице нажмите «Готово».': 'After approving on the page, tap "Done".',
  'Этот запрос нужно обработать на компьютере.': 'This request has to be handled on the computer.',
  'Эту форму нужно заполнить на компьютере.': 'This form has to be filled out on the computer.',
  'Очистить контекст Claude в этой сессии?': "Clear Claude's context in this session?",
  'код': 'code',
  'Копировать': 'Copy',
  'Скопировано': 'Copied',
  'Не удалось скопировать': 'Could not copy',
  '⋯ {count} без изменений': '⋯ {count} unchanged',
  'Разговор ведёт другой Claude — {list}. Claude этой сессии не знает новых сообщений.': 'Another Claude is driving the conversation — {list}. This session’s Claude does not see the new messages.',
  'в tmux-сессии «{session}»': 'in tmux session "{session}"',
  'в сессии «{session}»': 'in session "{session}"',
  'Этот разговор сейчас ведёт другой Claude. Сообщение уйдёт Claude этой сессии, который не знает последних сообщений. Всё равно отправить?': 'Another Claude is driving this conversation right now. Your message will go to this session’s Claude, which has not seen the latest messages. Send anyway?',

  // --- files / uploads ---
  'Загрузка…': 'Loading…',
  'Не удалось загрузить файл': 'Could not load the file',
  'Загрузка {i} из {n}: {name}': 'Uploading {i} of {n}: {name}',
  '⬇ Скачать {name}': '⬇ Download {name}',
  'Убрать {name}': 'Remove {name}',
  'Предпросмотр недоступен — нажмите «Сохранить / Поделиться».': 'Preview unavailable — tap "Save / Share".',
  'Сохранить / Поделиться': 'Save / Share',
  '{mb} МБ': '{mb} MB',
  '{kb} КБ': '{kb} KB',
  '{b} Б': '{b} B',

  // --- relative time ---
  'только что': 'just now',
  '{n} мин назад': '{n} min ago',
  '{n} ч назад': '{n} h ago',

  // --- codex ---
  'Сообщение Codex…': 'Message Codex…',
  'Уточнить текущую задачу': 'Steer the current task',
  'Уточнить текущую задачу…': 'Steer the current task…',
  'Нет разговоров Codex': 'No Codex conversations',
  'По этому запросу разговоров нет': 'No conversations match this search',
  'Не удалось загрузить список разговоров': 'Could not load the conversation list',
  'Поиск разговоров Codex': 'Search Codex conversations',
  'Поиск разговоров Codex…': 'Search Codex conversations…',
  'Фильтр разговоров Codex': 'Filter Codex conversations',
  'Новый разговор Codex: {name}': 'New Codex conversation: {name}',
  'Все': 'All',
  'Выберите…': 'Choose…',

  // --- settings ---
  'Уведомления': 'Notifications',
  'Claude закончил работу': 'Claude is done',
  'Нужно подтверждение': 'Needs permission',
  'Включить уведомления': 'Enable notifications',
  'Выключить уведомления': 'Disable notifications',
  'Уведомления включены': 'Notifications enabled',
  'Уведомления включены на этом устройстве.': 'Notifications are enabled on this device.',
  'Уведомления выключены.': 'Notifications are disabled.',
  'Уведомления запрещены. Разрешите их в Настройках iPhone.': 'Notifications are blocked. Allow them in iPhone Settings.',
  'Это устройство не поддерживает уведомления (нужна iOS 16.4 или новее).': 'This device does not support notifications (needs iOS 16.4 or newer).',
  'Чтобы включить уведомления, откройте сайт в Safari → «Поделиться» → «На экран Домой» и запустите приложение с экрана Домой.': 'To enable notifications, open the site in Safari → Share → Add to Home Screen, and launch the app from the Home Screen.',
  'Дублировать в Telegram': 'Mirror to Telegram',
  'Если вы не ответили Claude и не открыли чат сессии, уведомление придёт ещё и в Telegram (без текста ответа).': "If you don't answer Claude or open the session chat, the notification is also sent to Telegram (without the reply text).",
  'Выключено': 'Off',
  'Через 5 минут': 'After 5 minutes',
  'Через 10 минут': 'After 10 minutes',
  'Через 30 минут': 'After 30 minutes',
  'Отправить проверочное сообщение': 'Send a test message',
  'Отправлено — проверьте Telegram': 'Sent — check Telegram',
  'Telegram-бот Claude Code не настроен на сервере.': 'The Claude Code Telegram bot is not configured on the server.',
  'Быстрые кнопки': 'Quick buttons',
  'Нет быстрых кнопок': 'No quick buttons',
  'Избранные папки': 'Favorite folders',
  'Нет избранных папок': 'No favorite folders',
  'Название': 'Name',
  'Текст': 'Text',
  'Добавить': 'Add',
  'Удалить': 'Delete',
  'Сохранено': 'Saved',
  'Сбросить по умолчанию': 'Reset to defaults',
  'Применить правило сети': 'Apply network rule',
  'Язык': 'Language',

  // --- generic status / errors (also covers server messages shown via toast) ---
  'Да': 'Yes',
  'Нет': 'No',
  'Готово': 'Done',
  'Нет связи с сервером': 'No connection to the server',
  'Нет связи…': 'No connection…',
  'Ошибка {status}': 'Error {status}',

  // --- server messages (translated on display) ---
  'Нужен вход': 'Please log in',
  'Недопустимый Origin': 'Invalid Origin',
  'Некорректный URL': 'Malformed URL',
  'Некорректный JSON': 'Malformed JSON',
  'Некорректный ответ': 'Malformed response',
  'Метод не поддерживается': 'Method not supported',
  'Слишком большой запрос': 'Request too large',
  'Не найдено': 'Not found',
  'Сессия не найдена': 'Session not found',
  'История недоступна': 'History is unavailable',
  'Пустое сообщение': 'Empty message',
  'Пустой файл': 'Empty file',
  'Не удалось сохранить файл': 'Could not save the file',
  'Загруженный файл недоступен': 'The uploaded file is unavailable',
  'Прикрепите файл через кнопку загрузки в этом разговоре': 'Attach the file via the upload button in this conversation',
  'Папка не найдена': 'Folder not found',
  'Папка разговора недоступна': 'The conversation folder is unavailable',
  'Укажите абсолютный путь к папке': 'Provide an absolute path to the folder',
  'Укажите полный путь к папке': 'Provide a full path to the folder',
  'Имя: латиница в нижнем регистре, цифры и дефис, до 32 символов': 'Name: lowercase Latin letters, digits and hyphens, up to 32 characters',
  'Название: от 1 до 20 символов': 'Name: 1 to 20 characters',
  'Текст: от 1 до 2000 символов': 'Text: 1 to 2000 characters',
  'Избранное не найдено': 'Favorite not found',
  'Имена избранного должны быть уникальными': 'Favorite names must be unique',
  'Некорректный список избранного': 'Invalid favorites list',
  'Некорректный список быстрых команд': 'Invalid quick-commands list',
  'Недопустимая задержка': 'Invalid delay',
  'Нет подписки': 'No subscription',
  'Подписка не найдена': 'Subscription not found',
  'Недопустимый адрес push-подписки': 'Invalid push subscription endpoint',
  'Некорректная страница разговоров': 'Invalid conversations page',
  'Работа остановлена': 'Stopped',
  'Codex app-server недоступен': 'The Codex app-server is unavailable',
  'Telegram недоступен': 'Telegram is unavailable',
  'Telegram-бот не настроен': 'The Telegram bot is not configured',
  'Telegram не ответил вовремя': 'Telegram did not respond in time',
  'Введите сообщение или прикрепите файл': 'Type a message or attach a file',
  'Слишком много попыток. Попробуйте через {n} мин.': 'Too many attempts. Try again in {n} min.',
  'Не более {n} быстрых команд': 'No more than {n} quick commands',
  'Не более {n} избранных папок': 'No more than {n} favorite folders',
  'Файл больше {n} МБ': 'The file is larger than {n} MB',
  'Telegram ответил ошибкой {status}': 'Telegram returned error {status}',
  'Продолжай': 'Continue',
  '🖼 Изображение': '🖼 Image',
  '🖼 Сгенерировал изображение': '🖼 Generated an image',
  '🔔 Проверка: так будут приходить напоминания из Claude Sessions': '🔔 Test: this is how reminders from Claude Sessions will arrive',

  // --- codex activity / chat ---
  'Выполняет: {cmd}': 'Running: {cmd}',
  'Подключаемся к Codex…': 'Connecting to Codex…',
  '↓ В конец': '↓ To bottom',
  '↓ Новые сообщения': '↓ New messages',
  'Сообщение Codex': 'Message Codex',
  'Стоп': 'Stop',
  'Прикрепить файл': 'Attach a file',
  'Отправьте сообщение, чтобы начать разговор.': 'Send a message to start the conversation.',
  'Изменения файлов': 'File changes',
  'Копировать ответ': 'Copy answer',
  'Управление этим активным разговором недоступно через подключённый сервер': 'This active conversation cannot be controlled through the connected server',
  'Можно прикрепить до 10 файлов к одному сообщению': 'You can attach up to 10 files per message',
  'Нет связи. Подключаемся…': 'No connection. Reconnecting…',
  'Загрузить ещё': 'Load more',
  'Сообщение…': 'Message…',
  'История недоступна — используйте вкладку «Терминал». Она появится у сессий, запущенных после установки хуков.': 'History is unavailable — use the Terminal tab. It appears for sessions started after the hooks were installed.',

  // --- files view ---
  'Удалён в этом разговоре': 'Deleted in this conversation',
  'В этом разговоре ещё нет изменений файлов': 'No file changes in this conversation yet',
  'Файлов нет': 'No files',
  'Папка пуста': 'The folder is empty',
  'Последние': 'Recent',
  'Все папки': 'All folders',
  'В разговоре': 'In conversation',
  'Не удалось загрузить': 'Could not load',
  'Ошибка': 'Error',

  // --- "another Claude" banner (others.js) ---
  'без tmux (SSH с ПК)': 'without tmux (SSH from a PC)',
  'с': 'since',
  ' Подробнее': ' Details',
  ' Скрыть': ' Hide',
  'Чат показывает работу того Claude, а терминал и сообщения отсюда идут в Claude этой сессии, который не знает последних сообщений. Чтобы работать здесь: выйдите из того Claude (/exit), затем в терминале этой сессии перезапустите claude --continue.': 'Chat shows that Claude’s work, while the terminal and messages from here go to this session’s Claude, which has not seen the latest messages. To work here: exit that Claude (/exit), then restart claude --continue in this session’s terminal.',

  // --- new-session dialog ---
  'Новая сессия': 'New session',
  'Агент': 'Agent',
  'Имя (латиница, цифры, дефис)': 'Name (Latin letters, digits, hyphens)',
  'Папка': 'Folder',
  'Продолжить последний разговор в этой папке': 'Continue the last conversation in this folder',
  'Добавить в избранное': 'Add to favorites',
  'Отмена': 'Cancel',
  'Создать': 'Create',
  'Открепить разговор {name}': 'Unpin conversation {name}',
  'Закрепить разговор {name}': 'Pin conversation {name}',
};

// Server messages that already have a runtime value baked in (the server fills them in
// Russian before sending), so there is no exact dictionary key. Matched by regex and
// rebuilt with the captured group(s). Only used in EN mode.
const SERVER_PATTERNS = [
  [/^Ошибка (\d+)$/, 'Error $1'],
  [/^Слишком много попыток\. Попробуйте через (\d+) мин\.$/, 'Too many attempts. Try again in $1 min.'],
  [/^Файл больше (\d+) МБ$/, 'The file is larger than $1 MB'],
  [/^Не более (\d+) быстрых команд$/, 'No more than $1 quick commands'],
  [/^Не более (\d+) избранных папок$/, 'No more than $1 favorite folders'],
  [/^Telegram ответил ошибкой (\d+)$/, 'Telegram returned error $1'],
  [/^Не найдено: (.+)\. Укажите папку или имя из избранного\.$/, 'Not found: $1. Specify a folder or a favorite name.'],
  [/^Не удалось запустить codex: (.+)$/, 'Could not start codex: $1'],
  [/^Ошибка Codex: (.+)$/, 'Codex error: $1'],
];

function format(str, params) {
  if (!params) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

// Translate `key` (a Russian source string) into the current language, filling {placeholders}
// from params. Unknown keys fall back to a server-pattern match, then to the key text itself.
export function t(key, params) {
  if (typeof key !== 'string') return key;
  if (lang !== 'en') return format(key, params);
  if (EN[key]) return format(EN[key], params);
  for (const [re, en] of SERVER_PATTERNS) {
    if (re.test(key)) return key.replace(re, en);
  }
  return format(key, params);
}
