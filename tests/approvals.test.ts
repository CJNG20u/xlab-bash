import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { createApprovalStore } from '../server/approvals.ts';
import type { PendingApproval } from '../src/types/index.ts';

const target = {
  agent: 'Codex', hostId: 'host', hostName: 'Host', containerId: '113', username: 'dev',
  repository: '/repo', session: 'work', action: 'Bash: {"command":"git status"}', interactive: true,
};

test('approval decisions are single-use and owned by the specific hook invocation', () => {
  const store = createApprovalStore();
  const one = store.create('launch-one', 'hook-one', target)!;
  const two = store.create('launch-two', 'hook-two', { ...target, session: 'other' })!;
  assert.notEqual(one.id, two.id);
  assert.equal(store.create('launch-one', 'hook-one', target), undefined);
  assert.equal(store.decide(one.id, 'approve', () => true), 202);
  assert.equal(store.decide(one.id, 'reject', () => true), 409);
  assert.deepEqual(store.poll('launch-two', one.id, 'hook-one', false), { status: 410 });
  assert.deepEqual(store.poll('launch-one', one.id, 'hook-two', false), { status: 410 });
  assert.deepEqual(store.poll('launch-one', one.id, 'hook-one', false), { status: 200, decision: 'approve' });
  assert.deepEqual(store.poll('launch-one', one.id, 'hook-one', false), { status: 410 });
  assert.deepEqual(store.list(), [two]);
});

test('expired, unsupervised, closed and terminal-only requests cannot be answered', () => {
  let now = 100;
  const store = createApprovalStore(() => now);
  const expiredLease = store.create('launch', 'one', target)!;
  now += 8000;
  assert.equal(store.decide(expiredLease.id, 'approve', () => true), 410);
  const manual = store.create('launch', 'two', { ...target, interactive: false })!;
  assert.equal(store.decide(manual.id, 'approve', () => true), 409);
  const closed = store.create('launch', 'three', target)!;
  store.useTerminal(closed.id);
  assert.deepEqual(store.poll('launch', closed.id, 'three', false), { status: 410 });
  const long = store.create('launch', 'four', target)!;
  for (let index = 0; index < 7; index++) {
    now += 6000;
    assert.equal(store.poll('launch', long.id, 'four', false).status, 204);
  }
  now += 3000;
  assert.equal(store.decide(long.id, 'approve', () => true), 410);
  assert.deepEqual(store.list(), []);
});

test('service worker presents native actions and opens the exact terminal on expiry or sign-out', async () => {
  const handlers = new Map<string, Function>();
  const calls: { path: string; options: RequestInit }[] = [];
  const opened: string[] = [];
  let status = 202;
  let shown!: { actions: { action: string }[]; data: { url: string; approval?: Pick<PendingApproval, 'id' | 'interactive' | 'expiresAt'> } };
  runInNewContext(readFileSync(new URL('../public/push-worker.js', import.meta.url), 'utf8'), {
    URL, Date, AbortSignal,
    fetch: async (path: string, options: RequestInit) => { calls.push({ path, options }); return { status }; },
    self: {
      location: { origin: 'https://fixture.test' },
      addEventListener: (type: string, callback: Function) => handlers.set(type, callback),
      registration: { showNotification: (_title: string, options: typeof shown) => { shown = options; } },
      clients: { matchAll: async () => [], openWindow: async (url: string) => opened.push(url) },
    },
  });
  const fire = async (type: string, properties: object) => {
    let pending: Promise<unknown> | undefined;
    handlers.get(type)!({ ...properties, waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
    await pending;
  };
  const url = '/?host=one&container=113&user=dev&session=work';
  const id = '12345678-1234-1234-1234-123456789abc';
  const approval = { id, interactive: true, expiresAt: Date.now() + 10_000 };
  await fire('push', { data: { json: () => ({ url, body: 'Work', approval }) } });
  assert.equal(shown.actions.map(item => item.action).join(','), 'approve,reject,open');
  const click = (action: string) => fire('notificationclick', { action, notification: { close() {}, data: shown.data } });
  await click('approve');
  assert.equal(calls[0].path, `/api/approvals/${id}/decision`);
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(calls[0].options.body, '{"decision":"approve"}');
  assert.deepEqual(opened, []);
  status = 401;
  await click('reject');
  assert.equal(opened[0], 'https://fixture.test' + url + '&approvalUnavailable=1');
  shown.data.approval!.expiresAt = 0;
  await click('approve');
  assert.equal(calls.length, 2);
  assert.equal(opened[1], opened[0]);
  await fire('push', { data: { json: () => ({ url, body: 'Work', approval: { ...approval, interactive: false } }) } });
  assert.equal(shown.actions.map(item => item.action).join(','), 'open');
  await click('open');
  assert.equal(opened[2], 'https://fixture.test' + url);
});

test('OpenCode plugin checks and replies using the same native session and request IDs', async t => {
  const { default: plugin } = await import('../scripts/xlab-opencode.js');
  const old = { ...process.env };
  process.env.XLAB_EVENT_URL = 'https://fixture.test/api/agent-hook';
  process.env.XLAB_EVENT_TOKEN = 'launch-token';
  process.env.XLAB_OPENCODE_STANDALONE = '1';
  t.after(() => {
    for (const key of ['XLAB_EVENT_URL', 'XLAB_EVENT_TOKEN', 'XLAB_OPENCODE_STANDALONE']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  const posts: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    posts.push(payload);
    if (payload.bridge === 'request') return Response.json({ interactive: true, id: 'request' });
    if (payload.bridge === 'poll') return Response.json({ decision: 'approve' });
    return new Response(null, { status: 204 });
  });

  const native = { sessionID: 'ses_exact', requestID: 'per_exact' };
  const replies: unknown[] = [];
  let done: () => void;
  const replyReady = new Promise<void>(resolve => { done = resolve; });
  const dispose = plugin.setup({
    location: { directory: '/repo' },
    event: {
      async *subscribe() {
        yield { type: 'permission.asked', location: { directory: '/elsewhere' },
          data: { id: 'per_unrelated', sessionID: 'ses_unrelated' } };
        yield { type: 'permission.asked', data: { id: native.requestID, sessionID: native.sessionID, action: 'edit', resources: ['src/file'] } };
      },
    },
    permission: {
      async get(input: typeof native) {
        assert.deepEqual(input, native);
        return { id: native.requestID, sessionID: native.sessionID };
      },
      async reply(input: typeof native & { decision: string }) { replies.push(input); done(); },
    },
  });
  t.after(() => dispose?.());
  await Promise.race([replyReady, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('Native reply was not observed')), 1500);
    timeout.unref();
  })]);
  assert.deepEqual(replies, [{ ...native, decision: 'once' }]);
  assert.equal(posts[0].action, 'edit: ["src/file"]');
  assert.equal(posts[0].nonce, posts[1].nonce);
  assert.equal(posts[1].id, 'request');
});
