import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { api } from '../src/lib/api.ts';
import { probeTools } from '../server/agentCommands.ts';
import {
  containerSessionsCommand,
  containerScriptCommand,
  containerTerminalCommand,
  listContainersCommand,
  readContainerList,
  readTmuxSessions,
} from '../server/proxmox.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'xlab-pct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = (name: string, script: string) => writeFileSync(join(dir, name), '#!/bin/sh\n' + script, { mode: 0o700 });
  bin('env', 'exec /usr/bin/env "$@"');
  bin('pct', `
case "$1" in
  list)
    test "$DENY_PCT" = yes && test "$AS_SUDO" != yes && exit 1
    printf '%s\\n' 'VMID       Status     Lock         Name' \\
      '113        running                 cli' \\
      '102        stopped    backup       debian-backup'
    ;;
  enter)
    test -t 0 || exit 1
    echo "Entered $2"
    ;;
  exec)
    test "$2" = 113 || { echo "container '$2' not running!" >&2; exit 255; }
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
  bin('runuser', `test "$1" = -u && test "$2" = uli && test "$3" = -- || exit 1
shift 3
export TMUX_OWNER_CHECKED=yes
if test -n "$FIXTURE_USER_HOME"; then export HOME="$FIXTURE_USER_HOME"; fi
exec "$@"`);
  const env = { ...process.env, PATH: dir + ':/usr/bin:/bin' };
  const run = (command: string, overrides = {}) => {
    const result = spawnSync('/bin/sh', ['-c', command], { env: { ...env, ...overrides }, encoding: 'utf8' });
    if (result.error) throw result.error;
    return { code: result.status ?? undefined, stdout: result.stdout, stderr: result.stderr };
  };
  return { bin, dir, env, run };
}

test('probes OpenCode in the selected container owner’s home', t => {
  const { bin, dir, run } = fixture(t);
  bin('sh', 'exec /bin/sh "$@"');
  const home = join(dir, 'container home');
  const localBin = join(home, '.opencode', 'bin');
  mkdirSync(localBin, { recursive: true });
  writeFileSync(join(localBin, 'opencode'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  const env = { PATH: dir, HOME: dir, FIXTURE_USER_HOME: home, XDG_BIN_DIR: '' };
  const result = run(containerScriptCommand('113', 'uli', probeTools), env);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.split('\n').includes('opencode'));
  assert.ok(!run(containerScriptCommand('113', 'root', probeTools), env).stdout.split('\n').includes('opencode'));
});

test('detects pct with direct or noninteractive sudo access and parses running and stopped containers', t => {
  const { run } = fixture(t);
  for (const env of [{}, { DENY_PCT: 'yes', ALLOW_SUDO: 'yes' }]) {
    assert.deepEqual(readContainerList(run(listContainersCommand, env)), {
      proxmox: true,
      containers: [
        { id: '113', status: 'running', hostname: 'cli' },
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

test('runs formatted tmux discovery as the requested owner and accepts mixed whitespace and CRLF', t => {
  const { bin, run } = fixture(t);
  bin('tmux', `
test "$TMUX_OWNER_CHECKED" = yes || exit 3
case "$1" in
  list-sessions)
    test "$2" = -F && test "$3" = 'session #{session_name} #{session_windows} #{session_attached}' || exit 4
    printf '  session\\tcodex  1\\t2  \\r\\n session claude 1 0\\r\\n'
    ;;
  list-panes) printf '%s\\n' 'pane\tcodex\tcodex' ' pane  codex gemini' 'pane\tcodex\tcodex' 'pane\tclaude\tnode' 'pane\tclaude\topencode' ;;
  *) exit 2 ;;
