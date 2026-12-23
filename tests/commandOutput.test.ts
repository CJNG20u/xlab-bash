import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCommandOutputs, lastCommandOutputs } from '../src/lib/commandOutput.ts';

const commands = (lines: string[], count = 3) => lastCommandOutputs(lines, count).map(item => item.command);

test('copies the last three outputs in order and skips silent commands', () => {
  const lines = [
    'root@pve:~# uptime', 'up 3 days',
    'root@pve:~# pct list', 'VMID  Status', '101   running',
    'root@pve:~# cd /opt',
    'root@pve:/opt# ls', 'a', '', 'b',
    '[xlab-bash] Connection dropped. Reconnecting in 1.5s (attempt 1)...',
    'root@pve:/opt# whoami', 'root   ',
    'root@pve:/opt# half typed',
  ];
  assert.equal(
    formatCommandOutputs(lastCommandOutputs(lines, 3)),
    '$ pct list\nVMID  Status\n101   running\n\n$ ls\na\n\nb\n\n$ whoami\nroot',
  );
});

test('includes a command that is still running', () => {
  assert.deepEqual(lastCommandOutputs(['root@pve:~# journalctl -f', 'line 1', 'line 2'], 3), [
    { command: 'journalctl -f', output: 'line 1\nline 2' },
  ]);
});

test('recognizes common prompts', () => {
  for (const prompt of ['[uli@fedora ~]$ ', '(venv) uli@box:~/app$ ', 'uli@box ~/app> ', '❯ ', '~/app main ❯ ', 'bash-5.2# ', '/ # ', '$ ', '# ']) {
    assert.deepEqual(commands([`${prompt}ls -la`, 'file', prompt.trimEnd()]), ['ls -la'], prompt);
  }
});

test('comments and email addresses in output are not prompts', () => {
  const lines = ['root@pve:~# cat conf', '# a comment', '$ sample', 'mail admin@example.com', 'root@pve:~#'];
  assert.equal(lastCommandOutputs(lines, 3)[0].output, '# a comment\n$ sample\nmail admin@example.com');
});

test('returns nothing without a recognizable prompt', () => {
  assert.deepEqual(lastCommandOutputs(['some text', 'more'], 3), []);
  assert.deepEqual(lastCommandOutputs([], 3), []);
});
