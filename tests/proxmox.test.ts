import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import {
  containerSessionsCommand,
  containerTerminalCommand,
  listContainersCommand,
  readContainerList,
  readTmuxSessions,
} from '../server/proxmox.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'xlab-pct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = (name: string, script: string) => writeFileSync(join(dir, name), '#!/bin/sh\n' + script, { mode: 0o700 });
  bin('sh', 'exec /bin/sh "$@"');
  bin('pct', `
case "$1" in
  list)
    test "$DENY_PCT" = yes && test "$AS_SUDO" != yes && exit 1
    printf '%s\\n' 'VMID       Status     Lock         Name' \\
      '101        running                 debian-dev' \\
      '102        stopped    backup       debian-backup'
    ;;
  enter)
    test -t 0 || exit 1
    echo "Entered $2"
    ;;
  exec)
    test "$2" = 101 || { echo "container '$2' not running!" >&2; exit 255; }
    test "$3" = -- || exit 2
    shift 3
    exec "$@"
    ;;
  *) exit 2 ;;
esac`);
  bin('sudo', `test "$ALLOW_SUDO" = yes && test "$1" = -n && test "$2" = -- || exit 1
shift 2
export AS_SUDO=yes
exec "$@"`);
  bin('runuser', `test "$1" = -u && test "$2" = dev-user && test "$3" = -- || exit 1
shift 3
export TMUX_OWNER_CHECKED=yes
exec "$@"`);
  const env = { ...process.env, PATH: dir + ':/usr/bin:/bin' };
  const run = (command: string, overrides = {}) => {
    const result = spawnSync('/bin/sh', ['-c', command], { env: { ...env, ...overrides }, encoding: 'utf8' });
    if (result.error) throw result.error;
    return { code: result.status ?? undefined, stdout: result.stdout, stderr: result.stderr };
  };
  return { bin, dir, env, run };
}

test('detects pct with direct or noninteractive sudo access and parses running and stopped containers', t => {
  const { run } = fixture(t);
  for (const env of [{}, { DENY_PCT: 'yes', ALLOW_SUDO: 'yes' }]) {
    assert.deepEqual(readContainerList(run(listContainersCommand, env)), {
      proxmox: true,
      containers: [
        { id: '101', status: 'running', hostname: 'debian-dev' },
        { id: '102', status: 'stopped', hostname: 'debian-backup' },
      ],
    });
  }
  const denied = readContainerList(run(listContainersCommand, { DENY_PCT: 'yes' }));
  assert.equal(denied.proxmox, true);
  assert.match(denied.error ?? '', /cannot run pct list/);
  assert.deepEqual(readContainerList({ code: 127, stdout: '', stderr: '' }), { proxmox: false, containers: [] });
  assert.deepEqual(readContainerList({ code: 0, stdout: '', stderr: '' }), { proxmox: true, containers: [] });
});

test('runs nested tmux discovery as the requested owner and reports agent names only from pane commands', t => {
  const { bin, run } = fixture(t);
  bin('tmux', `
test "$TMUX_OWNER_CHECKED" = yes || exit 3
case "$1" in
  list-sessions) printf '%s\\n' 'session\twork\t2\t3' 'session\tclaude\t1\t0' ;;
  list-panes) printf '%s\\n' 'pane\twork\tcodex' 'pane\twork\tgemini' 'pane\twork\tcodex' 'pane\tclaude\tnode' ;;
  *) exit 2 ;;
esac`);
  assert.deepEqual(readTmuxSessions(run(containerSessionsCommand('101', 'dev-user'))), [
    { name: 'work', windows: 2, attached: true, agents: ['Codex', 'Gemini CLI'] },
    { name: 'claude', windows: 1, attached: false },
  ]);
});

test('rejects malformed container targets before building commands', () => {
  for (const id of ['101; id', '1', '-101', '0101', '1000000000', 101, ['101']]) {
    assert.throws(() => containerSessionsCommand(id, undefined), /Invalid Proxmox container ID/);
  }
  for (const user of ['--root', 'root; id', 'dev user', '', null, ['root']]) {
    assert.throws(() => containerTerminalCommand('101', user, 'codex'), /Invalid Linux username/);
  }
  for (const name of ['a;id', 'x\ny', "'\u0024(id)'", '', null, 'a'.repeat(65)]) {
    assert.throws(() => containerTerminalCommand('101', 'root', name), /Invalid tmux session name/);
  }
  assert.throws(() => containerTerminalCommand('101', 'dev-user', undefined), /root shell/);
});