esac`);
  for (const env of [{}, { DENY_PCT: 'yes', ALLOW_SUDO: 'yes' }]) {
    assert.deepEqual(readTmuxSessions(run(containerSessionsCommand('113', 'uli'), env)), [
      { name: 'codex', windows: 1, attached: true, agents: ['Codex', 'Gemini CLI'] },
      { name: 'claude', windows: 1, attached: false, agents: ['OpenCode'] },
    ]);
  }
});

test('sessions API client sends the container owner and distinguishes sessions from response errors', async t => {
  const sessions = [{ name: 'codex', windows: 1, attached: true }];
  const responses = [
    Response.json({ sessions }),
    Response.json({ error: 'Unable to run pct exec.' }, { status: 502 }),
    Response.json({ sessions: [{ name: 'codex' }] }),
    new Response('<html>App shell</html>', { headers: { 'Content-Type': 'text/html' } }),
  ];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/hosts/pve/containers/113/tmux?user=uli');
    return responses.shift();
  });
  assert.deepEqual(await api.listContainerSessions('pve', '113', 'uli'), { sessions });
  await assert.rejects(api.listContainerSessions('pve', '113', 'uli'), /Unable to run pct exec/);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(api.listContainerSessions('pve', '113', 'uli'), /invalid container sessions response/);
  }
});

test('rejects malformed container targets before building commands', () => {
  for (const id of ['113; id', '1', '-101', '0101', '1000000000', 101, ['113']]) {
    assert.throws(() => containerSessionsCommand(id, undefined), /Invalid Proxmox container ID/);
  }
  for (const user of ['--root', 'root; id', 'dev user', '', null, ['root']]) {
    assert.throws(() => containerTerminalCommand('113', user, 'codex'), /Invalid Linux username/);
  }
  for (const name of ['a;id', 'x\ny', "'\u0024(id)'", '', null, 'a'.repeat(65)]) {
    assert.throws(() => containerTerminalCommand('113', 'root', name), /Invalid tmux session name/);
  }
  assert.throws(() => containerTerminalCommand('113', 'uli', undefined), /root shell/);
});

test('distinguishes an empty tmux server from missing tmux and failed container access', t => {
  const { bin, run, dir } = fixture(t);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('102', undefined))), /not running/);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('113', undefined), { DENY_PCT: 'yes' })), /cannot run pct list/);
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('113', undefined), { PATH: dir })), /tmux.*(?:No such file|not found)/);
  bin('tmux', 'echo "no server running on /tmp/tmux-0/default" >&2; exit 1');
  assert.deepEqual(readTmuxSessions(run(containerSessionsCommand('113', undefined))), []);
  assert.deepEqual(readTmuxSessions({ code: 1, stdout: 'no sessions\r\n', stderr: '' }), []);
  assert.throws(() => readTmuxSessions({ code: 0, stdout: 'unexpected output\r\n', stderr: '' }), /no recognizable/);
  assert.throws(() => readTmuxSessions({ code: undefined, stdout: '', stderr: '' }), /without an exit status/);
  bin('tmux', 'echo "error connecting to /tmp/tmux-0/default (Permission denied)" >&2; exit 1');
  assert.throws(() => readTmuxSessions(run(containerSessionsCommand('113', undefined))), /Permission denied/);
});

const hasPtyTools = process.platform === 'linux'
  && spawnSync('script', ['--version']).status === 0
  && spawnSync('tmux', ['-V']).status === 0;

test('connects via pct enter and attaches to an existing tmux session over a PTY', { skip: !hasPtyTools, timeout: 10000 }, async t => {
  const { bin, env, dir, run: fixtureRun } = fixture(t);
  const socket = join(dir, 'tmux.sock');
  const pty = (command: string) => spawn('script', ['-qec', command, '/dev/null'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const entered = spawnSync('script', ['-qec', containerTerminalCommand('113', undefined, undefined), '/dev/null'],
    { env, encoding: 'utf8' });
  assert.equal(entered.status, 0, entered.stderr);
  assert.match(entered.stdout, /Entered 113/);

  const tmux = (...args: string[]) => {
    const result = spawnSync('tmux', ['-S', socket, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  bin('tmux', 'exec /usr/bin/tmux -S "$FIXTURE_TMUX_SOCKET" "$@"');
  Object.assign(env, { FIXTURE_TMUX_SOCKET: socket });
  tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'codex', 'cat');
  t.after(() => { spawnSync('tmux', ['-S', socket, 'kill-server']); });

  const existing = pty(containerTerminalCommand('113', 'uli', 'codex'));
  t.after(() => { existing.kill(); });
  existing.stdout.resume();
  existing.stderr.resume();

  const waitFor = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await delay(30);
    }
    assert.fail('Timed out waiting for terminal state');
  };
  await waitFor(() => tmux('display-message', '-p', '-t', 'codex', '#{session_attached}') === '1');
  const originalPid = tmux('list-clients', '-F', '#{client_pid}');
  assert.deepEqual(readTmuxSessions(fixtureRun(containerSessionsCommand('113', 'uli'), {
    FIXTURE_TMUX_SOCKET: socket,
  })), [{ name: 'codex', windows: 1, attached: true }]);
  const client = pty(containerTerminalCommand('113', 'uli', 'codex'));
  t.after(() => { client.kill(); });
  const closed = once(client, 'close');
  client.stdout.resume();
  client.stderr.resume();
  await waitFor(() => tmux('display-message', '-p', '-t', 'codex', '#{session_attached}') === '2');
  client.stdin.write('input-from-phone\r');
  await waitFor(() => tmux('capture-pane', '-p', '-t', 'codex').includes('input-from-phone'));

  // Terminate the PTY client connection, as the app does when detaching.
  const pid = tmux('list-clients', '-F', '#{client_pid}').split('\n').find(pid => pid !== originalPid);
  assert.ok(pid);
  process.kill(Number(pid), 'SIGHUP');
  await closed;
  assert.equal(tmux('list-clients', '-F', '#{client_pid}'), originalPid);
  assert.match(tmux('capture-pane', '-p', '-t', 'codex'), /input-from-phone/);
});

test('authenticated SSH attaches to a container PTY, launches agents and scopes hook credentials',
  { skip: !hasPtyTools, timeout: 15000 }, async t => {
    const { default: { Server: SshServer } } = await import('ssh2');
    const { WebSocket } = await import('ws');
    const { generateKeyPairSync } = await import('node:crypto');
    const { createServer } = await import('node:net');
    const { bin, env, dir } = fixture(t);
    bin('tmux', `case "$1" in
  list-sessions)
    if test "$TMUX_OWNER_CHECKED" != yes; then echo 'no server running on /tmp/tmux-0/default' >&2; exit 1; fi
    test -t 0 && exit 3
    printf ' session\\twork  1  2 \\r\\n'
    ;;
  list-panes) printf '%s\\n' 'pane\twork\tclaude' 'pane\twork\topencode' ;;
  attach-session)
    test "$TMUX_OWNER_CHECKED" = yes && test "$2" = -t && test "$3" = =work && test -t 0 || exit 3
    echo tmux-client-ready
    read -r line
    printf 'pane received: %s\\n' "$line"
    ;;
  new-session)
    test "$TMUX_OWNER_CHECKED" = yes || exit 3
    case "$4" in
      agent-work) printf '%s\n' "$7" > ${JSON.stringify(join(dir, 'hook-environment'))} ;;
      opencode-work)
        test "$PWD" = ${JSON.stringify(dir)} && test "$5" = env &&
          test "$7" = ${JSON.stringify(join(dir, 'opencode'))} && test "$#" = 7
        ;;
      opencode-bridge)
        test "$8" = XLAB_OPENCODE_STANDALONE=1 && test "${'$'}{10}" = ${JSON.stringify(join(dir, 'opencode'))} &&
          test "${'$'}{11}" = --standalone || exit 3
        printf '%s\n' "$7" > ${JSON.stringify(join(dir, 'opencode-hook-environment'))}
        ;;
      *) exit 3 ;;
    esac
    ;;
  *) exit 2 ;;
