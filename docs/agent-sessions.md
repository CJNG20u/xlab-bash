# Persistent Codex and Claude sessions

This is the first step toward a native Running Sessions screen in xlab-bash.
It requires no change to Proxmox itself and no extra ports.

## Prerequisites

Install tmux **inside the LXC or Linux machine where Codex/Claude runs**.
Install the desired CLI agent there. Use the same Linux account to start and
reattach to the tmux session. xlab-bash must already have an SSH route to that
machine; if you normally use `pct enter`, you can still use that route from
your computer, but browser access needs SSH reachability.

## Start a persistent agent

From the target machine or after `pct enter <CTID>`:

```bash
cd /path/to/project
tmux new -s codex
codex
```

Or use the optional helper in `scripts/xlab-agent-session.sh`:

```bash
bash scripts/xlab-agent-session.sh start codex codex /path/to/project
```

Do not run a second Codex process to resume: attach to the existing tmux session.

## Resume on your phone or computer

Connect through xlab-bash SSH or use your normal Proxmox workflow:

```bash
pct enter <CTID>
tmux attach -t codex
```

If you started as a different user, switch to that user before attaching.
The tmux socket is user-scoped. You can detach with Ctrl+B, then D, leaving
the agent running. If your browser disconnects, the tmux session continues.

List sessions with `tmux ls`. For simultaneous phone and desktop clients,
use `tmux attach -t codex` on both; be aware that they share input and may
affect terminal sizing.

## Limitations and security

- tmux cannot normally capture a Codex process that was started outside tmux.
- The existing xlab-bash Running Shells feature is **not** a remote tmux
  discovery feature. A native per-host Running Sessions UI is still pending.
- Do not expose tmux sockets over the network or run privileged Docker containers.
- Never interpolate arbitrary user-supplied shell commands into an SSH exec.
  A future session API should use the existing encrypted host vault and
  verified host keys, enforce authentication and validate session identifiers.
- The helper launches only the allowlisted `codex` or `claude` commands.
