import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubRepository, launchCommand, probeTools, repositoryCommand } from '../server/agentCommands.ts';
import { classifyHook, safePushEndpoint } from '../server/pushEvents.ts';
import { parseTmuxSessions, quote } from '../server/proxmox.ts';

test('launcher rejects unsafe session, path and executable values', () => {
  assert.throws(() => launchCommand('x; id', '/tmp', 'bash'), /session name/);
  assert.throws(() => launchCommand('one', '/tmp/../home', 'bash'), /traversal/);
  assert.throws(() => launchCommand('one', '/tmp\nnext', 'bash'), /absolute directory/);
  assert.throws(() => launchCommand('one', '/tmp', 'bash; id'), /Unknown agent/);
  assert.throws(() => repositoryCommand('project:other'), /Invalid tmux session/);
});

test('detects executable OpenCode through PATH and user-local installation directories', t => {
  const home = mkdtempSync(join(tmpdir(), 'xlab opencode-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const custom = join(home, 'custom');
  const path = join(home, 'path');
  const env = { PATH: path, HOME: home, XDG_BIN_DIR: custom };
  const run = (command: string) => spawnSync('/bin/sh', ['-c', command], { env, encoding: 'utf8' });
  assert.equal(run(probeTools).stdout, '');
  assert.equal(run(launchCommand('open', home, 'opencode')).status, 127);
  for (const directory of [path, custom, join(home, '.opencode/bin'), join(home, '.local/bin'), join(home, 'bin')]) {
    mkdirSync(directory, { recursive: true });
    const executable = join(directory, 'opencode');
    writeFileSync(executable, '#!/bin/sh\n', { mode: 0o644 });
    assert.equal(run(probeTools).stdout, '');
    rmSync(executable);
    writeFileSync(executable, '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(run(probeTools).stdout, 'opencode\n');
    rmSync(executable);
  }
});

test('isolated tmux launch preserves literal cwd, rejects duplicates and reads Git without editing the index', t => {
  const tmux = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout?.trim();
  if (!tmux) { t.skip('tmux is unavailable'); return; }
  const tmp = mkdtempSync(join(tmpdir(), 'xlab-agent-test-'));
  const sock = join(tmp, 'tmux.sock');
  const dir = join(tmp, "project ' \$(touch escaped) #{session_name}");
  mkdirSync(dir);
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nexec ${quote(tmux)} -f /dev/null -S ${quote(sock)} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'env'), '#!/bin/sh\nexec /usr/bin/env "$@"\n', { mode: 0o755 });
  const env = { ...process.env, HOME: tmp, PATH: `${bin}:${process.env.PATH}` };
  const run = (command: string) => spawnSync('sh', ['-c', command], { cwd: tmp, env, encoding: 'utf8' });
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8' });
  t.after(() => {
    spawnSync(tmux, ['-S', sock, 'kill-server'], { env });
    rmSync(tmp, { recursive: true, force: true });
  });

  git('init', '-b', 'work');
  writeFileSync(join(dir, 'tracked'), 'original\n');
  git('add', 'tracked');
  git('-c', 'user.email=fixture@example.test', '-c', 'user.name=Fixture', 'commit', '-m', 'Initial');
  git('remote', 'add', 'origin', 'git@github.com:example/project.git');
  writeFileSync(join(dir, 'tracked'), 'edited\n');
  const launched = run(launchCommand('fixture', dir, 'bash'));
  assert.equal(launched.status, 0, launched.stderr);
  const duplicate = run(launchCommand('fixture', dir, 'bash'));
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /duplicate session/);
  const result = run(repositoryCommand('fixture'));
  assert.equal(result.status, 0, result.stderr);
  const [root, branch, status, commits, remote, unstaged, staged] = result.stdout.split('\0');
  assert.equal(root.trimEnd(), dir);
  assert.equal(branch.trim(), 'work');
  assert.match(status, / M tracked/);
  assert.match(commits, /Initial/);
  assert.equal(githubRepository(remote), 'example/project');
  assert.match(unstaged, /\+edited/);
  assert.equal(staged, '');
  assert.equal(git('diff', '--cached'), '');
  assert.notEqual(run(repositoryCommand('fix')).status, 0);
  assert.notEqual(run('test -e escaped').status, 0);

  const openCodeHome = join(tmp, 'OpenCode home');
  const openCodeBin = join(openCodeHome, '.opencode', 'bin');
  const marker = join(tmp, 'opencode-launch');
  mkdirSync(openCodeBin, { recursive: true });
  writeFileSync(join(openCodeBin, 'opencode'), `#!/bin/sh\nprintf "%s\\n" "$PWD" "${'$'}{0%/*}" > ${quote(marker)}\nexec /bin/sleep 60\n`, { mode: 0o755 });
  const openCode = run(`export HOME=${quote(openCodeHome)} PATH=${quote(bin)}
${launchCommand('open', dir, 'opencode')}`);
  assert.equal(openCode.status, 0, openCode.stderr);
  assert.equal(run(`tmux display-message -p -t '=open:' '#{pane_current_path}'`).stdout.trimEnd(), dir);
  assert.equal(run('tmux has-session -t =open').status, 0);
  // Wait for the pane to run the executable before reading its recorded working directory.
  const ready = run(`for attempt in 1 2 3 4 5; do test -s ${quote(marker)} && exit 0; sleep 0.1; done; exit 1`);
  assert.equal(ready.status, 0, ready.stderr);
  assert.equal(readFileSync(marker, 'utf8'), `${dir}\n${openCodeBin}\n`);

  git('config', 'filter.fixture.clean', `touch ${quote(join(tmp, 'filter-ran'))}`);
  writeFileSync(join(dir, '.gitattributes'), 'tracked filter=fixture\n');
  const filtered = run(repositoryCommand('fixture'));
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.equal(filtered.stdout.split('\0')[2], '');
  assert.equal(filtered.stdout.split('\0').at(-1), '0');
  assert.notEqual(run('test -e filter-ran').status, 0);
});

