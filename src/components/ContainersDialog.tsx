import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { ContainerListing, ContainerTerminalTarget, HostSummary, ProxmoxContainer, TmuxSession } from '../types/index.ts';

const action = 'min-h-11 rounded-lg border border-zinc-700 px-3 text-sm hover:bg-zinc-900 disabled:opacity-50';

interface Props {
  host: HostSummary;
  initial: ContainerListing;
  onClose: () => void;
  onConnect: (target: ContainerTerminalTarget) => void;
}

export function ContainersDialog({ host, initial, onClose, onConnect }: Props) {
  const [listing, setListing] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ProxmoxContainer | null>(null);

  const refresh = async () => {
    setBusy(true);
    try {
      const result = await api.listContainers(host.id);
      setListing(result.proxmox ? result : { ...result, error: 'Proxmox pct is unavailable on this host.' });
    } catch (error) {
      setListing({ ...listing, containers: [], error: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="containers-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/85 sm:p-4">
      <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-zinc-700 bg-zinc-950 p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="containers-title" className="font-semibold break-all">
            {selected ? `Sessions · LXC ${selected.id}` : `Containers · ${host.name}`}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close containers"
            className="w-11 h-11 shrink-0 grid place-items-center rounded-lg hover:bg-zinc-900">
            <X className="w-5 h-5" />
          </button>
        </div>
        {selected ? (
          <ContainerSessions key={selected.id} hostId={host.id} container={selected}
            onBack={() => setSelected(null)} onConnect={onConnect} />
        ) : (
          <>
            {busy && <p role="status" className="text-sm text-zinc-400">Checking containers…</p>}
            {!busy && listing.error && <p role="alert" className="text-sm text-red-400">{listing.error}</p>}
            {!busy && !listing.error && listing.containers.length === 0 && (
              <p className="text-sm text-zinc-400">No LXC containers found on this node.</p>
            )}
            <ul className="space-y-2">
              {listing.containers.map(container => (
                <li key={container.id} className="rounded-xl border border-zinc-800 p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="font-mono text-sm break-all">{container.id} · {container.hostname || 'Unnamed'}</span>
                    <span className={container.status === 'running' ? 'text-sm text-accent' : 'text-sm text-zinc-400'}>
                      {container.status === 'running' ? 'Running' : 'Stopped'}
                    </span>
                  </div>
                  {container.status === 'running' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" disabled={busy} className={action}
                        onClick={() => onConnect({ id: container.id })}>Connect</button>
                      <button type="button" disabled={busy} className={action}
                        onClick={() => setSelected(container)}>Sessions</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <button type="button" disabled={busy} className={action} onClick={() => void refresh()}>Refresh</button>
          </>
        )}
      </div>
    </div>
  );
}

function ContainerSessions({ hostId, container, onBack, onConnect }: {
  hostId: string;
  container: ProxmoxContainer;
  onBack: () => void;
  onConnect: Props['onConnect'];
}) {
  const [username, setUsername] = useState('root');
  const [query, setQuery] = useState({ user: 'root' });
  const [sessions, setSessions] = useState<TmuxSession[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const { user } = query;
    const controller = new AbortController();
    const { signal } = controller;
    api.listContainerSessions(hostId, container.id, user, signal)
      .then(result => { if (!signal.aborted) setSessions(result.sessions); })
      .catch(error => {
        if (!signal.aborted) setError(error instanceof Error ? error.message : 'Unable to list tmux sessions.');
      })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [hostId, container.id, query]);

  return (
    <>
      <button type="button" className={action} onClick={onBack}>Back to containers</button>
      <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        const user = username.trim();
        if (!user) return;
        setBusy(true);
        setError(undefined);
        setSessions([]);
        setUsername(user);
        setQuery({ user });
      }}>
        <label htmlFor="tmux-owner" className="block text-sm text-zinc-300">Linux user</label>
        <div className="flex flex-wrap gap-2">
          <input id="tmux-owner" required maxLength={32} value={username} autoCapitalize="none" spellCheck={false}
            onChange={event => setUsername(event.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-zinc-700 bg-black px-3 text-base" />
          <button type="submit" className={action} disabled={!username.trim()}>List sessions</button>
        </div>
      </form>
      {busy && <p role="status" className="text-sm text-zinc-400">Checking tmux sessions for {query.user}…</p>}
      {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-red-400">{error}</p>}
      {!busy && !error && sessions.length === 0 && (
        <p className="text-sm text-zinc-400">No tmux sessions found for {query.user}.</p>
      )}
      <ul className="space-y-2">
        {sessions.map(session => (
          <li key={session.name}>
            <button type="button" className={`${action} w-full py-2 text-left`}
              onClick={() => onConnect({ id: container.id, username: query.user, tmuxSession: session.name })}>
              <span className="font-mono break-all">{session.name}</span>
              <span className="block text-xs text-zinc-400">
                {session.attached ? 'Attached' : 'Detached'} · {session.windows} {session.windows === 1 ? 'window' : 'windows'}
                {session.agents?.length ? ` · ${session.agents.join(', ')}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
