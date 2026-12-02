import { createHmac, randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import webPush, { type PushSubscription } from 'web-push';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { getConfig, listHosts, setConfig } from './db.ts';
import { getJwtSecret } from './secrets.ts';
import { classifyHook, pushEvents, safePushEndpoint, type PushEvent } from './pushEvents.ts';
import type { AgentTool, HostSummary } from '../src/types/index.ts';
import { createApprovalStore } from './approvals.ts';

interface HookTarget {
  hostId: string;
  containerId?: string;
  username: string;
  session: string;
  tool: AgentTool;
  repository?: string;
  hostIdentity?: string;
  jti?: string;
}

interface Device {
  subscription: PushSubscription;
  events: PushEvent[];
}

const storeKey = 'push_devices';
const scope = 'xlab-agent-hooks';
const hookKey = () => createHmac('sha256', getJwtSecret()).update(scope).digest();
const approvals = createApprovalStore();
const agentNames = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode', bash: 'Bash' };
const clean = (value: unknown, length: number) => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, length) : '';

function publicUrl(): URL | undefined {
  try {
    const url = new URL(process.env.XLAB_PUBLIC_URL ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/') return url;
  } catch { /* Push is optional. */ }
}

function vapidDetails() {
  let keys = decryptSecret(getConfig('push_vapid_keys'));
  if (!keys) {
    keys = JSON.stringify(webPush.generateVAPIDKeys());
    setConfig('push_vapid_keys', encryptSecret(keys));
  }
  return { ...JSON.parse(keys) as ReturnType<typeof webPush.generateVAPIDKeys>,
    subject: publicUrl()!.origin };
}

function devices(): Device[] {
  return JSON.parse(decryptSecret(getConfig(storeKey)) ?? '[]');
}

function saveDevices(items: Device[]) {
  setConfig(storeKey, encryptSecret(JSON.stringify(items)));
}

export function hookEnvironment(target: HookTarget): Record<string, string> {
  const url = publicUrl();
  if (!url || target.tool === 'bash') return {};
  const token = jwt.sign(target, hookKey(), { audience: scope, expiresIn: '30d', jwtid: randomUUID() });
  return { XLAB_EVENT_URL: new URL('/api/agent-hook', url).href, XLAB_EVENT_TOKEN: token };
}

export function hookHostIdentity(host: HostSummary): string {
  return JSON.stringify([host.host, host.port, host.username, host.hostFingerprint]);
}

async function deliver(device: Device, payload: object, ttl = 300) {
  try {
    await webPush.sendNotification(device.subscription, JSON.stringify(payload), {
      vapidDetails: vapidDetails(), TTL: ttl, timeout: 6000,
    });
    return true;
  } catch (error) {
    if ([404, 410].includes((error as { statusCode?: number }).statusCode ?? 0)) {
      saveDevices(devices().filter(item => item.subscription.endpoint !== device.subscription.endpoint));
    }
    return false;
  }
}

const limit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });

