# AMOLED UI compatibility checklist

Production baseline: `160f0d4`. AI Studio reference: `2a8c2a4`.

| Production surface | Controls and behavior to retain | AI Studio audit |
| --- | --- | --- |
| AuthScreen and AccountSecurityPanel | Initial admin setup, sign in/out, password change, revoke all logins, enumerate/resume/end running shells, environment authentication | Vault lock and login are local UI state |
| HostsView, HostKeyModal and ContainersDialog | Host create/edit/delete, Quick Connect, address/port/user, password or key/passphrase, encryption warning, fingerprint accept/reject, host tmux discovery, Proxmox detection, LXC status/hostname, Linux username selection and persistence, container shell and existing tmux attachment | Host and container lists and sessions are fixtures. Power controls mutate local state |
| TerminalPane and workspace | Real PTY, tabs, resume/reconnect, resize, safe detach, search controls, copy/paste, font and color themes, mobile gestures | Terminal output and connection transitions are simulated |
| AgentsView and VoicePrompt | Polling, discovery errors, Linux user, CLI detection, project path and history, named launch and attach, attachment indicators, editable speech preview | Session list, activity, and launch are simulated |
| RepositoryPanel | Branch, changed files, staged and unstaged diffs, recent commits, GitHub and Actions links | Agent details use fixture Git data |
| FilesView | Verified saved host, path traversal, upload/overwrite, download, transfer progress, mkdir, rename, delete with confirmation | File entries and actions use in-memory data |
| QuickBar, DevKeyboard and KeyboardLayoutEditor | Modifiers including sticky behavior, arrows/navigation, command shortcuts, snippets, cursor scrub, key previews, haptics, adjustable keyboard, native/hidden modes, JSON import/edit/export | Touch keyboard and command helpers are simplified |
| SettingsModal, PushPreferences, PWAInstallButton and OfflineIndicator | All existing settings tabs, app accents, terminal palette, font and keyboard sizing, key feedback, snippets and layouts, push subscribe/test/disable and event preferences, installation and offline state | Local appearance preferences and partial notification UI |
| Persistence and deployment | SQLite, encrypted secrets, environment settings, PWA service worker, Docker volumes, GHCR AMD64/ARM64 | No equivalent production backend |

## Production interfaces

| Interface | Operations |
| --- | --- |
| `/api/health`, `/api/auth/*` | Health, status, setup, login, logout, change-password, logout-all |
| `/api/sessions` | List and delete by session key |
| `/api/hosts` | List/create, update/delete by ID, host tmux, containers, container tmux with Linux user |
| `/api/hosts/:id/files` | List, download, upload, mkdir, rename, delete |
| `/api/agents` | Detect tools, launch, inspect repository |
| `/api/agent-hook`, `/api/push` | Receive authenticated hook events, public push key, preferences, subscription, disable, test |
| `/api/snippets`, `/api/layouts` | List, create, update and delete |
| `/api/settings` | Read and update |
| `/api/ws-ticket`, `/ws/ssh` | Ticket issuance and origin validation, connect, attach, input, resize, host key decision, ping, close, session/replay, data, status, host key prompt, pong, errors, closed, expired and authorization revocation |

Agent identity comes from tmux process discovery. Attachment reports the presence of a tmux client. Production hooks deliver notifications and currently provide no session activity feed, so the dashboard reports activity as Unknown.

## Integration verification

The redesigned views continue to mount the production controls listed above. The workspace adds a saved-host picker for SFTP, a session filter, and repository access directly from agent cards. Direct host tmux metadata is retained in restored tabs and running-shell responses for the Detach and Git controls. Container power operations and arbitrary session termination from the AI Studio mock are outside the production interface.

The automated browser suite covers authentication, navigation, a real xterm instance connected through the WebSocket bridge to a loopback SSH fixture, SSH fingerprint approval, persisted accents, file browser entry, viewport widths, and service-worker registration. The backend suite exercises the remaining local API, Git, tmux, and Proxmox fixtures. Live host, device-specific, and deployment checks are listed in [Verification notes](agent-sessions.md#verification-notes).