esac`);
    bin('codex', 'exit 0');
    bin('opencode', 'exit 0');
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
        APP_USERNAME: 'admin', APP_PASSWORD: 'test-app-password', XLAB_PUBLIC_URL: 'https://fixture.example.test',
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
    send({ type: 'connect', hostId: host.id, container: { id: '113', username: 'uli', tmuxSession: 'work' }, cols: 77, rows: 29 });
    const diagnostics = () => JSON.stringify(messages);
    await waitFor(() => messages.some(message => message.type === 'hostkey'), diagnostics);
    send({ type: 'hostkey:decision', accept: true });
    await waitFor(() => messages.some(message => message.data?.includes('tmux-client-ready')), diagnostics);
    assert.equal(allocatedPty?.cols, 77);
    assert.equal(allocatedPty?.rows, 29);
    const containers = await fetch(base + path, { headers });
    assert.equal(containers.status, 200);
    assert.equal((await containers.json()).containers[0].hostname, 'cli');
    assert.equal((await fetch(base + path + '/113/tmux?user=-bad', { headers })).status, 400);
    const root = await fetch(base + path + '/113/tmux', { headers });
    assert.equal(root.status, 200);
    assert.deepEqual(await root.json(), { sessions: [] });
    const stopped = await fetch(base + path + '/102/tmux?user=uli', { headers });
    assert.equal(stopped.status, 502);
    assert.match((await stopped.json()).error, /uli in LXC 102.*not running/);
    const nested = await fetch(base + path + '/113/tmux?user=uli', { headers });
    assert.equal(nested.status, 200);
    assert.deepEqual((await nested.json()).sessions, [{ name: 'work', windows: 1, attached: true, agents: ['Claude Code', 'OpenCode'] }]);

    const agentTarget = { hostId: host.id, containerId: '113', username: 'uli' };
    const post = (route: string, body: object, auth = headers) =>
      fetch(base + route, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    assert.equal((await post('/api/agents/tools', agentTarget, { Authorization: '', 'Content-Type': 'application/json' })).status, 401);
    const detected = await post('/api/agents/tools', agentTarget);
    assert.equal(detected.status, 200);
    const { tools } = await detected.json();
    assert.ok(tools.includes('codex'));
    assert.ok(tools.includes('bash'));
    assert.ok(tools.includes('opencode'));
    const openCode = await post('/api/agents/launch', { ...agentTarget, session: 'opencode-work', path: dir, tool: 'opencode' });
    assert.equal(openCode.status, 201, await openCode.text());
    const openCodeBridge = await post('/api/agents/launch', { ...agentTarget, session: 'opencode-bridge', path: dir, tool: 'opencode', openCodeBridge: true });
    assert.equal(openCodeBridge.status, 201, await openCodeBridge.text());
    const invalidLaunch = await post('/api/agents/launch', { ...agentTarget, session: 'bad;echo', path: dir, tool: 'codex' });
    assert.equal(invalidLaunch.status, 400);
    const launched = await post('/api/agents/launch', { ...agentTarget, session: 'agent-work', path: dir, tool: 'codex' });
    assert.equal(launched.status, 201, await launched.text());
    const environment = readFileSync(join(dir, 'hook-environment'), 'utf8').trim();
    assert.match(environment, /^XLAB_EVENT_TOKEN=/);
    const hookToken = environment.slice('XLAB_EVENT_TOKEN='.length);
    const hookHeaders = { Authorization: `Bearer ${hookToken}`, 'Content-Type': 'application/json' };
    assert.equal((await fetch(base + '/api/hosts', { headers: hookHeaders })).status, 401);
    assert.equal((await post('/api/agent-hook', { event: 'Stop' })).status, 401);
    assert.equal((await post('/api/agent-hook', { event: 'Stop' }, hookHeaders)).status, 202);
    assert.equal((await post('/api/agent-hook', { event: 'unknown' }, hookHeaders)).status, 204);
    const openCodeToken = readFileSync(join(dir, 'opencode-hook-environment'), 'utf8').trim().slice('XLAB_EVENT_TOKEN='.length);
    const openCodeHeaders = { Authorization: `Bearer ${openCodeToken}`, 'Content-Type': 'application/json' };
    const nonce = '01234567-0123-0123-0123-012345678901';
    const create = { event: 'permission.asked', bridge: 'request', sentAt: Date.now(), nonce, action: 'edit: ["src/file"]' };
    const pending = await post('/api/agent-hook', create, openCodeHeaders);
    assert.equal(pending.status, 202);
    const { id } = await pending.json();
    assert.equal((await post('/api/agent-hook', create, openCodeHeaders)).status, 409);
    assert.equal((await post('/api/agent-hook', { ...create, sentAt: Date.now() - 20_000 }, openCodeHeaders)).status, 400);
    assert.equal((await fetch(base + '/api/approvals')).status, 401);
    const list = await fetch(base + '/api/approvals', { headers });
    const { approvals } = await list.json() as { approvals: { id: string; session: string }[] };
    assert.equal(approvals.find(item => item.id === id)?.session, 'opencode-bridge');
    const decisionPath = `/api/approvals/${id}/decision`;
    assert.equal((await post(decisionPath, { decision: 'approve' }, hookHeaders)).status, 401);
    assert.equal((await post(decisionPath, { decision: 'approve', session: 'other' })).status, 400);
    assert.equal((await post(decisionPath, { decision: 'reject' })).status, 202);
    assert.equal((await post(decisionPath, { decision: 'approve' })).status, 409);
    const poll = { bridge: 'poll', id, nonce };
    assert.equal((await post('/api/agent-hook', poll, hookHeaders)).status, 410);
    assert.deepEqual(await (await post('/api/agent-hook', poll, openCodeHeaders)).json(), { decision: 'reject' });
    assert.equal((await post('/api/agent-hook', poll, openCodeHeaders)).status, 410);
    const key = await fetch(base + '/api/push/key', { headers });
    assert.equal(key.status, 200);
    assert.match((await key.json()).key, /^[A-Za-z0-9_-]{87}$/);

    send({ type: 'resize', cols: 101, rows: 44 });
    await waitFor(() => resizedPty?.cols === 101, diagnostics);
    assert.equal(resizedPty?.rows, 44);
    send({ type: 'input', data: 'from-browser\r' });
    await waitFor(() => messages.some(message => message.data?.includes('pane received: from-browser')), diagnostics);
  });
