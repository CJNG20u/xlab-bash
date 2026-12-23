import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import ssh2 from 'ssh2';

const { Server: SshServer } = ssh2;

const { chromium } = createRequire(import.meta.url)('playwright');
const hostKey = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
}).privateKey;
let shellStarts = 0;
let shellInput = '';
let shellStream;

const ssh = new SshServer({ hostKeys: [hostKey] }, connection => {
  connection.on('error', () => {});
  connection.on('authentication', context => {
    if (context.method === 'password' && context.username === 'fixture' && context.password === 'test-ssh-password') {
      context.accept();
    } else {
      context.reject(['password']);
    }
  });
  connection.on('ready', () => connection.on('session', accept => {
    const session = accept();
    session.on('pty', acceptPty => acceptPty());
    session.on('window-change', acceptResize => acceptResize?.());
    session.on('shell', acceptShell => {
      shellStarts += 1;
      const stream = acceptShell();
      shellStream = stream;
      stream.write('fixture shell ready\r\n');
      stream.on('data', buffer => {
        shellInput += buffer.toString();
        stream.write(buffer);
      });
    });
    session.on('exec', acceptExec => {
      const stream = acceptExec();
      stream.exit(127);
      stream.end();
    });
  }));
});
ssh.listen(0, '127.0.0.1');
await once(ssh, 'listening');
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const data = await mkdtemp(join(tmpdir(), 'xlab-browser-'));

