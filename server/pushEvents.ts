export const pushEvents = ['finished', 'approval', 'error'] as const;
export type PushEvent = (typeof pushEvents)[number];

export function classifyHook(tool: string, event: string, subtype: unknown): PushEvent | undefined {
  if (tool === 'codex') {
    if (event === 'Stop') return 'finished';
    if (event === 'PermissionRequest') return 'approval';
  }
  if (tool === 'claude') {
    if (event === 'Stop') return 'finished';
    if (event === 'PermissionRequest' || event === 'Elicitation' || (event === 'Notification' && subtype === 'permission_prompt')) return 'approval';
    if (event === 'StopFailure') return 'error';
  }
  if (tool === 'gemini') {
    if (event === 'AfterAgent') return 'finished';
    if (event === 'Notification' && subtype === 'ToolPermission') return 'approval';
  }
  if (tool === 'opencode') {
    if (event === 'permission.asked' || event === 'form.created') return 'approval';
    if (event === 'session.execution.succeeded') return 'finished';
    if (event === 'session.execution.failed') return 'error';
  }
}

export function safePushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname === '/') return false;
    return ['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname) ||
      url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.notify.windows.com');
  } catch { return false; }
}
