function sessionUrl(value) {
  try {
    const url = new URL(value, self.location.origin);
    if (typeof value === 'string' && url.origin === self.location.origin && url.pathname === '/') return url;
  } catch { /* Ignore malformed push payloads. */ }
}

function validApproval(approval) {
  return approval && typeof approval.id === 'string' && /^[a-f0-9-]{36}$/.test(approval.id) &&
    Number.isFinite(approval.expiresAt);
}

self.addEventListener('push', event => {
  if (!event.data) return;
  let payload;
  try { payload = event.data.json(); } catch { return; }
  const url = sessionUrl(payload?.url);
  if (!url || typeof payload.body !== 'string') return;
  const approval = validApproval(payload.approval) ? payload.approval : undefined;
  const actions = [];
  if (approval) {
    if (approval.interactive === true && approval.expiresAt > Date.now()) {
      actions.push({ action: 'approve', title: 'Approve' }, { action: 'reject', title: 'Reject' });
    }
    actions.push({ action: 'open', title: 'Open Session' });
  }
  event.waitUntil(self.registration.showNotification(payload.title || 'xlab-bash', {
    body: payload.body,
    icon: '/pwa-192x192.png',
    tag: approval?.id,
    actions,
    data: { url: url.href, approval },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = sessionUrl(event.notification.data?.url);
  if (!url) return;
  const approval = event.notification.data?.approval;
  event.waitUntil((async () => {
    if (event.action === 'approve' || event.action === 'reject') {
      if (validApproval(approval) && approval.interactive === true && approval.expiresAt > Date.now()) {
        try {
          const response = await fetch(`/api/approvals/${approval.id}/decision`, {
            method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: JSON.stringify({ decision: event.action }),
            signal: AbortSignal.timeout(5000),
          });
          if (response.status === 202) return;
        } catch { /* Open the session if the decision could not be queued. */ }
      }
      url.searchParams.set('approvalUnavailable', '1');
    } else if (event.action && event.action !== 'open') {
      return;
    } else if (validApproval(approval) && approval.expiresAt > Date.now()) {
      try {
        await fetch(`/api/approvals/${approval.id}/terminal`, {
          method: 'POST', credentials: 'same-origin', redirect: 'error',
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          signal: AbortSignal.timeout(1500),
        });
      } catch { /* The terminal can still open if the hook is unavailable. */ }
    }
    const windows = await self.clients.matchAll({ type: 'window' });
    const client = windows[0];
    if (client) {
      client.postMessage({ type: 'xlab-open-push', url: url.href });
      await client.focus();
    } else {
      await self.clients.openWindow(url.href);
    }
  })());
});