export const receiveHook: RequestHandler = (req, res) => {
  if (!publicUrl()) { res.sendStatus(404); return; }
  let target: HookTarget;
  try {
    target = jwt.verify(req.get('Authorization')?.replace(/^Bearer /, '') ?? '', hookKey(),
      { audience: scope, algorithms: ['HS256'] }) as HookTarget;
  } catch {
    res.sendStatus(401);
    return;
  }
  const host = listHosts().find(host => host.id === target.hostId);
  if (!host || (target.hostIdentity && target.hostIdentity !== hookHostIdentity(host))) {
    res.sendStatus(401);
    return;
  }
  const { event, subtype, bridge, id, nonce, sentAt, action } = req.body ?? {};
  const validNonce = typeof nonce === 'string' && /^[a-f0-9-]{36}$/.test(nonce);
  if (bridge === 'poll' || bridge === 'close') {
    if (!target.jti || !validNonce || typeof id !== 'string') { res.sendStatus(400); return; }
    const result = approvals.poll(target.jti, id, nonce, bridge === 'close');
    if (result.status === 200) res.json({ decision: result.decision });
    else res.sendStatus(result.status);
    return;
  }
  const kind = classifyHook(target.tool, event, subtype);
  if (!kind) { res.sendStatus(204); return; }
  const descriptions = { finished: 'Agent turn ended', approval: 'Agent requests approval', error: 'Agent reported an error' };
  const params = new URLSearchParams({ host: target.hostId, session: target.session, user: target.username });
  if (target.containerId) {
    params.set('container', target.containerId);
  }
  const url = `/?${params}`;
  if (kind === 'approval') {
    const native = (event === 'PermissionRequest' && (target.tool === 'claude' || target.tool === 'codex')) ||
      (event === 'permission.asked' && target.tool === 'opencode');
    if (bridge === 'request' && (!native || !target.jti || !validNonce ||
      typeof sentAt !== 'number' || Math.abs(Date.now() - sentAt) > 10_000)) {
      res.sendStatus(400);
      return;
    }
    const displayAction = clean(action, 300);
    const interactive = bridge === 'request' && Boolean(displayAction) && displayAction === action;
    const approval = approvals.create(target.jti ?? '', validNonce ? nonce : randomUUID(), {
      agent: agentNames[target.tool], hostId: host.id, hostName: clean(host.name, 100),
      containerId: target.containerId, username: target.username, session: target.session,
      repository: clean(target.repository, 180) || undefined,
      action: displayAction || 'Review the request in the terminal.', interactive,
    });
    if (!approval) { res.sendStatus(409); return; }
    const location = [approval.hostName, approval.containerId && `LXC ${approval.containerId}`,
      approval.session, approval.repository].filter(Boolean).join(' · ');
    const payload = {
      title: `${approval.agent} needs your attention`,
      body: `${location}\n${approval.action}`, url,
      approval: { id: approval.id, expiresAt: approval.expiresAt, interactive },
    };
    res.status(202).json({ id: approval.id, interactive });
    for (const device of devices().filter(item => item.events.includes(kind))) void deliver(device, payload, 45);
    return;
  }
  const payload = { body: descriptions[kind], url };
  res.sendStatus(202);
  for (const device of devices().filter(item => item.events.includes(kind))) void deliver(device, payload);
};

export function approvalsRouter() {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', (_req, res) => {
    const hosts = new Set(listHosts().map(host => host.id));
    res.json({ approvals: approvals.list().filter(item => hosts.has(item.hostId)) });
  });
  router.post('/:id/decision', (req, res) => {
    const { decision } = req.body ?? {};
    if ((decision !== 'approve' && decision !== 'reject') || Object.keys(req.body).length !== 1) {
      res.sendStatus(400);
      return;
    }
    const status = approvals.decide(req.params.id, decision, id => listHosts().some(host => host.id === id));
    res.sendStatus(status);
  });
  router.post('/:id/terminal', (req, res) => {
    approvals.useTerminal(req.params.id);
    res.sendStatus(204);
  });
  return router;
}

export function pushRouter() {
  const router = Router();
  router.use(limit, (_req, res, next) => {
    if (!publicUrl()) { res.status(503).json({ error: 'Web Push requires XLAB_PUBLIC_URL to be set to this instance’s HTTPS origin.' }); return; }
    next();
  });
  router.get('/key', (_req, res) => res.json({ key: vapidDetails().publicKey }));
  router.post('/preferences', (req, res) => {
    const endpoint = req.body?.endpoint;
    const item = devices().find(device => device.subscription.endpoint === endpoint);
    res.json({ events: item?.events ?? null });
  });
  router.put('/subscription', (req, res) => {
    const { subscription, events } = req.body ?? {};
    if (!safePushEndpoint(subscription?.endpoint) ||
        typeof subscription?.keys?.auth !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(subscription.keys.auth) ||
        typeof subscription?.keys?.p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(subscription.keys.p256dh) ||
        !Array.isArray(events) || events.length > pushEvents.length || !events.every(event => pushEvents.includes(event))) {
      res.status(400).json({ error: 'Unsupported push subscription or preferences.' });
      return;
    }
    const items = devices().filter(item => item.subscription.endpoint !== subscription.endpoint);
    if (items.length >= 10) { res.status(409).json({ error: 'The ten-device limit has been reached.' }); return; }
    saveDevices([...items, { subscription: { endpoint: subscription.endpoint, keys: subscription.keys }, events: [...new Set<PushEvent>(events)] }]);
    res.json({ ok: true });
  });
  router.post('/disable', (req, res) => {
    saveDevices(devices().filter(item => item.subscription.endpoint !== req.body?.endpoint));
    res.json({ ok: true });
  });
  router.post('/test', async (req, res) => {
    const device = devices().find(item => item.subscription.endpoint === req.body?.endpoint);
    if (!device) { res.status(404).json({ error: 'Enable notifications on this device first.' }); return; }
    if (!await deliver(device, { body: 'Web Push test', url: '/' })) {
      res.status(502).json({ error: 'The browser’s push service did not accept the notification.' });
      return;
    }
    res.json({ ok: true });
  });
  return router;
}

export const hookRateLimit = rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false });
