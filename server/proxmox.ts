import type { ProxmoxContainer, TmuxSession } from '../src/types/index.ts';

export const validTmuxName = (name: unknown): name is string =>
  typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name);

export function validateContainerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{2,8}$/.test(value)) {
    throw new Error('Invalid Proxmox container ID.');
  }
  return value;
}

export function validateContainerUser(value: unknown = 'root'): string {
  if (typeof value !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,31}$/.test(value)) {
    throw new Error('Invalid Linux username.');
  }
  return value;
}

// The SSH server invokes its login shell with -c. Quote each argument, including
// the fixed script passed to the container shell, at that boundary.
export const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";

const selectPct = `if command -v pct >/dev/null 2>&1; then
  pct_path=pct
elif test -x /usr/sbin/pct; then
  pct_path=/usr/sbin/pct
else
  echo 'Proxmox pct is unavailable on this host.' >&2
  exit 127
fi
pct_run() {
  if test "$use_sudo" = yes; then sudo -n -- "$pct_path" "$@"; else "$pct_path" "$@"; fi
}
use_sudo=no
if ! pct_run list </dev/null 2>/dev/null; then
  use_sudo=yes
  pct_run list </dev/null 2>/dev/null || {
    echo 'The saved SSH account cannot run pct list. Use an account with Proxmox container access.' >&2
    exit 77
  }
fi`;

export const listContainersCommand = selectPct;

function containerCommand(id: unknown, action: 'enter' | 'exec', args: string[] = []): string {
  const ctid = validateContainerId(id);
  const command = [action, ctid, ...args].map(quote).join(' ');
  return `{ ${selectPct}
} >/dev/null
if test "$use_sudo" = yes; then
  exec sudo -n -- "$pct_path" ${command}
fi
exec "$pct_path" ${command}`;
}

function asContainerUser(user: string, args: string[]): string[] {
  return user === 'root' ? args : ['runuser', '-u', user, '--', ...args];
}

export function containerScriptCommand(id: unknown, user: unknown, script: string): string {
  return containerCommand(id, 'exec', ['--', ...asContainerUser(validateContainerUser(user), [
    'env', '-u', 'TMUX', '-u', 'TMUX_TMPDIR', 'sh', '-c', script,
  ])]);
}

export function containerTerminalCommand(id: unknown, user: unknown, session: unknown): string {
  const owner = validateContainerUser(user);
  if (session === undefined) {
    if (owner !== 'root') throw new Error('Container Connect opens a root shell.');
    return containerCommand(id, 'enter');
  }
  if (!validTmuxName(session)) throw new Error('Invalid tmux session name.');
  return containerCommand(id, 'exec', ['--', ...asContainerUser(owner, [
    'env', '-u', 'TMUX', '-u', 'TMUX_TMPDIR', 'TERM=xterm-256color',
    'tmux', 'attach-session', '-t', `=${session}`,
  ])]);
}

const sessionFormat = 'session #{session_name} #{session_windows} #{session_attached}';
const paneFormat = 'pane #{session_name} #{pane_current_command}';

export const tmuxListScript = `export LC_ALL=C
command -v tmux >/dev/null 2>&1 || { echo 'tmux is not installed for this user.' >&2; exit 127; }
tmux list-sessions -F ${quote(sessionFormat)} || exit $?
tmux list-panes -a -F ${quote(paneFormat)} 2>/dev/null || true`;

export function containerSessionsCommand(id: unknown, user: unknown): string {
  const ctid = validateContainerId(id);
  const owner = validateContainerUser(user);
  const runTmux = ['exec', ctid, '--', ...asContainerUser(owner, [
    'env', '-u', 'TMUX', '-u', 'TMUX_TMPDIR', 'LC_ALL=C', 'tmux',
  ])].map(quote).join(' ');
  return `{ ${selectPct}
} >/dev/null
pct_run ${runTmux} list-sessions -F ${quote(sessionFormat)} </dev/null || exit $?
pct_run ${runTmux} list-panes -a -F ${quote(paneFormat)} </dev/null 2>/dev/null || true`;
}

export function parseContainers(output: string): ProxmoxContainer[] {
  const containers: ProxmoxContainer[] = [];
  let nameColumn = -1;
  for (const row of output.split('\n')) {
    if (/^\s*VMID\s+Status\s+Lock\s+Name\b/.test(row)) {
      nameColumn = row.indexOf('Name');
      continue;
    }
    const [id, status, ...columns] = row.trim().split(/\s+/);
    if (/^[1-9][0-9]{2,8}$/.test(id) && (status === 'running' || status === 'stopped')) {
      const hostname = nameColumn >= 0 ? row.slice(nameColumn).trim() : columns.at(-1) ?? '';
      containers.push({ id, status, hostname });
    }
  }
  return containers;
}

const agents = new Map([
  ['codex', 'Codex'],
  ['claude', 'Claude Code'],
  ['gemini', 'Gemini CLI'],
  ['opencode', 'OpenCode'],
  ['opencode.exe', 'OpenCode'],
]);

export function parseTmuxSessions(output: string): TmuxSession[] {
  const sessions = new Map<string, TmuxSession>();
  for (const row of output.split(/\r?\n/)) {
    const [kind, name, value, attached, extra] = row.trim().split(/[ \t]+/);
    if (!validTmuxName(name)) continue;
    if (kind === 'session' && extra === undefined && /^\d+$/.test(value) && /^\d+$/.test(attached)) {
      sessions.set(name, { name, windows: Number(value), attached: Number(attached) > 0 });
    } else if (kind === 'pane' && attached === undefined) {
      const session = sessions.get(name);
      const agent = agents.get(value);
      if (session && agent && !session.agents?.includes(agent)) {
        (session.agents ??= []).push(agent);
      }
    }
  }
  return [...sessions.values()];
}

export interface RemoteResult { code: number | undefined; stdout: string; stderr: string }

export function readContainerList(result: RemoteResult) {
  if (result.code === 0) return { proxmox: true, containers: parseContainers(result.stdout) };
  if (result.code === 127) return { proxmox: false, containers: [] };
  if (result.code === 77) return { proxmox: true, containers: [], error: result.stderr.trim() };
  throw new Error(result.stderr.trim() || 'Unable to list Proxmox containers.');
}

export function readTmuxSessions(result: RemoteResult): TmuxSession[] {
  if (result.code === 0) {
    const sessions = parseTmuxSessions(result.stdout);
    if (sessions.length) return sessions;
    throw new Error(result.stderr.trim() || 'tmux returned no recognizable session rows.');
  }
  const error = result.stderr.trim() || result.stdout.trim();
  if (result.code === 1 && /^(?:no server running on [^\r\n]+|no sessions|error connecting to [^\r\n]+ \(No such file or directory\))$/.test(error)) {
    return [];
  }
  throw new Error(error || (result.code === undefined
    ? 'The remote tmux command closed without an exit status.'
    : `The remote tmux command failed (exit ${result.code}).`));
}
