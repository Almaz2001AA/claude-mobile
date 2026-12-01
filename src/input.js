const crypto = require('node:crypto');
const { UserError } = require('./errors');
const { delay } = require('./util');
const { parsePermissionDialog } = require('./permission');

const KEYS = {
  escape: 'Escape',
  tab: 'Tab',
  enter: 'Enter',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  'ctrl-c': 'C-c',
};

const MAX_INLINE_CHARS = 4096;

class InputSender {
  constructor({ sessions, enterDelayMs = 150 }) {
    this.sessions = sessions;
    this.enterDelayMs = enterDelayMs;
    this.bufferCounter = 0;
    this.sendQueues = new Map();
  }

  async sendText(name, text) {
    if (typeof text !== 'string' || !text.trim()) throw new UserError('Пустое сообщение');
    const target = this.sessions.target(name);
    const previous = this.sendQueues.get(target) || Promise.resolve();
    const pending = previous.catch(() => {}).then(() => this._sendText(target, text));
    this.sendQueues.set(target, pending);
    try { await pending; }
    finally { if (this.sendQueues.get(target) === pending) this.sendQueues.delete(target); }
  }

  async _sendText(target, text) {
    // A long single-line argument can blow past the OS argv size limit (spawn E2BIG); route it
    // through a tmux buffer just like multi-line text instead of passing it as a send-keys argument.
    if (text.includes('\n') || text.length > MAX_INLINE_CHARS) {
      // pid+timestamp alone can collide: two sendText() calls landing in the same millisecond
      // (e.g. two composer sends firing back to back) would then load-buffer into the same
      // name, and the second load-buffer's -d in paste-buffer could delete/paste the wrong
      // (still in-flight) buffer out from under the first. A per-instance counter plus a
      // random suffix makes every buffer name unique regardless of timing.
      this.bufferCounter += 1;
      const buffer = `cm-${process.pid}-${Date.now()}-${this.bufferCounter}-${crypto.randomBytes(4).toString('hex')}`;
      await this.sessions.tmux(['load-buffer', '-b', buffer, '-'], { input: text });
      await this.sessions.tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', target]);
    } else {
      await this.sessions.tmux(['send-keys', '-t', target, '-l', '--', text]);
    }
    await delay(this.enterDelayMs);
    await this.sessions.tmux(['send-keys', '-t', target, 'Enter']);
  }

  async sendKey(name, key) {
    const tmuxKey = KEYS[key];
    if (!tmuxKey) throw new UserError('Неизвестная клавиша');
    await this.sessions.tmux(['send-keys', '-t', this.sessions.target(name), tmuxKey]);
  }

  async readPermission(name) {
    return parsePermissionDialog(await this.sessions.capture(name));
  }

  // Re-reads the screen right before pressing, so a stale button never answers a different dialog.
  async answerPermission(name, key) {
    const dialog = await this.readPermission(name);
    if (!dialog) throw new UserError('Диалог уже закрыт', 409);
    if (!dialog.options.some((o) => o.key === key)) throw new UserError('Нет такого варианта');
    await this.sessions.tmux(['send-keys', '-t', this.sessions.target(name), key]);
  }
}

module.exports = { InputSender, KEYS };