test('agent matches and sanitized GitHub origin parsing', () => {
  const sessions = parseTmuxSessions([
    'session work 1 0', 'pane work codex', 'pane work claude', 'pane work gemini',
    'pane work opencode', 'pane work opencode.exe',
    'session opencode 1 0', 'pane opencode opencode-helper',
    'session packaged 1 0', 'pane packaged opencode.exe',
  ].join('\n'));
  assert.deepEqual(sessions[0].agents, ['Codex', 'Claude Code', 'Gemini CLI', 'OpenCode']);
  assert.equal(sessions[1].agents, undefined);
  assert.deepEqual(sessions[2].agents, ['OpenCode']);
  assert.equal(githubRepository('https://github.com/owner/repo.git'), 'owner/repo');
  assert.equal(githubRepository('https://token@github.com/owner/repo.git'), undefined);
  assert.equal(githubRepository('https://github.com.example.test/owner/repo.git'), undefined);
  assert.equal(githubRepository('git@github.com:owner/...git'), undefined);
});

test('only documented hook metadata and known HTTPS push providers are accepted', () => {
  assert.equal(classifyHook('codex', 'Stop', undefined), 'finished');
  assert.equal(classifyHook('codex', 'PermissionRequest', undefined), 'approval');
  assert.equal(classifyHook('claude', 'StopFailure', undefined), 'error');
  assert.equal(classifyHook('claude', 'Notification', 'idle_prompt'), undefined);
  assert.equal(classifyHook('gemini', 'AfterAgent', undefined), 'finished');
  assert.equal(classifyHook('gemini', 'Notification', 'ToolPermission'), 'approval');
  assert.equal(classifyHook('gemini', 'Notification', 'anything'), undefined);
  assert.equal(safePushEndpoint('https://fcm.googleapis.com/fcm/send/device'), true);
  assert.equal(safePushEndpoint('https://web.push.apple.com/device'), true);
  for (const endpoint of ['http://fcm.googleapis.com/token', 'https://127.0.0.1/token',
    'https://fcm.googleapis.com@localhost/token', 'https://fcm.googleapis.com.example.test/token',
    'https://fcm.googleapis.com:8022/token']) assert.equal(safePushEndpoint(endpoint), false);
});
