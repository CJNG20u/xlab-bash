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

## Push notifications and pending approvals

Set `XLAB_PUBLIC_URL` to the application's HTTPS origin and restart xlab-bash. In **Settings → Notifications**, choose event types, enable the device, and send a test. On supported iPhones and iPads, install the PWA on the Home Screen before enabling notifications. Android browsers may limit the number of visible buttons. Tapping the notification body opens the same tmux session as **Open Session**. **Home → Pending approvals** provides the same actions in the app and works without a push subscription.

Install the hook helper or plugin manually under the target Linux account. Launch a fresh session from **Home** to receive the launcher credential. The credential expires after 30 days and authorizes only agent events and polling for that launch's own requests. Python hooks require Python 3. Targets must be able to reach the configured HTTPS origin, and the app must reach the browser push provider.

| Agent | Configuration | Remote response |
| --- | --- | --- |
| Codex | Add a synchronous `PermissionRequest` command hook to `~/.codex/hooks.json`. Use `python3 /home/user/bin/xlab-agent-event.py --interactive` and trust it in Codex where required. Keep the existing `Stop` hook for turn end. | Approve or reject supported tool requests through the hook's native decision output. [Codex hooks](https://learn.chatgpt.com/docs/hooks#permissionrequest) |
| Claude Code | Add a synchronous `PermissionRequest` command hook to `~/.claude/settings.json` with the same `--interactive` command. Keep `Stop` and `StopFailure` for existing alerts. Optionally forward `Elicitation` for manual MCP input. If you forward `PermissionRequest`, omit the `permission_prompt` notification hook to avoid duplicates. | Approve or reject a permission request through native hook output. MCP forms and questions open the terminal. [Claude Code hooks](https://code.claude.com/docs/en/hooks#permissionrequest) |
| Gemini CLI | Register `Notification` for `ToolPermission` and `AfterAgent` in `~/.gemini/settings.json`. Use `python3 /home/user/bin/xlab-agent-event.py --gemini`. | Open the terminal. The standard notification hook has no permission response channel. Gemini's separate ACP mode is outside this tmux launcher. [Gemini CLI hooks](https://geminicli.com/docs/hooks/reference/#notification) |
| OpenCode V2 | Copy `scripts/xlab-opencode.js` into a trusted project's `.opencode/plugins/` or the target user's OpenCode configuration `plugins/` directory, normally `~/.config/opencode/plugins/`. In the launcher, select **Use the installed OpenCode V2 approvals plugin (standalone)**. | The plugin listens for native permission, form, and execution events in the private OpenCode server for that tmux launch. Permission replies use the exact native session and request IDs. Forms open the terminal. OpenCode's own rejection can reject other pending permissions in the same native session. [OpenCode server plugins](https://opencode.ai/docs/build/plugins/server/) · [OpenCode permissions](https://opencode.ai/docs/permissions) |
| Bash | No agent hooks. | Respond in the terminal. |

For Codex or Claude Code, merge this entry into the existing hook configuration. Set the synchronous hook timeout to at least 55 seconds so the agent can receive the result. Gemini uses milliseconds for a configured hook timeout.

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "python3 /home/user/bin/xlab-agent-event.py --interactive",
            "timeout": 55
          }
        ]
      }
    ]
  }
}
```

Approval requests expire after 45 seconds and stop accepting decisions if their bridge stops polling. **Open Session** releases a waiting hook so the normal terminal prompt can take over. If a device is signed out, the tap opens the authenticated app flow. One-time approvals leave saved permission and sandbox configuration intact. General input, long or unavailable action details, and unsupported requests require the terminal. Enter, Continue and Stop are not offered as generic notification actions.

Approval details include the host, container ID where applicable, tmux session, launch directory, and bounded tool details. Interactive hooks may forward command arguments or resources, which can be visible on a lock screen. Use the report-only command without `--interactive` for Codex or Claude Code if you only want the tool name and a terminal link. The app forwards neither a transcript nor terminal output. A queued decision is delivered at most once, and a transport failure leaves handling with the agent. Disabling push leaves in-app approvals available. Signing out leaves the device subscribed to alerts but disables responses until authentication is restored.

## PWA updates

The app checks for service worker updates on startup, when returning to the foreground, and periodically while visible. A new worker activates and cleans obsolete Workbox precaches. Existing pages show **Update available** and stay open. **Update now** reloads after terminal tabs are closed or detached. Browser preferences, authentication storage, and discovery usernames are preserved.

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
