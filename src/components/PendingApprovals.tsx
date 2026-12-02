import { useEffect, useState } from 'react';
import { request } from '../lib/api.ts';
import type { ApprovalDecision, PendingApproval } from '../types/index.ts';

export function PendingApprovals({ open }: { open: (item: PendingApproval) => void }) {
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const { approvals } = await request<{ approvals: PendingApproval[] }>('/api/approvals');
        if (!cancelled) setItems(approvals);
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) timer = setTimeout(refresh, 4000);
      }
    }
    if (!busy) void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [busy]);

  async function decide(item: PendingApproval, decision: ApprovalDecision) {
    setBusy(item.id);
    setMessage('');
    try {
      await request(`/api/approvals/${item.id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) });
      setMessage('Decision queued for the agent.');
    } catch {
      setMessage('This request is unavailable. Open the session to check the prompt.');
    } finally {
      setItems(current => current.filter(entry => entry.id !== item.id));
      setBusy(undefined);
    }
  }

  async function openInTerminal(item: PendingApproval) {
    try {
      await request(`/api/approvals/${item.id}/terminal`, { method: 'POST', signal: AbortSignal.timeout(1500) });
    } catch { /* The terminal is still available if the hook is unavailable. */ }
    open(item);
  }

  return <details className="rounded-2xl border border-zinc-800 bg-[#08080a]" open={Boolean(items.length || message) || undefined}>
    <summary className="min-h-12 cursor-pointer px-4 py-3 text-sm font-semibold">
      Pending approvals <span className="ml-2 text-zinc-400">{items.length}</span>
    </summary>
    <div className="space-y-2 border-t border-zinc-800 p-3">
      {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
      {!items.length && <p className="text-sm text-zinc-400">No recent approval or input requests.</p>}
      {items.map(item => <article key={item.id} className="space-y-2 rounded-xl border border-zinc-800 bg-black p-3 text-sm wrap-anywhere">
        <h3 className="font-semibold">{item.agent}</h3>
        <p className="text-zinc-400">{[item.hostName, item.containerId && `LXC ${item.containerId}`, item.username, item.session, item.repository].filter(Boolean).join(' · ')}</p>
        <p className="font-mono-term">{item.action}</p>
        <div className="flex flex-wrap gap-2">
          {item.interactive && <>
            <button type="button" className="btn-accent min-h-11 rounded-lg px-3" disabled={Boolean(busy)}
              onClick={() => void decide(item, 'approve')}>Approve</button>
            <button type="button" className="min-h-11 rounded-lg border border-zinc-700 px-3" disabled={Boolean(busy)}
              onClick={() => void decide(item, 'reject')}>Reject</button>
          </>}
          <button type="button" className="min-h-11 rounded-lg border border-zinc-700 px-3" onClick={() => void openInTerminal(item)}>Open Session</button>
        </div>
      </article>)}
    </div>
  </details>;
}
