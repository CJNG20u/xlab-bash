import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubRepository, launchCommand, repositoryCommand } from '../server/agentCommands.ts';
import { classifyHook, safePushEndpoint } from '../server/pushEvents.ts';
import { parseTmuxSessions, quote } from '../server/proxmox.ts';

test('launcher rejects unsafe session, path and executable values', () => {
  assert.throws(() => launchCommand('x; id', '/tmp', 'bash'), /session name/);
  assert.throws(() => launchCommand('one', '/tmp/../home', 'bash'), /traversal/);
  assert.throws(() => launchCommand('one', '/tmp\nnext', 'bash'), /absolute directory/);
  assert.throws(() => launchCommand('one', '/tmp', 'bash; id'), /Unknown agent/);
  assert.throws(() => repositoryCommand('project:other'), /Invalid tmux session/);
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

  git('config', 'filter.fixture.clean', `touch ${quote(join(tmp, 'filter-ran'))}`);
  writeFileSync(join(dir, '.gitattributes'), 'tracked filter=fixture\n');
  const filtered = run(repositoryCommand('fixture'));
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.equal(filtered.stdout.split('\0')[2], '');
  assert.equal(filtered.stdout.split('\0').at(-1), '0');
  assert.notEqual(run('test -e filter-ran').status, 0);
});

test('agent matches and sanitized GitHub origin parsing', () => {
  const sessions = parseTmuxSessions('session work 1 0\npane work codex\npane work claude\npane work gemini');
  assert.deepEqual(sessions[0].agents, ['Codex', 'Claude Code', 'Gemini CLI']);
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
