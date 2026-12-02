import { useEffect, useState } from 'react';
import { request } from '../lib/api.ts';

const labels = { finished: 'Turn ended', approval: 'Approval requested', error: 'Agent error' };
type EventKind = keyof typeof labels;
const defaultEvents = Object.keys(labels) as EventKind[];
const button = 'min-h-11 rounded-lg border border-zinc-700 px-3 hover:bg-zinc-900 disabled:opacity-40';

function apiCall<T>(path: string, method: string, body: object) {
  return request<T>(`/api/push/${path}`, { method, body: JSON.stringify(body) });
}

export function PushPreferences() {
  const supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [keyBytes, setKeyBytes] = useState<Uint8Array<ArrayBuffer>>();
  const [device, setDevice] = useState<PushSubscription | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [events, setEvents] = useState(defaultEvents);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (!supported) return;
    let active = true;
    navigator.serviceWorker.getRegistration().then(async worker => {
      if (!worker) throw new Error('Install or reload the production PWA to activate its service worker.');
      const ready = await navigator.serviceWorker.ready;
      const [{ key }, subscription] = await Promise.all([
        request<{ key: string }>('/api/push/key'),
        ready.pushManager.getSubscription(),
      ]);
      if (!active) return;
      setRegistration(ready);
      setKeyBytes(Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0)));
      setDevice(subscription);
      if (!subscription) return;
      const data = await apiCall<{ events: EventKind[] | null }>('preferences', 'POST', { endpoint: subscription.endpoint });
      if (!active || !data.events) return;
      setEnabled(true);
      setEvents(data.events);
    }).catch(error => { if (active) setStatus(error.message); });
    return () => { active = false; };
  }, [supported]);

  async function update(action: 'save' | 'disable' | 'test') {
    if (!registration || busy) return;
    setBusy(true);
    setStatus('');
    try {
      let subscription = device;
      if (action === 'save') {
        if (Notification.permission === 'denied') {
          throw new Error('Allow notifications in your browser settings to continue.');
        }
        if (!subscription) {
          // Safari requires subscribe() to run directly from a click or tap.
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes });
          setDevice(subscription);
        }
        await apiCall('subscription', 'PUT', { subscription: subscription.toJSON(), events });
        setEnabled(true);
        setStatus('Preferences saved for this device.');
      } else if (subscription && action === 'disable') {
        await apiCall('disable', 'POST', { endpoint: subscription.endpoint });
        setEnabled(false);
        await subscription.unsubscribe();
        setDevice(null);
        setStatus('Notifications disabled for this device.');
      } else if (subscription) {
        await apiCall('test', 'POST', { endpoint: subscription.endpoint });
        setStatus('The push service accepted the test notification.');
      }
    } catch (error) { setStatus((error as Error).message); }
    finally { setBusy(false); }
  }

  return <details className="rounded-xl border border-zinc-800 p-4">
    <summary className="min-h-11 cursor-pointer py-2 font-semibold">Push notifications</summary>
    <p className="mb-3 text-sm text-zinc-400">Agent alerts come from configured hooks. On iPhone and iPad, open xlab-bash from the Home Screen.</p>
    {!supported ? <p>Web Push is unavailable in this browser or context.</p> : <fieldset disabled={busy || !registration || !keyBytes}>
      <legend className="text-sm">Notify this device for</legend>
      <div className="flex flex-wrap gap-3">{defaultEvents.map(event => <label className="flex min-h-11 items-center gap-2" key={event}>
        <input type="checkbox" checked={events.includes(event)} onChange={e => setEvents(old =>
          e.target.checked ? [...old, event] : old.filter(item => item !== event))} />{labels[event]}
      </label>)}</div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => void update('save')}>{enabled ? 'Save preferences' : 'Enable on this device'}</button>
        <button type="button" className={button} disabled={!enabled} onClick={() => void update('test')}>Test notification</button>
        <button type="button" className={button} disabled={!enabled} onClick={() => void update('disable')}>Disable on this device</button>
      </div>
    </fieldset>}
    {status && <p className="mt-2 text-sm" role="status">{status}</p>}
  </details>;
}
