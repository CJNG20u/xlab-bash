# Remote agent sessions

The Agents dashboard discovers tmux sessions on saved SSH hosts and running Proxmox containers. SSH hosts must have a previously verified host key. For containers, the saved host’s SSH account must be able to use Proxmox `pct`. Install tmux and the desired CLI using your normal target-machine setup. Launch and attach as the same Linux account so both operations use the same tmux socket.

Choose **OpenCode** in **New Session** to launch it in the selected repository directory. Detection checks the target user's command PATH and the user-local locations `$XDG_BIN_DIR`, `~/.opencode/bin`, `~/.local/bin`, and `~/bin`. Use **Attach** to return to an OpenCode session still running in tmux.

You can also start tmux on the target and attach from xlab-bash. This is useful when your CLI comes from a version manager loaded only by an interactive shell.

```sh
cd /path/to/project
tmux new -s work
codex
```

Use **Detach** in the terminal header, or tmux’s normal Ctrl+B, D binding, to leave the session running. Concurrent tmux clients share input and may affect terminal sizing. xlab-bash discovers sessions on the default tmux socket whose names contain only letters, digits, underscores, or hyphens. Labels rely on pane process names and may be missing for wrapper processes.

## Push notifications

1. Deploy the production app behind HTTPS. Set `XLAB_PUBLIC_URL` to the HTTPS origin, such as `https://terminal.example.com`, and restart xlab-bash. Keep the existing data volume so the encrypted VAPID key and device subscriptions survive upgrades.
2. Open **Agents → Push notifications**. Choose event types, enable the device, and send a test. On supported iPhones and iPads, install the PWA on the Home Screen and request permission from the installed app. Browser and OS notification settings determine whether delivery works when the PWA is closed. Signing out of the app leaves the device opted in. Use **Disable on this device** to stop delivery.
3. Copy `scripts/xlab-agent-event.py` to a trusted absolute path readable by the target Linux user. The target needs Python 3 and must be able to make an HTTPS request to the same app origin. The app server needs outbound HTTPS to browser push services. VAPID identifies your instance, with delivery handled by the browser’s push provider.
4. Add the command hook described below to the agent’s existing configuration, merging entries with your existing hooks. Replace `/home/user/bin/xlab-agent-event.py` with the target path. Launch a new session from **Agents** to inherit the per-session hook URL and credential. The credential lasts 30 days and authorizes only hook events. Older or manually started tmux sessions lack that launcher-provided context.

| Agent | Lifecycle events | Configuration and hook command |
| --- | --- | --- |
| Codex | `Stop` for turn end and `PermissionRequest` for approval | Add both to the `hooks` object in `~/.codex/hooks.json`. Review and trust the hook in Codex where required. Use `python3 /home/user/bin/xlab-agent-event.py`. [Codex hooks](https://learn.chatgpt.com/docs/hooks) |
| Claude Code | `Stop` for turn end, `PermissionRequest` for approval, and `StopFailure` for API errors | Add the events to the `hooks` object in `~/.claude/settings.json`. Use `python3 /home/user/bin/xlab-agent-event.py`. [Claude Code hooks](https://code.claude.com/docs/en/hooks) |
| Gemini CLI | `AfterAgent` for turn end and `Notification` of type `ToolPermission` for approval | Add both events to the `hooks` object in `~/.gemini/settings.json`. Use `python3 /home/user/bin/xlab-agent-event.py --gemini`. [Gemini CLI hooks](https://geminicli.com/docs/hooks/reference/) |

Add each event using the command-hook shape below. Gemini uses milliseconds for a configured timeout. The helper sets its own short network timeout.

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "python3 /home/user/bin/xlab-agent-event.py" }
        ]
      }
    ]
  }
}
```

Alerts reflect structured hook events. A turn ending is neither a test result nor a guarantee that the requested work succeeded. Claude’s API-failure hook is the supported error signal. Codex and Gemini error alerts and CLI crashes are currently unsupported. xlab-bash does not guess from terminal text, capture transcripts, or send hook input, prompt text, repository paths, or terminal output in notifications. A notification tap opens the session after authentication if it still exists.

OpenCode push alerts in xlab-bash are currently unsupported. OpenCode's event API exposes structured events such as `permission.asked`, `session.execution.succeeded`, and `session.execution.failed`. It also offers an experimental server plugin push hook. OpenCode can share a background service across CLI clients, so a bridge would need to correlate the native session ID with the tmux session before forwarding an alert. An idle event alone does not establish a successful turn. [OpenCode event API](https://opencode.ai/docs/api) · [Server plugin hooks](https://opencode.ai/docs/build/plugins/server/) · [CLI background service](https://opencode.ai/docs/cli/)

## Docker upgrades

From the existing deployment directory, keep `.env` and the mounted `./data` directory in place. For source builds on `main`:

```sh
git pull --ff-only origin main
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
docker compose ps
```

If you deploy the published image, use `docker compose pull` followed by `docker compose up -d` once the image for the commit is available. Set optional `XLAB_PUBLIC_URL` and `GITHUB_ACTIONS_TOKEN` in the existing private `.env` before recreating the app container. The existing HTTPS reverse proxy and application port serve the hook endpoint and PWA. Remote tmux sessions outlive app restarts. Keep the public HTTPS endpoint reachable from your agent hosts if you enable hooks.

## Verification notes

Run the TypeScript check, production build, and isolated API/SSH/tmux tests with:

```sh
npm run lint
npm run build
npm test
```

The optional Chromium regression uses a disposable SQLite database and loopback SSH server. Install Playwright in a temporary directory and run it from the repository root after building:

```sh
browser_tools=$(mktemp -d)
npm install --prefix "$browser_tools" playwright
"$browser_tools/node_modules/.bin/playwright" install chromium
NODE_PATH="$browser_tools/node_modules" node tests/workspace.browser.mjs
```

The browser suite checks login, agent identity and attachment, persisted accent settings, fingerprint verification, terminal preservation across navigation, file browser entry, responsive layouts, and PWA registration. The host’s tmux session listing is supplied by a browser fixture. Backend regression tests exercise isolated local tmux and Git fixtures plus a simulated Proxmox target. Real Proxmox, installed AI agents, private GitHub Actions access, physical-device microphone permission, and end-to-end mobile push delivery require a configured deployment.
