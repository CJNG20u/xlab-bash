import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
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
      stream.write('fixture shell ready\r\n');
      stream.on('data', buffer => stream.write(buffer));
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
  await open('Agents');
  await page.getByRole('heading', { name: 'Agents', exact: true }).waitFor();
  await page.getByRole('button', { name: 'New session' }).click();
  await page.getByText('Claude Code', { exact: true }).click();
  assert(await page.getByRole('radio', { name: 'Claude Code' }).isChecked());
  assert.equal(await page.locator('.workspace').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');

  const saved = await page.request.post(origin + '/api/hosts', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    data: {
      name: 'Fixture host', host: '127.0.0.1', port: ssh.address().port,
      username: 'fixture', authType: 'password', password: 'test-ssh-password',
    },
  });
  assert.equal(saved.status(), 201);
  const { host } = await saved.json();
  await page.route(`**/api/hosts/${host.id}/tmux`, route => route.fulfill({
    json: { sessions: [{ name: 'fixture-agent', attached: true, windows: 1, agents: ['Codex'] }] },
  }));
  await page.reload();
  await page.getByRole('heading', { name: 'fixture-agent', exact: true }).waitFor();
  await page.getByText('tmux Attached', { exact: true }).waitFor();
  await page.getByText('Activity: Unknown', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: 'Filter tmux attachment' }).selectOption('detached');
  await page.getByText('No matching sessions.').waitFor();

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
  await settings.getByRole('button', { name: /close settings/i }).click();

  await open('Hosts');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Trust & Connect' }).click();
  await page.locator('.xterm').waitFor();
  await page.getByRole('button', { name: 'Voice prompt' }).waitFor();
  const terminal = await page.locator('.xterm').elementHandle();
  assert.equal(shellStarts, 1);
  await open('Files');
  await page.getByRole('heading', { name: 'Files', exact: true }).waitFor();
  await page.getByRole('button', { name: /Fixture host/ }).click();
  await page.getByRole('dialog', { name: 'Files on Fixture host' }).waitFor();
  await page.getByRole('button', { name: 'Close file browser' }).click();
  await open('Terminal');
  assert(await terminal.evaluate(element => element.isConnected));
  assert.equal(shellStarts, 1);
  await page.getByRole('button', { name: 'Search terminal' }).click();
  await page.getByRole('button', { name: 'Switch keyboard mode' }).click();
  const closeTab = page.getByRole('button', { name: 'Close Fixture host' });
  page.once('dialog', async dialog => {
    assert.match(dialog.message(), /End shell/);
    await dialog.dismiss();
  });
  await closeTab.click();
  await page.locator('.xterm').waitFor();
  assert.equal(shellStarts, 1);

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    for (const destination of ['Agents', 'Hosts', 'Files', 'Terminal']) {
      await open(destination);
      const size = await page.locator('.workspace').evaluate(element => ({
        width: element.clientWidth, scroll: element.scrollWidth,
      }));
      assert(size.scroll <= size.width, `${destination} overflow at ${width}px`);
      const bounds = await nav.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 701);
    }
  }

  const manifest = await page.request.get(origin + '/manifest.webmanifest');
  assert.equal((await manifest.json()).display, 'standalone');
  await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration())?.active));
  if (process.env.XLAB_BROWSER_SCREENSHOT) {
    await open('Agents');
    await page.getByRole('heading', { name: 'fixture-agent', exact: true }).waitFor();
    await page.getByText('Native Phone Keyboard', { exact: true }).waitFor({ state: 'hidden' });
    await page.screenshot({ path: process.env.XLAB_BROWSER_SCREENSHOT });
  }
  assert.deepEqual(errors, []);
  console.log('Workspace browser regression checks passed.');
} finally {
  await browser?.close();
  app.kill();
  await stopped;
  ssh.close();
  await rm(data, { recursive: true, force: true });
}
