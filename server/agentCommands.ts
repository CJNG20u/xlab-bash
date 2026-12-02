import { quote, validTmuxName } from './proxmox.ts';
import { agentTools, isAgentTool, type AgentTool } from '../src/types/index.ts';

// Use the target account's PATH first, then the OpenCode installer's common user directories.
const findOpenCode = `for directory in "${'$'}{XDG_BIN_DIR:-}" "${'$'}{HOME:+$HOME/.opencode/bin}" "${'$'}{HOME:+$HOME/.local/bin}" "${'$'}{HOME:+$HOME/bin}"; do
  if test -n "$directory"; then PATH="${'$'}{PATH:+$PATH:}$directory"; fi
done
export PATH
opencode_path=$(command -v opencode) && test -f "$opencode_path" && test -x "$opencode_path"`;

export const probeTools = agentTools.map(tool =>
  `if ${tool === 'opencode' ? `( ${findOpenCode} )` : `command -v ${tool} >/dev/null 2>&1`}; then printf '%s\\n' ${tool}; fi`,
).join('\n');

export function launchCommand(session: unknown, path: unknown, tool: unknown,
  environment: (session: string, tool: AgentTool, path: string) => Record<string, string> = () => ({}),
  openCodeBridge = false): string {
  if (!validTmuxName(session)) throw new Error('Use 1–64 letters, digits, underscores or hyphens for the session name.');
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 ||
      /[\x00-\x1f\x7f]/.test(path) || path.split('/').includes('..')) {
    throw new Error('Enter an absolute directory without parent traversal.');
  }
  if (!isAgentTool(tool)) throw new Error('Unknown agent.');
  if (openCodeBridge && tool !== 'opencode') throw new Error('The OpenCode bridge requires OpenCode.');
  const variables = Object.entries(environment(session, tool, path)).map(([key, value]) => quote(`${key}=${value}`));
  if (openCodeBridge) variables.push('XLAB_OPENCODE_STANDALONE=1');
  const lookup = tool === 'opencode' ? findOpenCode : `command -v ${tool} >/dev/null 2>&1`;
  const resolvePath = tool === 'opencode'
    ? 'case "$opencode_path" in /*) ;; *) opencode_path="$PWD/$opencode_path" ;; esac\n'
    : '';
  const command = tool === 'opencode' ? ['"PATH=$PATH"', '"$opencode_path"'] : [tool];
  return `unset TMUX TMUX_TMPDIR CDPATH
{ ${lookup}
} || { echo 'Selected CLI is unavailable in the remote PATH.' >&2; exit 127; }
${resolvePath}cd ${quote(path)} 2>/dev/null || exit 66
exec tmux new-session -d -s ${quote(session)} env ${[...variables, ...command].join(' ')}${tool === 'bash' ? ' -i' : openCodeBridge ? ' --standalone' : ''}`;
}

export function repositoryCommand(session: unknown): string {
  if (!validTmuxName(session)) throw new Error('Invalid tmux session name.');
  return `unset TMUX TMUX_TMPDIR CDPATH GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export LC_ALL=C GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0
cwd=$(tmux display-message -p -t ${quote('=' + session + ':')} '#{pane_current_path}' && printf '.') || exit $?
cwd=${'$'}{cwd%.}
cwd=${'$'}{cwd%?}
case "$cwd" in /*) ;; *) exit 2 ;; esac
cd "$cwd" || exit $?
gitro() {
  git --no-pager -c core.fsmonitor=false -c core.untrackedCache=false "$@"
}
gitro rev-parse --show-toplevel || exit $?
printf '\\0'
gitro symbolic-ref --quiet --short HEAD || gitro rev-parse --short HEAD
printf '\\0'
filter_config=0
gitro config --get-regexp '^filter[.].*[.](clean|process)$' >/dev/null 2>&1 || filter_config=$?
if test "$filter_config" -eq 1; then
  gitro status --porcelain=v1 --ignore-submodules=all | head -c 12000
fi
printf '\\0'
gitro log -8 --oneline --no-decorate | head -c 8000
printf '\\0'
gitro config --get remote.origin.url | head -c 2048
printf '\\0'
if test "$filter_config" -eq 1; then
  gitro diff --no-ext-diff --no-textconv --ignore-submodules=all | head -c 18000
fi
printf '\\0'
gitro diff --cached --no-ext-diff --no-textconv --ignore-submodules=all | head -c 18000
printf '\\0%s' "$filter_config"`;
}

export function githubRepository(remote: string): string | undefined {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+)\/([\w.-]+)$/.exec(remote.trim());
  const repo = match?.[2].replace(/\.git$/, '');
  if (!repo || repo === '.' || repo === '..') return;
  return `${match![1]}/${repo}`;
}
