# claude-mobile

Control your **Claude Code** (and **Codex**) sessions from your phone.

claude-mobile is a small Node.js server plus a vanilla-JS PWA. Claude Code runs
on your server inside `tmux`; your desktop (over SSH) and your phone connect to
the *same* session, so you can start work at your desk and keep going from an
iPhone — no App Store, no Mac, no build step required.

> The web client is plain ES modules served straight from `public/`. There is
> nothing to bundle or compile.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/03-chat.png" width="180" alt="Chat"><br><sub>Chat — transcript, tool cards, diffs</sub></td>
    <td align="center"><img src="docs/screenshots/02-sessions.png" width="180" alt="Sessions"><br><sub>Sessions list</sub></td>
    <td align="center"><img src="docs/screenshots/04-terminal.png" width="180" alt="Terminal"><br><sub>Terminal (tmux attach)</sub></td>
    <td align="center"><img src="docs/screenshots/05-settings.png" width="180" alt="Settings"><br><sub>Settings &amp; notifications</sub></td>
  </tr>
</table>

## Features

- **Chat** — the live conversation from Claude Code's transcript: Markdown,
  tool cards, colored diffs of edits, approve/deny permission prompts with a
  tap, file uploads, and quick commands.
- **Terminal** — a full `tmux attach` in the browser via xterm.js, with a
  dedicated key bar for mobile.
- **Push notifications** on iPhone — "Claude is done" and "needs permission"
  (wired through Claude Code hooks). Suppressed while you already have the chat
  open.
- **Telegram fallback** — the same notification is mirrored to Telegram if you
  don't react within N minutes.
- **Concurrency guard** — warns you if another Claude is driving the same
  conversation outside this tmux session.
- **Codex support** — a dedicated section to continue Codex conversations from
  your phone (with the `cx` desktop launcher):
  - **Same live agent from PC and phone** — both clients get the same
    conversation's events; answering a permission on one clears it on the other.
  - In-app **Stop**, permission prompts, and agent questions; images as
    attachments, other files as paths in the project folder.
  - **Per-conversation drafts** (text + staged attachments) saved on the device.
  - **Search, filter, and pin** Codex conversations; live status shows the
    running command, and a mid-turn message **steers** it (`turn/steer`).
  - **Multi-file attach** (up to 10 per message, ≤20 MB each) with thumbnails;
    **Files → In conversation** lists changes from history with view/download.
- Sessions, favorite folders, "continue last conversation", and a `cc` desktop
  launcher.
- **PIN login**; remote access over **Tailscale** (`tailscale serve`) with no
  open ports.

## Requirements

- Linux server with **Node.js ≥ 22** (≥ 24.5 for Telegram via a proxy)
- `tmux` and **Claude Code**
- **Tailscale** on both the server and the phone (iOS 16.4+ for push)

## Quick start

```sh
npm install
node bin/claude-mobile.js set-pin        # set a 6–8 digit PIN
node bin/claude-mobile.js install-hooks  # wire up Claude Code notifications
npm start                                # or: node bin/claude-mobile.js serve
```

`npm test` runs the whole suite (`node --test`).

Copy `.env.example` to `~/.config/claude-mobile/env` and adjust as needed — all
values are optional with sensible defaults.

## Desktop launcher: `cc`

`bin/cc` is a small bash script that starts and attaches to the same
`claude-<name>` tmux sessions the phone app sees, right from your computer over
SSH.

```sh
ln -s "$PWD/bin/cc" ~/.local/bin/cc   # one-time, on the server

cc                        # open/create a session for the current folder ($PWD)
cc my-app                 # by a favorite name from the app, if it exists
cc /path/to/project       # or by path — the session name is the basename
cc -n                     # start a NEW conversation (no --continue)
cc ls                     # list running claude-* sessions (name and path)
```