const app = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  env: {
    ...process.env, APP_USERNAME: 'fixture', APP_PASSWORD: 'test-app-password',
    NODE_ENV: 'production', DATA_DIR: data, PORT: String(port),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const stopped = once(app, 'close');
let logs = '';
app.stdout.on('data', chunk => { logs += String(chunk); });
app.stderr.on('data', chunk => { logs += String(chunk); });

let browser;
const workerPath = new URL('../dist/sw.js', import.meta.url);
const originalWorker = await readFile(workerPath, 'utf8');
let changedWorker = false;
try {
  for (let attempt = 0; !logs.includes('Listening on') && attempt < 100; attempt++) await delay(30);
  assert.match(logs, /Listening on/);
  assert.equal((await fetch(origin + '/api/hosts')).status, 401);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password', { exact: true }).fill('test-app-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  const open = name => nav.getByRole('button', { name, exact: true }).click();
  await open('Home');
  await page.getByRole('heading', { name: 'XLab Bash', exact: true }).waitFor();
  await page.getByRole('button', { name: 'New Session' }).click();
  await page.getByText('Claude Code', { exact: true }).click();
  assert(await page.getByRole('radio', { name: 'Claude Code' }).isChecked());
  await page.getByText('OpenCode', { exact: true }).click();
  assert(await page.getByRole('radio', { name: 'OpenCode' }).isChecked());
  await page.getByLabel(/Use the installed OpenCode V2 approvals plugin/).waitFor();
  assert.equal(await page.locator('.workspace').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--accent') === '#7c3aed');
  const quickAccess = page.getByRole('region', { name: 'Quick Access' });
  await page.getByRole('button', { name: 'New Session' }).click();
  await quickAccess.getByRole('button', { name: 'AI Launcher' }).click();
  await page.getByRole('heading', { name: 'Launch a session', exact: true }).waitFor();
  await quickAccess.getByRole('button', { name: 'Quick Connect' }).click();
  await page.getByRole('heading', { name: 'Quick Connect (Not Saved)', exact: true }).waitFor();
  await open('Home');
  await quickAccess.getByRole('button', { name: 'My Hosts' }).click();
  assert.equal(await nav.getByRole('button', { name: 'Hosts' }).getAttribute('aria-current'), 'page');
  await open('Home');
  await quickAccess.getByRole('button', { name: 'File Manager' }).click();
  await page.getByRole('heading', { name: 'Files', exact: true }).waitFor();

  const saved = await page.request.post(origin + '/api/hosts', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    data: {
      name: 'Fixture host', host: '127.0.0.1', port: ssh.address().port,
      username: 'fixture', authType: 'password', password: 'test-ssh-password',
    },
  });
  assert.equal(saved.status(), 201);
  const { host } = await saved.json();
  let hostPolls = 0;
  let hasFixtureSession = true;
  await page.route(`**/api/hosts/${host.id}/tmux`, route => {
    hostPolls++;
    return route.fulfill({ json: { sessions: [
      ...(hasFixtureSession ? [{ name: 'fixture-agent', attached: true, windows: 1, agents: ['Codex', 'OpenCode'] }] : []),
      { name: 'codex', attached: false, windows: 1 },
    ] } });
  });
  await page.route(`**/api/hosts/${host.id}/containers`, route => route.fulfill({
    json: { proxmox: true, containers: [{ id: '101', hostname: 'tools', status: 'running' },
      { id: '102', hostname: 'minimal', status: 'running' }] },
  }));
  await page.route(`**/api/hosts/${host.id}/containers/101/tmux?*`, route => {
    const username = new URL(route.request().url()).searchParams.get('user');
    return route.fulfill({ json: { sessions: username === 'dev' ? [
      { name: 'gemini-project', attached: false, windows: 1, agents: ['Gemini CLI'] },
    ] : [] } });
  });
  const missingTmux = 'env: tmux: No such file or directory';
  await page.route(`**/api/hosts/${host.id}/containers/102/tmux?*`, route => route.fulfill({
    status: 502, json: { error: missingTmux },
  }));
  await page.route('**/api/agents/repository', route => {
    assert.deepEqual(route.request().postDataJSON(), {
      hostId: host.id, username: 'fixture', session: 'fixture-agent', actions: false,
    });
    return route.fulfill({ json: { root: '/fixture/project', branch: 'main', status: '', commits: 'fixture commit' } });
  });
  let awaiting = true;
  await page.route('**/api/approvals', route => route.fulfill({ json: { approvals: awaiting ? [{
    id: 'fixture-approval', hostId: host.id, hostName: 'Fixture host', username: 'fixture',
    session: 'fixture-agent', repository: '/fixture/project', agent: 'Codex',
    action: 'Bash: git status', interactive: true, expiresAt: Date.now() + 30_000,
  }] : [] } }));
  await page.route('**/api/approvals/fixture-approval/decision', route => {
    assert.deepEqual(route.request().postDataJSON(), { decision: 'reject' });
    awaiting = false;
    return route.fulfill({ status: 202 });
  });
  await page.clock.install();
  await page.reload();
  const sessions = page.locator('details').filter({ has: page.getByText('Available Sessions', { exact: true }) });
  const sessionSummary = sessions.locator('summary');
  await sessionSummary.getByText('2', { exact: true }).waitFor();
  assert.equal(await sessions.getAttribute('open'), null);
  assert.equal(await page.getByRole('searchbox', { name: 'Search sessions' }).isVisible(), false);
  assert(await sessionSummary.evaluate(el => Boolean(el.compareDocumentPosition(document.getElementById('quick-access')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await page.getByText('Bash: git status', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await page.getByText('Decision queued for the agent.').waitFor();
  assert.equal(await page.getByText(missingTmux, { exact: true }).isVisible(), false);
  const firstPoll = hostPolls;
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/containers/102/tmux'));
  await page.clock.fastForward(31000);
  await refreshed;
  assert(hostPolls > firstPoll);
  assert.equal(await sessions.getAttribute('open'), null);

  await page.getByRole('button', { name: 'Manage Discovery' }).click();
  const discovery = page.getByRole('dialog', { name: 'Manage Discovery' });
  const container = discovery.getByRole('article').filter({ hasText: 'LXC 101 tools' });
  assert.equal(await container.getByLabel('Linux username').inputValue(), 'root');
  await container.getByLabel('Linux username').fill('dev');
  await container.getByRole('button', { name: 'Save username' }).click();
  await sessionSummary.getByText('3', { exact: true }).waitFor();
  assert.equal(await discovery.getByText('tmux is unavailable for this Linux user.').isVisible(), false);
  await discovery.getByText('Diagnostics (1)', { exact: true }).click();
  await discovery.getByText('tmux is unavailable for this Linux user.').waitFor();
  assert.equal(await discovery.getByText(missingTmux, { exact: true }).isVisible(), false);
  await discovery.getByText('Technical details', { exact: true }).click();
  await discovery.getByText(missingTmux, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await discovery.isVisible(), false);

  await sessionSummary.click();
  const discovered = sessions.getByRole('article');
  const identified = discovered.filter({ has: page.getByRole('heading', { name: 'fixture-agent', exact: true }) });
  const shellOnly = discovered.filter({ has: page.getByRole('heading', { name: 'codex', exact: true }) });
  await identified.getByText('Attached', { exact: true }).waitFor();
  await identified.getByText('Codex', { exact: true }).waitFor();
  await identified.getByText('OpenCode', { exact: true }).waitFor();
  assert.equal(await shellOnly.locator('div span').filter({ hasText: /^Codex$/ }).count(), 0);
  await discovered.filter({ hasText: 'gemini-project' }).getByText(/LXC 101 tools · dev/).waitFor();
  await page.getByRole('combobox', { name: 'Filter tmux attachment' }).selectOption('detached');
  assert.equal(await identified.count(), 0);
  const search = page.getByRole('searchbox', { name: 'Search sessions' });
  await search.fill('no-result');
  await page.getByText('No matching sessions.').waitFor();
  await search.clear();
  await page.getByRole('combobox', { name: 'Filter tmux attachment' }).selectOption('all');
  await identified.getByRole('button', { name: 'Git', exact: true }).click();
  const repository = page.getByRole('region', { name: 'Session repository' });
  await repository.getByText('fixture commit').waitFor();
  await repository.getByRole('button', { name: 'Close', exact: true }).click();
  await identified.getByRole('button', { name: 'Attach', exact: true }).click();
  await page.getByRole('button', { name: 'Trust & Connect' }).click();
  await page.getByRole('button', { name: 'Voice prompt' }).waitFor();
  assert.match(shellInput, /tmux attach-session -t '=fixture-agent'/);
  await page.getByRole('button', { name: 'Detach', exact: true }).click();
  assert.equal(shellStarts, 1);
  await open('Home');
  hasFixtureSession = false;
  await page.getByRole('button', { name: 'Resume Last Session' }).click();
  await page.getByText('This tmux session no longer exists.').waitFor();
  hasFixtureSession = true;

  await open('Settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const cyan = settings.getByRole('button', { name: /Cyber Cyan/ });
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PUT' && response.ok()),
    cyan.click(),
  ]);
  await page.reload();
  await open('Settings');
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--accent') === '#22d3ee');
  assert.equal(await cyan.getAttribute('aria-pressed'), 'true');
  await settings.getByRole('button', { name: 'Notifications', exact: true }).click();
  await settings.getByText('Push notifications', { exact: true }).click();
  await settings.getByText('Notify this device for', { exact: true }).waitFor();
  await settings.getByRole('button', { name: /close settings/i }).click();

  await open('Hosts');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.locator('.xterm').waitFor();
  await page.getByRole('button', { name: 'Voice prompt' }).waitFor();
  const terminal = await page.locator('.xterm').elementHandle();
  assert.equal(shellStarts, 2);
  const longLine = 'wrapped-'.repeat(20) + 'end';
  shellStream.write(['', 'root@pve:~# first', 'too old', 'root@pve:~# echo long', longLine,
    'root@pve:~# cd /opt', 'root@pve:/opt# ls', 'a', 'b', 'root@pve:/opt# whoami', 'root', 'root@pve:/opt# '].join('\r\n'));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.locator('.xterm-rows').getByText('whoami').waitFor();
  await page.getByRole('button', { name: 'Copy last 3 outputs' }).click();
  await page.getByText('Copied last 3 outputs', { exact: true }).waitFor();
  if (process.env.XLAB_TERMINAL_SCREENSHOT) await page.screenshot({ path: process.env.XLAB_TERMINAL_SCREENSHOT });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()),
    `$ echo long\n${longLine}\n\n$ ls\na\nb\n\n$ whoami\nroot`);
  const terminalHeight = (await page.locator('.xterm').boundingBox()).height;
  await page.getByRole('button', { name: 'Immersive', exact: true }).click();
  assert.equal(await nav.isVisible(), false);
  assert(await terminal.evaluate(element => element.isConnected));
  assert((await page.locator('.xterm').boundingBox()).height >= terminalHeight);
  await page.getByRole('button', { name: 'Show navigation' }).click();
  await nav.waitFor();
  await open('Files');
  await page.getByRole('heading', { name: 'Files', exact: true }).waitFor();
  await page.getByRole('button', { name: /Fixture host/ }).click();
  await page.getByRole('dialog', { name: 'Files on Fixture host' }).waitFor();
  await page.getByRole('button', { name: 'Close file browser' }).click();
  await open('Terminal');
  assert(await terminal.evaluate(element => element.isConnected));
  assert.equal(shellStarts, 2);
  await page.getByRole('button', { name: 'Search terminal' }).click();
  await page.getByRole('button', { name: 'Switch keyboard mode' }).click();
  const closeTab = page.getByRole('button', { name: 'Close Fixture host' });
  page.once('dialog', async dialog => {
    assert.match(dialog.message(), /End shell/);
    await dialog.dismiss();
  });
  await closeTab.click();
  await page.locator('.xterm').waitFor();
  assert.equal(shellStarts, 2);

  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    for (const destination of ['Home', 'Hosts', 'Files', 'Terminal']) {
      await open(destination);
      const size = await page.locator('.workspace').evaluate(element => ({
        width: element.clientWidth, scroll: element.scrollWidth,
      }));
      assert(size.scroll <= size.width, `${destination} overflow at ${width}px`);
      if (destination === 'Home') {
        await sessionSummary.getByText('3', { exact: true }).waitFor();
        assert.equal(await sessions.getAttribute('open'), null);
        await sessionSummary.click();
        await page.getByRole('heading', { name: 'gemini-project' }).waitFor();
        const dashboard = await page.getByRole('region', { name: 'Agents workspace' }).evaluate(element => ({
          width: element.clientWidth, scroll: element.scrollWidth,
        }));
        assert(dashboard.scroll <= dashboard.width, `Expanded sessions overflow at ${width}px`);
        await sessionSummary.click();
      }
      const bounds = await nav.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 701);
    }
  }

  const manifest = await page.request.get(origin + '/manifest.webmanifest');
  assert.equal((await manifest.json()).display, 'standalone');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const oldCache = await page.evaluate(async () => {
    localStorage.setItem('xlab-update-test', 'preserved');
    const key = 'workbox-precache-obsolete-' + location.origin + '/';
    await caches.open(key);
    return key;
  });
  changedWorker = true;
  await writeFile(workerPath, originalWorker + '\n/* browser-test-update */\n');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.getByText('Update available', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Update now' }).count(), 0);
  assert(await terminal.evaluate(element => element.isConnected));
  assert.equal(shellStarts, 2);
  await page.waitForFunction(key => caches.has(key).then(exists => !exists), oldCache);
  await open('Terminal');
  page.once('dialog', dialog => dialog.accept());
  await closeTab.click();
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: 'Update now' }).click(),
  ]);
  await open('Home');
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--accent') === '#22d3ee');
  assert.equal(await page.evaluate(() => localStorage.getItem('xlab-update-test')), 'preserved');
  assert.equal(await page.evaluate(id => JSON.parse(localStorage.getItem('xlab-agent-users'))[JSON.stringify([id, '101'])], host.id), 'dev');
  if (process.env.XLAB_BROWSER_SCREENSHOT) {
    await open('Home');
    await page.getByRole('heading', { name: 'XLab Bash', exact: true }).waitFor();
    await page.getByText('Native Phone Keyboard', { exact: true }).waitFor({ state: 'hidden' });
    await page.screenshot({ path: process.env.XLAB_BROWSER_SCREENSHOT });
  }
  assert.deepEqual(errors, []);
  console.log('Workspace browser regression checks passed.');
} finally {
  await browser?.close();
  if (changedWorker) await writeFile(workerPath, originalWorker);
  app.kill();
  await stopped;
  ssh.close();
  await rm(data, { recursive: true, force: true });
}
