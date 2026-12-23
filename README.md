<h1 align="center">xlab-bash</h1>

<p align="center">
  <img src="public/icon.svg" width="128" alt="xlab-bash logo">
</p>

<p align="center"><b>A real SSH terminal for your phone, served from your own server.</b></p>

<p align="center"><a href="#install">Install</a> · <a href="#key-features">Features</a> · <a href="#login--security">Security</a> · <a href="#reverse-proxy-caddy">Caddy</a> · <a href="#mobile-controls--gestures">Gestures</a> · <a href="#uninstall">Uninstall</a></p>

Self-hosted, mobile-first web SSH terminal & PWA with a pure-black full-screen terminal, a built-in developer keyboard, an encrypted host vault and secure login. Manage Proxmox nodes, LXC containers and Linux servers from Android, iOS, or desktop browsers.

[![Docker image](https://github.com/CJNG20u/xlab-bash/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/CJNG20u/xlab-bash/pkgs/container/xlab-bash)

🐳 **Docker image:** `ghcr.io/cjng20u/xlab-bash:latest` (amd64 + arm64)

```bash
docker pull ghcr.io/cjng20u/xlab-bash:latest
```
## AMOLED workspace

Use the **Agents**, **Hosts**, **Terminal**, **Files**, and **Settings** navigation at the bottom on mobile or in the desktop header. Switching views keeps open terminals mounted. Return to **Terminal** to pick up your most recent tab.

Choose Electric Violet, Cyber Cyan, Solar Orange, Crimson Red, Classic Emerald, or Monochrome under **Settings → Display → Accent theme**. Previously saved accent choices are still available. Accent, terminal palette, and font size can be set independently.

Open **Hosts** to add a saved SSH host or use Quick Connect. The **Files** view opens SFTP on a saved host after you verify its SSH key in a terminal. See the [UI compatibility checklist](docs/ui-compatibility.md) for the production interfaces covered by the redesign.

## Why xlab-bash?

SSH on a phone usually means a choice between two bad options. Terminal apps like Termux or JuiceSSH depend on the phone's own keyboard, which has no real `Ctrl`, `Esc`, `Tab` or arrow keys, so `vim`, `htop` and `tmux` become a fight. Browser consoles like noVNC or WebRTC-based remote desktops stream pixels, which is laggy, blurry and heavy on mobile data.

**xlab-bash** takes a text-first approach:
- **Real PTY, not pixels:** The server opens a genuine `ssh2` shell and streams plain text over one WebSocket. `xterm.js` renders it locally, so it's sharp at any zoom, fast on a weak signal, and you can select and copy it like any text on your phone, which a VNC or WebRTC picture can never do.
- **A keyboard made for shells:** A built-in developer keyboard replaces the Android keyboard with sticky `Ctrl`/`Alt`/`Shift`, arrows, `Home`/`End`/`PgUp`/`PgDn`, a quick bar for `Ctrl+C` / `Ctrl+R` / `Tab`, and one-tap snippets like `qm list` and `pct list`.
- **Your hosts, your server:** Saved hosts and private keys stay encrypted (AES-256-GCM) in SQLite on your own box. Nothing is stored in the browser and nothing goes through a third-party relay.
- **Built for flaky mobile connections:** Shells keep running on the server when your phone sleeps or switches networks, and pick up where you left off, no `tmux` required.
- **One small container:** One Node.js process, one `./data` folder, no database server and no agents on the target machines; anything that runs `sshd` works.

---

## Key Features

- **Real Interactive SSH PTY**: `xterm.js` (`xterm-256color`, 10,000-line scrollback, fit, clickable links, search) piped into `ssh2` over WebSocket, with Fish-inspired color themes (`Fish Vivid`, `Fish Aurora`, `Fish Sunset`, `OLED Classic`). Works with `vim`, `htop`, `nano` and `tmux`.
- **Built-In Developer Keyboard**: Large on-screen PC-style keyboard with a `123` toggle, `Ctrl`, `Shift`, `Alt`, `Fn/Sym`, arrows and navigation keys. Uses `inputmode="none"` to keep the Android keyboard away, with sticky/double-tap-lock modifiers, hold-to-repeat, spacebar swipe cursor scrubbing, key-preview popups, haptics, and a JSON layout editor.
- **Phone-Native Copy & Paste**: The terminal text is real text, so long-press selects it with your phone's own handles, magnifier and Copy menu, with no extra screens. Long-press an empty spot to get your phone's Paste.
- **Quick Bar & Snippets**: One-tap shell combos (`Esc`, `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Ctrl+L`, `Ctrl+R`, `Ctrl+A`, `Ctrl+E`, `Tab`, `|`, `~`, `/`, `$`) plus a swipeable row of your own snippets (`qm list`, `pct list`, `systemctl status`, `docker ps`, `journalctl -f`, `htop`…).
- **Encrypted Host Vault**: Saved hosts (password or PEM/OpenSSH private key with passphrase) stored in SQLite with AES-256-GCM encryption. Credentials never touch `localStorage`.
- **Host Key Verification**: Shows the SHA-256 host key fingerprint on first connect and warns loudly if a host key changes.
- **Shells That Survive Your Phone**: Locking the screen, switching from Wi-Fi to 5G or reloading the page doesn't kill the shell. It keeps running on the server (15 minutes by default), and when you come back the tab re-attaches and replays everything you missed. Tabs are remembered across reloads, and a shell started on your phone can be opened on your PC from **Settings → Security → Running shells**.
- **SFTP File Browser**: Tap **Files** on any saved host to browse folders, download files, upload from your phone (with progress), create folders, rename and delete. Works only on hosts whose key you already verified in a terminal.
- **Multiple Tabs & Auto-Reconnect**: Several sessions side by side; dropped connections reconnect instantly when the phone wakes up or the network comes back.
- **Built-in Login**: A sign-in screen protects the app and every SSH stream. Passwords are hashed with scrypt, logins are rate limited, and terminal WebSockets need a short-lived single-use ticket. Change your password or **sign out everywhere** from **Settings → Security**.
- **Installable PWA**: Full-screen standalone mode on Android and iOS with zero browser chrome.

---

## Proxmox LXC sessions

Save the **Proxmox VE node** as an SSH host. Connect once to verify its SSH fingerprint. The **Containers** button appears when XLab Bash detects `pct` on that node. Use an SSH account that can run `pct list`, `pct enter` and `pct exec` directly or with existing noninteractive sudo permissions. Only local LXC containers appear, with their ID, hostname and state. Stopped containers can be viewed in the list.

On your computer, SSH into the node and start tmux inside the container:

```bash
pct enter 101
cd /path/to/project
tmux new -s codex
codex
```

On your phone, open **Containers → Sessions** for LXC 101. The **Linux user** field defaults to `root`, the user from `pct enter`. Enter the account that started tmux if you switched users. Tap the session name to view and interact with that same tmux session. Agent names appear when tmux reports a recognizable foreground command. Attachment supports the user's default tmux socket and session names of up to 64 ASCII letters, digits, underscores or hyphens.

Use **Detach** to disconnect the browser's tmux client. Under standard tmux settings the session and agent continue, and you can attach again from either device. For the reverse workflow, tap **Containers → Connect** on your phone and run the same `cd`, `tmux new` and agent commands. Then enter the container on your computer as the same user and run `tmux attach -t codex`.

This uses your existing SSH connection settings and needs tmux only inside the LXC container. It requires no container SSH server, additional ports, privileged Docker access or PVE configuration changes. **Sessions** on the host card continues to show tmux sessions on the SSH host itself.

### AI command center

Open **Home** for tmux sessions on saved SSH hosts and running Proxmox containers. Save the Linux account used inside each container, then tap **Attach** to resume a session. The view refreshes 30 seconds after each scan. Search by session, target, or agent and filter by tmux attachment. Pane process names identify Codex, Claude Code, Gemini CLI, and OpenCode when visible to tmux. The attachment label reports tmux clients.

To start a session, open **New session**, pick a target, enter an absolute repository directory, choose an agent or Bash, and confirm **Launch and attach**. **Detect tools** checks the remote account’s noninteractive PATH. The browser remembers container usernames, recent directories, and the last agent used per target and account.

Use **Git** on an Agents session card or an attached tmux tab to inspect the active pane’s working directory. The panel shows the branch, working tree, recent commits, and staged and unstaged diffs. For GitHub origins, **Check Actions** lists recent workflow runs for the branch. Public repositories can be queried anonymously. For private repositories, set a fine-grained `GITHUB_ACTIONS_TOKEN` with read-only Actions access to the relevant repositories in the server environment. Keep the token out of source control. Git filters can execute commands during working-tree inspection, so configured clean or process filters disable that part of the panel.

The terminal microphone opens an editable preview. Start recording explicitly, review the text, and select **Insert into terminal**. Submit the prompt using the regular keyboard when ready. Speech recognition depends on browser and OS support and may require HTTPS. Some browsers send audio to an external speech service. The normal keyboard remains available.

Optional Web Push can deliver alerts after the app closes. Set `XLAB_PUBLIC_URL` to the app’s HTTPS origin, then enable each device under **Settings → Notifications**. Agent events require separate hook setup. See [Agent hook setup and limitations](docs/agent-sessions.md#push-notifications).

## Install

Every xlab app installs and updates the same way: clone the repo into `/opt`, copy the `.env`, and start the prebuilt GHCR image. Your data lives in `./data`.

```bash
git clone https://github.com/CJNG20u/xlab-bash.git /opt/xlab-bash
cd /opt/xlab-bash
cp .env.example .env
docker compose up -d
```

`docker compose up -d` pulls `ghcr.io/cjng20u/xlab-bash:latest`; nothing is built on your server.

Open `http://<host-ip>:8022`. On first visit you create the admin account (see [Login & Security](#login--security)).

No keys to generate: on first start xlab-bash creates its encryption key and session secret and keeps them in `./data/secrets.json`. Everything in `.env` is optional.

## Update

```bash
cd /opt/xlab-bash
git pull --ff-only origin main
docker compose pull xlab-bash
docker compose up -d xlab-bash
docker compose ps xlab-bash
```

`git pull` brings in any changes to `docker-compose.yml` and `.env.example` (your own `.env` and `./data` are never touched); `docker compose pull` gets the new image.

For Web Push setup, GitHub credentials, and data-volume preservation during an upgrade, see [Docker upgrades](docs/agent-sessions.md#docker-upgrades).

Images are built automatically for `linux/amd64` and `linux/arm64`. `:latest` follows `main`; every release also gets version tags (for example `:1.0.0`, `:1`), so you can pin one with `image: ghcr.io/cjng20u/xlab-bash:1.0.0`.

## Uninstall

```bash
cd /opt/xlab-bash
docker compose down
docker image rm ghcr.io/cjng20u/xlab-bash:latest
```

Your saved hosts, snippets and layouts stay in `/opt/xlab-bash/data`. To remove everything, including the encrypted vault, also run:

```bash
rm -rf /opt/xlab-bash
```

## Build from source

From the same clone, build the image locally instead of pulling it:

```bash
cd /opt/xlab-bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

---

## Login & Security

xlab-bash is a remote shell, so treat it like one. The first time you open it, it asks you to create an admin account (password of at least 10 characters). After that, the app and every SSH stream need a sign-in. You stay signed in for 7 days on each device.

Under **Settings → Security** you can:

- **Change password**: signs out every other device. Your own shells keep running and reconnect on their own.
- **Sign out everywhere**: revokes every login on every device and ends all running shells. Use it if a phone gets lost.
- **Running shells**: see every shell that's open or waiting for you, open one here, or end it.

**Open it right after you start the container.** Until the account exists, whoever reaches the page first can create it. To skip that, set the account in `.env` instead:

```env
APP_USERNAME=admin
APP_PASSWORD=choose-a-long-password
```

| Variable | What it does |
| --- | --- |
| `APP_USERNAME` / `APP_PASSWORD` | Fixed admin login from the environment. When set, the first-run screen is skipped. |
| `ENCRYPTION_KEY` | Key for the host vault. Optional: generated and saved in `data/secrets.json` if empty. If you set it, never change it, or saved passwords/keys can't be decrypted. |
| `JWT_SECRET` | Signs login sessions. Optional: generated and saved in `data/secrets.json` if empty. Changing it signs everyone out. |
| `SESSION_LINGER_MINUTES` | How long a shell keeps running after the browser disconnects (default `15`). `0` ends shells as soon as the connection drops. |
| `TRUST_PROXY` | Number of reverse proxies in front (Caddy, Cloudflare Tunnel). Lets rate limiting see real IPs and lets xlab-bash detect HTTPS. Set `0` for direct LAN access only. |
| `ALLOWED_ORIGINS` | Only needed if your proxy rewrites the `Host` header and the terminal fails to connect (403 on `/ws/ssh`). Comma-separated hostnames, e.g. `ssh.example.com`. |

What's protected:

- Saved SSH passwords, private keys and passphrases are encrypted at rest with AES-256-GCM.
- The session cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` whenever you reach the app over HTTPS.
- Terminal WebSockets check the page's origin, so another website can't open a shell using your login.
- Login attempts are rate limited per IP (12 per 15 minutes).
- File transfers only run against hosts whose SSH key you already accepted, and refuse if that key changes.
- Open tabs are remembered in the browser by session ID only; no passwords or keys are ever stored there.

**Forgot your password?** Set `APP_USERNAME` and `APP_PASSWORD` in `.env` and run `docker compose up -d`; the environment login takes over. Your saved hosts are not touched.

Login protects access, but it doesn't encrypt traffic. For use outside your home network, put xlab-bash behind HTTPS and ideally an extra access layer such as mTLS, a VPN (Tailscale/WireGuard) or Cloudflare Access.

---

## Reverse Proxy (Caddy)

Installing the PWA and using the clipboard need HTTPS. Caddy handles certificates and WebSocket upgrades automatically:

```caddyfile
ssh.example.com {
    reverse_proxy 127.0.0.1:8022
}
```

Keep `TRUST_PROXY=1` in `.env` (see [Login & Security](#login--security)).

---

## Installing as a Full-Screen App on Android (PWA)

1. Open your HTTPS xlab-bash URL (e.g. `https://ssh.example.com`) in Chrome on Android.
2. Tap **Install App** in Hosts or the Settings panel (or Chrome menu → *Add to Home screen*).
3. Launch xlab-bash from your home screen for full-screen OLED-black terminal mode without browser bars.

---

## Mobile Controls & Gestures

- **Switch Keyboard Mode**: Tap the keyboard icon in the top bar to cycle between **Built-in Dev Keyboard**, **Native Phone Keyboard**, and **Hidden**.
- **Sticky Modifiers**: Tap `Ctrl`, `Alt`, or `Shift` once for one-shot; double-tap to lock; tap again to release.
- **Cursor Scrubbing**: Swipe left or right across the `Space` bar to move the terminal cursor precisely.
- **Zoom Font Size**: Pinch with two fingers on the terminal or use `-` / `+` in the toolbar or settings.
- **Copy**: Long-press a word, drag the handles, tap **Copy** in your phone's menu, just like any other text.
- **Copy Recent Output**: Tap **Last 3** in the quick bar to copy the output of your last three commands, each with its command line on top. Commands that printed nothing are skipped. It finds commands by their shell prompt, so a heavily customized prompt may not be recognized.
- **Paste**: Long-press an empty spot in the terminal and tap your phone's **Paste**. Works over plain HTTP too. The **Paste** key in the quick bar and Gboard's clipboard chip also work (the quick-bar key needs HTTPS). Multi-line pastes are bracketed, so bash/zsh wait for you to press Enter.
- **Desktop**: Mouse selection copies automatically; `Ctrl+Shift+C` / `Ctrl+Shift+V` copy and paste.

---

## Storage Layout

```text
/data/
├── termdock.db      # SQLite: hosts (encrypted secrets), known host keys, snippets, layouts, settings
└── secrets.json     # Auto-generated vault key + session secret (only if not set in .env)
```

Back up the whole `data` folder together: the database is useless without `secrets.json` (or your `ENCRYPTION_KEY`).

---

## Local Development

```bash
npm install
npm run dev
```

The development server runs on `http://localhost:3000` with Express API routes and Vite middleware mounted together.

## License

MIT