test('distinguishes an empty tmux server from missing tmux and failed container access', t => {
  const { bin, run, dir } = fixture(t);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('102', undefined))), /not running/);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('101', undefined), { DENY_PCT: 'yes' })), /cannot run pct list/);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('101', undefined), { PATH: dir })), /tmux is not installed/);
  bin('tmux', 'echo "no server running on /tmp/tmux-0/default" >&2; exit 1');
  assert.deepEqual(readTmuxSessions(run(containerSessionsCommand('101', undefined))), []);
  bin('tmux', 'echo "error connecting to /tmp/tmux-0/default (Permission denied)" >&2; exit 1');
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('101', undefined))), /Permission denied/);
});

const hasPtyTools = process.platform === 'linux'
  && spawnSync('script', ['--version']).status === 0
  && spawnSync('tmux', ['-V']).status === 0;

test('connects via pct enter and attaches to an existing tmux session over a PTY', { skip: !hasPtyTools, timeout: 10000 }, async t => {
  const { bin, env, dir } = fixture(t);
  const socket = join(dir, 'tmux.sock');
  const pty = (command: string) => spawn('script', ['-qec', command, '/dev/null'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const entered = spawnSync('script', ['-qec', containerTerminalCommand('101', undefined, undefined), '/dev/null'],
    { env, encoding: 'utf8' });
  assert.equal(entered.status, 0, entered.stderr);
  assert.match(entered.stdout, /Entered 101/);

  const tmux = (...args: string[]) => {
    const result = spawnSync('tmux', ['-S', socket, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  bin('tmux', 'exec /usr/bin/tmux -S "$FIXTURE_TMUX_SOCKET" "$@"');
  Object.assign(env, { FIXTURE_TMUX_SOCKET: socket });
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'codex', 'cat');
  t.after(() => { spawnSync('tmux', ['-S', socket, 'kill-server']); });

  const client = pty(containerTerminalCommand('101', 'dev-user', 'codex'));
  t.after(() => { client.kill(); });
  const closed = once(client, 'close');
  let output = '';
  client.stdout.on('data', chunk => { output += chunk; });
  client.stderr.on('data', chunk => { output += chunk; });
  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await delay(30);
    }
    assert.fail('Timed out waiting for terminal state: ' + output);
  };
  await waitFor(() => tmux('display-message', '-p', '-t', 'codex', '#{session_attached}') === '1');
  client.stdin.write('input-from-phone\r');
  await waitFor(() => tmux('capture-pane', '-p', '-t', 'codex').includes('input-from-phone'));

  // Terminate the PTY client connection, as the app does when detaching.
  const pid = tmux('list-clients', '-F', '#{client_pid}');
  process.kill(Number(pid), 'SIGHUP');
  await closed;
  assert.equal(tmux('display-message', '-p', '-t', 'codex', '#{session_attached}'), '0');
  assert.match(tmux('capture-pane', '-p', '-t', 'codex'), /input-from-phone/);
});

test('authenticated WebSocket opens an SSH exec PTY and forwards resize for a container attachment',
  { skip: !hasPtyTools, timeout: 15000 }, async t => {
    const { default: { Server: SshServer } } = await import('ssh2');
    const { WebSocket } = await import('ws');
    const { generateKeyPairSync } = await import('node:crypto');
    const { createServer } = await import('node:net');
    const { bin, env, dir } = fixture(t);
    bin('tmux', `case "$1" in
  list-sessions) printf '%s\\n' 'session\twork\t1\t0' ;;
  list-panes) printf '%s\\n' 'pane\twork\tclaude' ;;
  attach-session)
    test "$2" = -t && test "$3" = =work && test -t 0 || exit 3
    echo tmux-client-ready
    read -r line
    printf 'pane received: %s\\n' "$line"
    ;;
  *) exit 2 ;;
esac`);
    const hostKey = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
    }).privateKey;
    let allocatedPty: { cols: number; rows: number } | undefined;
    let resizedPty: { cols: number; rows: number } | undefined;
    const ssh = new SshServer({ hostKeys: [hostKey] }, connection => {
      connection.on('error', () => {});
      connection.on('authentication', ctx => {
        if (ctx.method === 'password' && ctx.username === 'root' && ctx.password === 'test-ssh-password') ctx.accept();
        else ctx.reject(['password']);
      });
      connection.on('ready', () => connection.on('session', accept => {
        const session = accept();
        let pty = false;
        session.on('pty', (acceptPty, _, info) => {
          pty = true;
          allocatedPty = info;
          acceptPty?.();
        });
        session.on('window-change', (acceptResize, _, info) => {
          resizedPty = info;
          acceptResize?.();
        });
        session.on('exec', (acceptExec, _, { command }) => {
          const stream = acceptExec();
          const child = pty
            ? spawn('script', ['-qec', command, '/dev/null'], { env })
            : spawn('/bin/sh', ['-c', command], { env });
          child.stdin.on('error', () => {});
          stream.pipe(child.stdin);
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.on('close', code => {
            stream.exit(code ?? 1);
            stream.end();
          });
          stream.on('close', () => { child.kill(); });
        });
      }));
    });
    ssh.listen(0, '127.0.0.1');
    await once(ssh, 'listening');
    t.after(() => { ssh.close(); });
    const sshAddress = ssh.address();
    assert(sshAddress && typeof sshAddress === 'object');

    const portProbe = createServer().listen(0, '127.0.0.1');
    await once(portProbe, 'listening');
    const address = portProbe.address();
    assert(address && typeof address === 'object');
    await new Promise<void>(resolve => portProbe.close(() => resolve()));
    const base = `http://127.0.0.1:${address.port}`;
    const wsUrl = base.replace('http:', 'ws:') + '/ws/ssh';
    const app = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      env: {
        ...process.env, NODE_ENV: 'production', DATA_DIR: dir, PORT: String(address.port),
        APP_USERNAME: 'admin', APP_PASSWORD: 'test-app-password',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => { app.kill(); });
    let logs = '';
    app.stdout.on('data', chunk => { logs += chunk; });
    app.stderr.on('data', chunk => { logs += chunk; });
    const waitFor = async (predicate: () => boolean, details: () => string) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        if (predicate()) return;
        await delay(30);
      }
      assert.fail('Timed out: ' + details());
    };
    await waitFor(() => logs.includes('Listening on'), () => logs);
    assert.equal((await fetch(base + '/api/hosts/fake/containers')).status, 401);
    await assert.rejects(once(new WebSocket(wsUrl), 'open'), /401/);
    const login = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-app-password' }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const saved = await fetch(base + '/api/hosts', {
      method: 'POST', headers, body: JSON.stringify({
        name: 'Fixture PVE', host: '127.0.0.1', port: sshAddress.port,
        username: 'root', authType: 'password', password: 'test-ssh-password',
      }),
    });
    assert.equal(saved.status, 201);
    const { host } = await saved.json();
    const path = `/api/hosts/${host.id}/containers`;
    assert.equal((await fetch(base + path, { headers })).status, 502);

    const ticketResponse = await fetch(base + '/api/ws-ticket', { method: 'POST', headers });
    assert.equal(ticketResponse.status, 200);
    const { ticket } = await ticketResponse.json();
    const ws = new WebSocket(`${wsUrl}?ticket=${ticket}`);
    t.after(() => { ws.terminate(); });
    const messages: { type: string; data?: string }[] = [];
    ws.on('message', value => messages.push(JSON.parse(value.toString())));
    const send = (message: object) => ws.send(JSON.stringify(message));
    await once(ws, 'open');
    send({ type: 'connect', hostId: host.id, container: { id: '101', tmuxSession: 'work' }, cols: 77, rows: 29 });
    const diagnostics = () => JSON.stringify(messages);
    await waitFor(() => messages.some(message => message.type === 'hostkey'), diagnostics);
    send({ type: 'hostkey:decision', accept: true });
    await waitFor(() => messages.some(message => message.data?.includes('tmux-client-ready')), diagnostics);
    assert.equal(allocatedPty?.cols, 77);
    assert.equal(allocatedPty?.rows, 29);
    const containers = await fetch(base + path, { headers });
    assert.equal(containers.status, 200);
    assert.equal((await containers.json()).containers[0].hostname, 'debian-dev');
    assert.equal((await fetch(base + path + '/101/tmux?user=-bad', { headers })).status, 400);
    const nested = await fetch(base + path + '/101/tmux', { headers });
    assert.equal(nested.status, 200);
    assert.deepEqual((await nested.json()).sessions, [{ name: 'work', windows: 1, attached: false, agents: ['Claude Code'] }]);

    send({ type: 'resize', cols: 101, rows: 44 });
    await waitFor(() => resizedPty?.cols === 101, diagnostics);
    assert.equal(resizedPty?.rows, 44);
    send({ type: 'input', data: 'from-browser\r' });
    await waitFor(() => messages.some(message => message.data?.includes('pane received: from-browser')), diagnostics);
  });