If the session already exists, `cc` just attaches (via `tmux switch-client`
when you're already inside tmux, otherwise `tmux attach`). Otherwise it creates
it (`tmux new-session ... claude --continue`, unless `-n` is passed) and
attaches.

### Calling it from a Windows PC (PowerShell)

Add a function to your profile (`notepad $PROFILE`) so `cc <name>` jumps onto
the server over SSH:

```powershell
function cc { ssh -t user@<server> "~/.local/bin/cc $args" }
```

Replace `<server>` with your server's address (e.g. its Tailscale name).

## Codex launcher: `cx`

`cx` opens the standard Codex in your terminal and connects it to the same
shared daemon the mobile app uses.

```sh
ln -s "$PWD/bin/cx" ~/.local/bin/cx

cx                        # continue the current folder's conversation
cx /path/to/project       # open a specific project's conversation
cx my-app                 # a favorite folder from the app
cx -n                     # new conversation
cx ls                     # list conversations
```

It picks the most recently active conversation for the folder, or starts a new
one when there's no history. On the phone, the same conversation appears under
the **Codex** section. Send a first message so a new conversation is persisted
and shows up in the list. If the shared daemon isn't running, start it with
`codex app-server daemon start`.

## Codex from your phone

The session list has a dedicated **Codex** section. Open a conversation to
continue it from your phone: messages and tool events stream into the chat, a
**Stop** button interrupts the current turn, and permission requests and the
agent's questions show up right in the app. Create a new session by choosing
**Codex** and a project folder. Images are sent as attachments; other files are
sent as paths the agent can open inside the project folder.

The app connects to an **already-running Codex app-server daemon** over its
local Unix socket (default `~/.codex/app-server-control/app-server-control.sock`;
override with `CLAUDE_MOBILE_CODEX_SOCKET` in `~/.config/claude-mobile/env`). It
reuses your existing Codex auth — no separate API key. The protocol is verified
against Codex **0.160.0**. The app never starts or restarts the daemon; if it's
unavailable the Codex section shows an error and Claude keeps working.

**Drive the same live agent from both PC and phone.** When the computer and the
phone talk to the same app-server, both clients receive the same conversation's
events — answering a permission prompt on one clears it on the other. A
conversation busy in another process reports a connection error rather than
forking; Codex itself blocks a second writer within one Codex home.

Codex runs through the chat; the Terminal tab is for Claude sessions with a real
tmux session. A few special MCP requests (user verification, complex forms) may
still need the desktop, but simple forms, agent questions, and command/file
permissions all work from the phone. Push and delayed Telegram notifications use
your existing settings and link straight into the Codex conversation.

### Mobile Codex chat niceties

- **Per-conversation drafts.** Typed text and staged attachments are saved on
  the device per conversation; they survive a trip to the Files tab and a page
  reload, and clear once sent.
- **No scroll-jank.** New events don't yank you to the bottom while you read
  history; a **↓ New messages** button jumps back.
- **Favorite-folder actions:** *Claude*, *Codex* (the folder's latest
  conversation), and *+ Codex* (a new one).
- **Search, filter, pin.** Find Codex conversations by title, preview text, or
  folder; filter by working / waiting-for-you; star to pin. Pins and list
  options are saved on the device.
- **Live status** shows the running command or tool. Sending a message mid-turn
  steers the current task (`turn/steer`) — no separate queue.
- **Multi-file attach:** up to 10 files per message (≤20 MB each), with image
  thumbnails and remove-before-send.
- **Copy** the whole answer, or an individual code block.
- **Files → In conversation** lists successful changes from the conversation's
  history (handles renames, marks deletions); view and download files within the
  project folder, showing their current on-disk content.

## Deployment (rootless, Tailscale)

A production setup that needs no root and no systemd: a user process kept alive
by cron, served over HTTPS by `tailscale serve`.

### 1. tailscaled (userspace, rootless)

```sh
~/.local/bin/tailscaled --tun=userspace-networking \
  --statedir=~/.local/share/tailscale \
  --socket=~/.local/share/tailscale/tailscaled.sock \
  --port=0
```

This is started and kept alive automatically by `deploy/ensure-running.sh`
(step 4) — you don't run it by hand.

### 2. HTTPS via `tailscale serve`

```sh
~/.local/bin/tailscale --socket=~/.local/share/tailscale/tailscaled.sock \
  serve --bg 8787
```

This proxies `https://<machine>.<tailnet>.ts.net` → `http://127.0.0.1:8787`,
reachable only by members of your tailnet.

To hide the TCP port from other local users entirely, serve a Unix socket
instead (see `CLAUDE_MOBILE_LISTEN`):

```sh
tailscale --socket=~/.local/share/tailscale/tailscaled.sock \
  serve --bg unix:$HOME/.local/state/claude-mobile/http.sock
```

### 3. Environment file: `~/.config/claude-mobile/env`

A simple `KEY=VALUE` file, one per line, no quotes or `export`. See
`.env.example` for the full list. The important one behind a proxy:

```
CLAUDE_MOBILE_ORIGIN=https://<machine>.<tailnet>.ts.net
```

`CLAUDE_MOBILE_ORIGIN` is required when running behind a proxy: without it the
server compares the `Origin` header against the request `Host`, which won't
match what the browser sees behind `tailscale serve`.

### 4. Autostart + watchdog via cron

```
@reboot /path/to/claude-mobile/deploy/ensure-running.sh
*/5 * * * * /path/to/claude-mobile/deploy/ensure-running.sh
```

`deploy/ensure-running.sh` (POSIX `sh`, idempotent):

- starts `tailscaled` if it isn't already running;
- runs claude-mobile inside a restart loop (`while :; do node ...; sleep 2; done`
  under `setsid`), so a crash recovers in seconds rather than at the next cron
  tick;
- prevents two script runs or two restart loops from racing, via `flock -n`
  lock files in `~/.local/state/claude-mobile/`;
- detects an already-running instance by the app path, not the `node` path
  (which drifts across nvm upgrades);
- rotates logs once past 5 MB.

Logs live in `~/.local/state/claude-mobile/`.

To restart by hand, don't kill `node` directly (the watchdog brings it right
back):

```sh
pkill -f 'claude-mobile.js serve'
deploy/ensure-running.sh   # back up within seconds
```

On a host with `loginctl enable-linger`, you can instead use the included
systemd user unit `deploy/claude-mobile.service`
(`systemctl --user enable --now claude-mobile`). Note this unit only restarts
on failure — it does not start `tailscaled` or run the watchdog loop.

### 5. Changing the PIN

```sh
node bin/claude-mobile.js set-pin   # 6–8 digits
```

No restart needed: the running process picks up the new PIN hash and a fresh
cookie secret (a cheap `mtime` check on each login), which logs out all devices
at once.

### 6. iPhone

The phone must be on the same tailnet. Open
`https://<machine>.<tailnet>.ts.net` in Safari, log in with your PIN, then
**Share → Add to Home Screen** — this is what gives the PWA push notifications
and full-screen mode without Safari's address bar.

## Telegram fallback (optional)

Enable it in the app under **Settings → Mirror to Telegram**. If you don't
answer Claude or open the session chat within 5/10/30 minutes of a "done" /
"needs permission" event, the same notification (without any reply text) is
sent to Telegram. The bot and recipients are read from Claude Code's Telegram
channel config: `~/.claude/channels/telegram/.env` (`TELEGRAM_BOT_TOKEN`) and
`access.json` (`allowFrom`).

## License

MIT — see [LICENSE](LICENSE).
