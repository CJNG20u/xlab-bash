#!/usr/bin/env bash
# Optional helper to run Codex/Claude inside persistent tmux sessions.
# Run this on the machine/container hosting the CLI agent, not the xlab-bash Docker container.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  xlab-agent-session.sh start <session-name> <codex|claude> [project-directory]
  xlab-agent-session.sh attach <session-name>
  xlab-agent-session.sh list
  xlab-agent-session.sh detach <session-name>

Start creates a detached tmux session and launches the chosen agent in it.
Attach connects to that same session from any terminal as the same Linux user.
Detach disconnects all clients without stopping the agent.
EOF
}

command -v tmux >/dev/null || { echo 'tmux is not installed on this host.' >&2; exit 1; }
action="${1:-}"
case "$action" in
  list)
    tmux list-sessions -F '#{session_name}\t#{session_attached}\t#{session_windows}' || true
    ;;
  start)
    name="${2:-}"
    agent="${3:-}"
    directory="${4:-$PWD}"
    [[ "$name" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || { echo 'Invalid session name.' >&2; exit 2; }
    case "$agent" in codex|claude) ;; *) echo 'Agent must be codex or claude.' >&2; exit 2 ;; esac
    command -v "$agent" >/dev/null || { echo "$agent is not installed." >&2; exit 1; }
    [[ -d "$directory" ]] || { echo 'Project directory not found.' >&2; exit 1; }
    if tmux has-session -t "=$name" 2>/dev/null; then
      echo "Session $name already exists; attaching."
    else
      tmux new-session -d -s "$name" -c "$directory" -- "$agent"
    fi
    tmux attach-session -t "=$name"
    ;;
  attach)
    [[ -n "${2:-}" ]] || { usage; exit 2; }
    tmux attach-session -t "=${2}"
    ;;
  detach)
    [[ -n "${2:-}" ]] || { usage; exit 2; }
    tmux detach-client -s "=${2}"
    ;;
  *) usage; exit 2 ;;
esac
