import { PushPreferences } from './PushPreferences.tsx';
import { useEffect, useRef, useState } from 'react';
import { Bot, RefreshCw } from 'lucide-react';
import { api, request } from '../lib/api.ts';
import type { HostSummary, TmuxSession } from '../types/index.ts';

export interface AgentTarget {
  hostId: string;
  containerId?: string;
  username: string;
}

interface TargetRow extends AgentTarget {
  hostName: string;
  containerName?: string;
  sessions?: TmuxSession[];
  error?: string;
}

const labels: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini CLI', bash: 'Bash' };
const button = 'min-h-11 rounded-lg border border-zinc-700 px-3 disabled:opacity-40 hover:bg-zinc-900';
const field = 'min-h-11 w-full rounded-lg border border-zinc-700 bg-black px-3 text-white';
const keyOf = (row: AgentTarget) => JSON.stringify([row.hostId, row.containerId ?? '']);
const describe = (row: TargetRow) => [row.hostName, row.containerId && `LXC ${row.containerId} ${row.containerName ?? ''}`, row.username].filter(Boolean).join(' · ');

function load<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; }
  catch { return fallback; }
}

async function eachBounded<T>(items: T[], fn: (item: T) => Promise<void>, stopped: () => boolean) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, 4) }, async () => {
    while (!stopped() && index < items.length) await fn(items[index++]);
  }));
}

