import { PushPreferences } from './PushPreferences.tsx';
import { useEffect, useRef, useState } from 'react';
import { Asterisk, Bot, CircleHelp, CodeXml, Play, RefreshCw, Sparkle, Terminal } from 'lucide-react';
import { RepositoryPanel } from './RepositoryPanel.tsx';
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

const agents = {
  codex: { label: 'Codex', color: '#22d3ee', Icon: CodeXml },
  claude: { label: 'Claude Code', color: '#f97316', Icon: Asterisk },
  gemini: { label: 'Gemini CLI', color: '#a78bfa', Icon: Sparkle },
  bash: { label: 'Bash', color: '#d4d4d8', Icon: Terminal },
};
const labels: Record<string, string> = Object.fromEntries(Object.entries(agents).map(([id, agent]) => [id, agent.label]));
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
  const [search, setSearch] = useState('');
  const [attachment, setAttachment] = useState('all');
  const [repository, setRepository] = useState<{ target: AgentTarget; session: string }>();
  const [launchOpen, setLaunchOpen] = useState(false);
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

  const sessionCount = rows.reduce((total, row) => total + (row.sessions?.length ?? 0), 0);
  const attachedCount = rows.reduce((total, row) => total + (row.sessions?.filter(item => item.attached).length ?? 0), 0);
  const searchText = search.trim().toLowerCase();
  const matchingSessions = (row: TargetRow) => row.sessions?.filter(item =>
    (attachment === 'all' || item.attached === (attachment === 'attached')) &&
    [describe(row), item.name, ...(item.agents ?? [])].join(' ').toLowerCase().includes(searchText));

  return <section className="min-h-0 flex-1 overflow-y-auto px-4 py-6 text-zinc-100 sm:p-8">
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
          <span className="btn-accent-soft grid size-11 place-items-center rounded-xl border"><Bot size={22} /></span>
          Agents
        </h1>
        <div className="flex flex-wrap gap-2">
          <button className={button} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={16} className="mr-2 inline" />Refresh</button>
          <button type="button" aria-expanded={launchOpen} aria-controls="agent-launch"
            className="btn-accent inline-flex min-h-11 items-center gap-2 rounded-xl px-4 font-semibold"
            onClick={() => setLaunchOpen(value => !value)}><Play size={16} />New session</button>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-800">
        {[['Sessions', sessionCount], ['Attached', attachedCount], ['Detached', sessionCount - attachedCount]].map(([label, count]) =>
          <div key={label} className="bg-zinc-950 p-3 sm:p-4">
            <dt className="text-sm text-zinc-400">{label}</dt>
            <dd className="font-mono-term text-xl font-semibold">{count}</dd>
          </div>)}
      </dl>
      <form id="agent-launch" hidden={!launchOpen} onSubmit={event => { event.preventDefault(); void execute(true); }}
        className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4">
        <h2 className="font-semibold">Launch a session</h2>
        <fieldset disabled={busy} className="grid gap-3 text-sm sm:grid-cols-2 [&>label]:min-w-0">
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
          <fieldset className="grid grid-cols-2 gap-2 sm:col-span-2 sm:grid-cols-4">
            <legend className="mb-2">Agent</legend>
            {Object.entries(agents).map(([id, { label, color, Icon }]) =>
              <label key={id} className="relative min-w-0">
                <input type="radio" name="agent" value={id} checked={tool === id}
                  onChange={() => setTool(id)} disabled={installed !== undefined && !installed.includes(id)}
                  className="peer sr-only" />
                <span className="flex min-h-12 cursor-pointer items-center gap-2 rounded-xl border border-zinc-800 px-2 peer-checked:border-current peer-checked:bg-zinc-900 peer-focus-visible:outline-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-40"
                  style={{ color }}><Icon size={17} className="shrink-0" />{label}</span>
              </label>)}
          </fieldset>
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" className={button} disabled={!target || !validUser} onClick={() => void execute(false)}>Detect tools</button>
            <button className="btn-accent min-h-11 rounded-xl px-3 font-semibold disabled:opacity-40" disabled={!target || !validUser || (installed !== undefined && !installed.includes(tool))}>Launch and attach</button>
          </div>
        </fieldset>
        {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
      </form>
      {hosts.length > 0 && <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
        <input type="search" aria-label="Search sessions" placeholder="Search sessions"
          className={field} value={search} onChange={event => setSearch(event.target.value)} />
        <select aria-label="Filter tmux attachment" className={field} value={attachment} onChange={event => setAttachment(event.target.value)}>
          <option value="all">All sessions</option>
          <option value="attached">Attached</option>
          <option value="detached">Detached</option>
        </select>
      </div>}
      {(searchText || attachment !== 'all') && !rows.some(row => matchingSessions(row)?.length) &&
        <p role="status" className="text-zinc-400">No matching sessions.</p>}
      {!hosts.length && <p className="text-zinc-400">Save an SSH host to discover agents.</p>}
      {hosts.length > 0 && !rows.length && <p role="status" className="text-zinc-400">Discovering sessions…</p>}
      {rows.filter(row => (!searchText && attachment === 'all') || matchingSessions(row)?.length).map(row =>
        <article className="min-w-0 space-y-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4" key={keyOf(row)}>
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
        {(!row.containerId || row.username === (users[keyOf(row)] ?? 'root')) && matchingSessions(row)?.map(item => <div key={item.name}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-black p-3">
          <div className="min-w-0 space-y-2 break-words">
            <h3 className="text-lg font-semibold">{item.name}</h3>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {Object.values(agents).filter(agent => item.agents?.includes(agent.label)).map(({ label, color, Icon }) =>
                <span key={label} className="inline-flex items-center gap-1 rounded-lg border border-current px-2 py-1" style={{ color }}>
                  <Icon size={14} />{label}
                </span>)}
              {!item.agents?.length && <span className="text-zinc-400">Agent unidentified</span>}
              <span className="rounded-lg bg-zinc-900 px-2 py-1 text-zinc-200">tmux {item.attached ? 'Attached' : 'Detached'}</span>
              <span className="inline-flex items-center gap-1 text-zinc-400"><CircleHelp size={14} />Activity: Unknown</span>
            </div>
          </div>
          <div className="flex gap-2">
            <button className={button} onClick={() => setRepository({ target: { hostId: row.hostId, containerId: row.containerId, username: row.username }, session: item.name })}>Git</button>
            <button className="btn-accent min-h-11 rounded-xl px-4 font-semibold" onClick={() => attach(row, item.name)}>Attach</button>
          </div>
        </div>)}
      </article>)}
      <PushPreferences />
    </div>
    {repository && <RepositoryPanel target={repository.target} session={repository.session} close={() => setRepository(undefined)} />}
  </section>;
}
