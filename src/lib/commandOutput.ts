/**
 * Finds the most recent command outputs in terminal text by looking for shell prompts.
 * Works on what is on screen, so nothing has to be installed on the remote host.
 */

const PROMPTS = [
  // root@pve:~#   [user@host ~]$   (venv) user@host:~$   user@host ~>
  /^(?:\([^)]*\)\s*)*\[?[\w.-]+@[\w.-]+[\s:].*?[#$%>❯➜](?:\s+|$)/,
  // starship / oh-my-zsh:  ❯ ls   ~/app main ❯ ls   ➜  ~ ls
  /^(?:\S.{0,80}?\s)?[❯➜λ](?:\s+|$)/,
  // bash-5.2#   sh-5.1$
  /^(?:ba|z|da|a|k)?sh-[\d.]+[#$](?:\s+|$)/,
  // Alpine containers:  / #   ~ #   /app $
  /^[~/]\S* [#$](?:\s+|$)/,
];
// Just "$ " or "# ". Also how comments and docs look, so it only counts
// when the prompt waiting at the cursor looks like this too.
const BARE_PROMPT = /^[#$%](?:\s+|$)/;

// Lines the app itself prints into the terminal
const APP_LINE = /^\[(?:xlab-bash|SSH Error|Session Closed)\] /;

export interface CommandOutput {
  command: string;
  output: string;
}

/** `lines` are unwrapped terminal lines, ending with the one the cursor is on. */
export function lastCommandOutputs(lines: string[], count: number): CommandOutput[] {
  const last = lines[lines.length - 1] ?? '';
  const prompts = BARE_PROMPT.test(last) ? [...PROMPTS, BARE_PROMPT] : PROMPTS;
  const found: CommandOutput[] = [];
  let block: string[] = [];

  for (let i = lines.length - 1; i >= 0 && found.length < count; i--) {
    const line = lines[i].trimEnd();
    if (APP_LINE.test(line)) continue;
    const prompt = prompts.map((re) => re.exec(line)).find(Boolean);
    if (!prompt) {
      block.push(line);
      continue;
    }
    const command = line.slice(prompt[0].length).trim();
    const output = block.reverse().join('\n').replace(/^\n+|\n+$/g, '');
    block = [];
    // Commands that printed nothing (cd, export...) don't use up a slot
    if (command && output) found.push({ command, output });
  }
  return found.reverse();
}

export function formatCommandOutputs(items: CommandOutput[]): string {
  return items.map(({ command, output }) => `$ ${command}\n${output}`).join('\n\n');
}