export function AgentsView({ hosts, attach }: {
  hosts: HostSummary[];
  attach: (target: AgentTarget, session: string) => void;
}) {
  const [users, setUsers] = useState(() => load<Record<string, string>>('xlab-agent-users', {}));
  const [recent, setRecent] = useState(() => load<Record<string, { paths: string[]; tool: string }>>('xlab-agent-launch', {}));
  const [rows, setRows] = useState<TargetRow[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState('');
  const [draftUser, setDraftUser] = useState<string>();
  const [path, setPath] = useState('');
  const [session, setSession] = useState('');
  const [tool, setTool] = useState('codex');
  const [installed, setInstalled] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const launchLock = useRef(false);
  const target = rows.find(row => keyOf(row) === selected);
  const savedUser = target?.containerId ? users[selected] ?? 'root' : target?.username;
  const username = target?.containerId ? draftUser ?? savedUser : savedUser;
  const validUser = !target?.containerId || (username !== undefined && /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(username));
  const historyKey = JSON.stringify([selected, username]);
  const preference = recent[historyKey];

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const stopped = () => cancelled;
    const update = (row: TargetRow) => {
      if (cancelled) return;
      setRows(previous => [...previous.filter(item => keyOf(item) !== keyOf(row)), row]
        .sort((a, b) => describe(a).localeCompare(describe(b))));
    };
    const poll = async () => {
      const containers: TargetRow[] = [];
      const liveKeys = new Set<string>();
      await eachBounded(hosts, async host => {
        const row = { hostId: host.id, hostName: host.name, username: host.username };
        liveKeys.add(keyOf(row));
        try {
          const { sessions } = await api.listTmuxSessions(host.id);
          update({ ...row, sessions });
        } catch (error) { update({ ...row, error: (error as Error).message }); }
        if (cancelled) return;
        try {
          const listing = await api.listContainers(host.id);
          if (listing.error) throw new Error(listing.error);
          for (const container of listing.containers.filter(item => item.status === 'running')) {
            const child = { ...row, containerId: container.id, containerName: container.hostname };
            const key = keyOf(child);
            liveKeys.add(key);
            containers.push({ ...child, username: users[key] ?? 'root' });
          }
        } catch (error) {
          if (!cancelled) setRows(previous => previous.map(item => keyOf(item) === keyOf(row)
            ? { ...item, error: [item.error, `LXC discovery: ${(error as Error).message}`].filter(Boolean).join(' · ') }
            : item));
        }
      }, stopped);
      if (cancelled) return;
      setRows(previous => previous.filter(row => liveKeys.has(keyOf(row))));
      await eachBounded(containers, async row => {
        try {
          const { sessions } = await api.listContainerSessions(row.hostId, row.containerId!, row.username);
          update({ ...row, sessions });
        } catch (error) { update({ ...row, error: (error as Error).message }); }
      }, stopped);
      if (!cancelled) timer = setTimeout(poll, 30000);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [hosts, users, refresh]);

  useEffect(() => {
    setInstalled(undefined);
    setPath(preference?.paths[0] ?? '');
    setTool(preference?.tool ?? 'codex');
    setMessage('');
  }, [selected, savedUser]);

  function changeUser(row: TargetRow, value: string) {
    const next = { ...users, [keyOf(row)]: value };
    setUsers(next);
    try { localStorage.setItem('xlab-agent-users', JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  }

  async function execute(launch: boolean) {
    if (!target || !username || !validUser || launchLock.current) return;
    const details = { hostId: target.hostId, containerId: target.containerId, username };
    if (launch && !window.confirm(`Launch ${labels[tool]} as ${username} in ${session}?`)) return;
    launchLock.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await request<{ tools?: string[] }>(`/api/agents/${launch ? 'launch' : 'tools'}`, {
        method: 'POST', body: JSON.stringify({ ...details, path, session, tool }),
      });
      if (!launch) {
        setInstalled(result.tools ?? []);
        setMessage(result.tools?.length ? `Installed: ${result.tools.map(item => labels[item]).join(', ')}` : 'No supported CLI found.');
        return;
      }
      const next = { ...recent, [historyKey]: { tool, paths: [path, ...(preference?.paths ?? []).filter(p => p !== path)].slice(0, 8) } };
      setRecent(next);
      try { localStorage.setItem('xlab-agent-launch', JSON.stringify(next)); } catch { /* Session is already running. */ }
      if (target.containerId && username !== savedUser) changeUser(target, username);
      attach(details, session);
    } catch (error) { setMessage((error as Error).message); }
    finally { launchLock.current = false; setBusy(false); }
  }

  return <section className="flex-1 overflow-y-auto p-4 text-zinc-100">
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Bot size={22} /> Agents</h1>
        <button className={button} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={16} className="mr-2 inline" />Refresh</button>
      </div>
      <form onSubmit={event => { event.preventDefault(); void execute(true); }} className="space-y-3 rounded-xl border border-zinc-800 p-4">
        <h2 className="font-semibold">Launch a session</h2>
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <label>Target<select required className={field} value={selected} onChange={event => { setSelected(event.target.value); setDraftUser(undefined); }}>
            <option value="">Select a saved host or container</option>
            {rows.map(row => <option key={keyOf(row)} value={keyOf(row)}>{describe(row)}</option>)}
          </select></label>
          <label>Linux username<input className={field} value={username ?? ''} readOnly={!target?.containerId}
            placeholder="Select a target" autoCapitalize="none" spellCheck={false} maxLength={32}
            onChange={event => { setDraftUser(event.target.value); setInstalled(undefined); }} /></label>
          <label>Repository directory<input className={field} required value={path} list="agent-paths" placeholder="/home/user/project" onChange={event => setPath(event.target.value)} /></label>
          <datalist id="agent-paths">{preference?.paths.map(item => <option key={item} value={item} />)}</datalist>
          <label>Session name<input className={field} required pattern="[A-Za-z0-9_\\-]{1,64}" value={session} onChange={event => setSession(event.target.value)} /></label>
          <label>Agent<select className={field} value={tool} onChange={event => setTool(event.target.value)}>
            {Object.entries(labels).map(([id, label]) => <option key={id} value={id} disabled={installed !== undefined && !installed.includes(id)}>{label}</option>)}
          </select></label>
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" className={button} disabled={!target || !validUser} onClick={() => void execute(false)}>Detect tools</button>
            <button className={button} disabled={!target || !validUser || (installed !== undefined && !installed.includes(tool))}>Launch and attach</button>
          </div>
        </fieldset>
        {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
      </form>
      <PushPreferences />
      {!hosts.length && <p className="text-zinc-400">Save an SSH host to discover agents.</p>}
      {hosts.length > 0 && !rows.length && <p role="status" className="text-zinc-400">Discovering sessions…</p>}
      {rows.map(row => <article className="space-y-2 rounded-xl border border-zinc-800 p-4" key={keyOf(row)}>
        <h2 className="break-words font-semibold">{describe(row)}</h2>
        {row.containerId && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          if (selected === keyOf(row)) setDraftUser(undefined);
          changeUser(row, String(new FormData(event.currentTarget).get('username')));
        }}>
          <label className="min-w-0 flex-1">Linux username<input key={users[keyOf(row)]} name="username" required
            pattern="[A-Za-z_][A-Za-z0-9_.\\-]{0,31}" className={field} defaultValue={users[keyOf(row)] ?? 'root'} /></label>
          <button className={button}>Save username</button>
        </form>}
        {row.error && <p className="break-words text-sm text-amber-300">{row.sessions ? row.error : `Unavailable · ${row.error}`}</p>}
        {row.sessions?.length === 0 && <p className="text-sm text-zinc-400">No sessions</p>}
        {(!row.containerId || row.username === (users[keyOf(row)] ?? 'root')) && row.sessions?.map(item => <div key={item.name} className="flex items-center justify-between gap-2 border-t border-zinc-800 pt-2">
          <div className="min-w-0 break-words"><strong>{item.name}</strong>
            <div className="text-sm text-zinc-400">{item.agents?.join(', ') || 'Agent unidentified'} · {item.attached ? 'Attached' : 'Detached'}</div>
          </div>
          <button className={button} onClick={() => attach(row, item.name)}>Attach</button>
        </div>)}
      </article>)}
    </div>
  </section>;
}
