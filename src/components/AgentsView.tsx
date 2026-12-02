import { useEffect, useRef, useState } from 'react';
import { Asterisk, ChevronDown, CodeXml, FolderOpen, GitBranch, Play, Plus, RefreshCw, ScanLine, Server, Settings2, Sparkle, Terminal, X, Zap, type LucideIcon } from 'lucide-react';
import { RepositoryPanel } from './RepositoryPanel.tsx';
import { PendingApprovals } from './PendingApprovals.tsx';
import { api, request } from '../lib/api.ts';
import { agentTools, isAgentTool, type AgentTool, type HostSummary, type TmuxSession } from '../types/index.ts';

export interface AgentTarget {
  hostId: string;
  containerId?: string;
  username: string;
}

interface TargetRow extends AgentTarget {
  hostName: string;
  hostname: string;
  containerName?: string;
  sessions?: TmuxSession[];
  error?: string;
  containerError?: string;
}

const agents: Record<AgentTool, { label: string; color: string; Icon: LucideIcon }> = {
  codex: { label: 'Codex', color: '#22d3ee', Icon: CodeXml },
  claude: { label: 'Claude Code', color: '#f97316', Icon: Asterisk },
  gemini: { label: 'Gemini CLI', color: '#a78bfa', Icon: Sparkle },
  opencode: { label: 'OpenCode', color: '#60a5fa', Icon: ScanLine },
  bash: { label: 'Bash', color: '#d4d4d8', Icon: Terminal },
};
const button = 'min-h-11 rounded-lg border border-zinc-700 px-3 disabled:opacity-40 hover:bg-zinc-900';
const field = 'min-h-11 w-full rounded-lg border border-zinc-700 bg-black px-3 text-white';
const keyOf = (row: AgentTarget) => JSON.stringify([row.hostId, row.containerId ?? '']);
const describe = (row: TargetRow) => [
  row.hostName === row.hostname ? row.hostname : `${row.hostName} (${row.hostname})`,
  row.containerId && [`LXC ${row.containerId}`, row.containerName].filter(Boolean).join(' '),
  row.username,
].filter(Boolean).join(' · ');

function explainDiscoveryError(error: string, containers: boolean) {
  if (containers) return 'Container discovery is unavailable. Check the saved host’s Proxmox access.';
  if (/tmux.*(?:not installed|not found|no such file)/i.test(error)) return 'tmux is unavailable for this Linux user.';
  if (/runuser:.*(?:does not exist|unknown)|invalid linux username/i.test(error)) return 'Check the Linux username for this target.';
  return 'Session discovery failed for this target. Check its connection and Linux user access.';
}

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

export function AgentsView({ hosts, attach, attachVerified, resume, quickConnect, openHosts, openFiles }: {
  hosts: HostSummary[];
  quickConnect: () => void;
  openHosts: () => void;
  openFiles: () => void;
  attach: (target: AgentTarget, session: string) => void;
  attachVerified: (target: AgentTarget, session: string) => Promise<void>;
  resume?: () => Promise<void>;
}) {
  const [users, setUsers] = useState(() => load<Record<string, string>>('xlab-agent-users', {}));
  const [recent, setRecent] = useState(() => load<Record<string, { paths: string[]; tool: AgentTool }>>('xlab-agent-launch', {}));
  const [rows, setRows] = useState<TargetRow[]>([]);
  const [discovering, setDiscovering] = useState(true);
  const targetInput = useRef<HTMLSelectElement>(null);
  const discoveryDialog = useRef<HTMLDialogElement>(null);
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [attachment, setAttachment] = useState('all');
  const [repository, setRepository] = useState<{ target: AgentTarget; session: string }>();
  const [launchOpen, setLaunchOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [draftUser, setDraftUser] = useState<string>();
  const [path, setPath] = useState('');
  const [session, setSession] = useState('');
  const [tool, setTool] = useState<AgentTool>('codex');
  const [openCodeBridge, setOpenCodeBridge] = useState(false);
  const [installed, setInstalled] = useState<AgentTool[]>();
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
    const poll = async () => {
      setDiscovering(true);
      const targets: TargetRow[] = [];
      const containers: TargetRow[] = [];
      await eachBounded(hosts, async host => {
        const row: TargetRow = { hostId: host.id, hostName: host.name, hostname: host.host, username: host.username };
        targets.push(row);
        try {
          row.sessions = (await api.listTmuxSessions(host.id)).sessions;
        } catch (error) { row.error = (error as Error).message; }
        if (cancelled) return;
        try {
          const listing = await api.listContainers(host.id);
          if (listing.error) throw new Error(listing.error);
          for (const container of listing.containers.filter(item => item.status === 'running')) {
            const child = { hostId: host.id, hostName: host.name, hostname: host.host,
              containerId: container.id, containerName: container.hostname, username: 'root' };
            child.username = users[keyOf(child)] ?? 'root';
            containers.push(child);
          }
        } catch (error) { row.containerError = (error as Error).message; }
      }, stopped);
      if (cancelled) return;
      await eachBounded(containers, async row => {
        try {
          row.sessions = (await api.listContainerSessions(row.hostId, row.containerId!, row.username)).sessions;
        } catch (error) { row.error = (error as Error).message; }
      }, stopped);
      if (cancelled) return;
      setRows([...targets, ...containers].sort((a, b) => describe(a).localeCompare(describe(b))));
      setDiscovering(false);
      timer = setTimeout(poll, 30000);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [hosts, users, refresh]);

  useEffect(() => {
    setInstalled(undefined);
    setPath(preference?.paths[0] ?? '');
    setTool(isAgentTool(preference?.tool) ? preference.tool : 'codex');
    setMessage('');
  }, [selected, savedUser]);

  useEffect(() => {
    if (launchOpen) targetInput.current?.focus();
  }, [launchOpen]);

  function changeUser(row: TargetRow, value: string) {
    const next = { ...users, [keyOf(row)]: value };
    setUsers(next);
    try { localStorage.setItem('xlab-agent-users', JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  }

  async function execute(launch: boolean) {
    if (!target || !username || !validUser || launchLock.current) return;
    const details = { hostId: target.hostId, containerId: target.containerId, username };
    if (launch && !window.confirm(`Launch ${agents[tool].label} as ${username} in ${session}?`)) return;
    launchLock.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await request<{ tools?: string[] }>(`/api/agents/${launch ? 'launch' : 'tools'}`, {
        method: 'POST', body: JSON.stringify({ ...details, path, session, tool, openCodeBridge: tool === 'opencode' && openCodeBridge }),
      });
      if (!launch) {
        const available = result.tools?.filter(isAgentTool) ?? [];
        setInstalled(available);
        setMessage(available.length ? `Installed: ${available.map(item => agents[item].label).join(', ')}` : 'No supported CLI found.');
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

  const activeHosts = new Set(hosts.map(host => host.id));
  const sessionRows = rows.filter(row => activeHosts.has(row.hostId) &&
    (!row.containerId || row.username === (users[keyOf(row)] ?? 'root')));
  const diagnostics = sessionRows.flatMap(row => [
    ...(row.error ? [{ row, error: row.error, containers: false }] : []),
    ...(row.containerError ? [{ row, error: row.containerError, containers: true }] : []),
  ]);
  const sessionCount = sessionRows.reduce((total, row) => total + (row.sessions?.length ?? 0), 0);
  const attachedCount = sessionRows.reduce((total, row) => total + (row.sessions?.filter(item => item.attached).length ?? 0), 0);
  const searchText = search.trim().toLowerCase();
  const matchingSessions = (row: TargetRow) => row.sessions?.filter(item =>
    (attachment === 'all' || item.attached === (attachment === 'attached')) &&
    [describe(row), item.name, ...(item.agents ?? [])].join(' ').toLowerCase().includes(searchText));

  return <section aria-label="Agents workspace" className="min-h-0 flex-1 overflow-y-auto bg-black px-4 py-5 text-zinc-100 sm:px-8 sm:py-10">
    <div className="mx-auto max-w-5xl space-y-5 sm:space-y-7">
      <header className="rounded-2xl border border-zinc-800 bg-[#08080a] p-4 sm:p-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">XLab Bash</h1>
          </div>
          <button type="button" aria-expanded={launchOpen} aria-controls="agent-launch"
            className="btn-accent inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold"
            onClick={() => setLaunchOpen(value => !value)}><Plus size={17} aria-hidden="true" />New Session</button>
        </div>
        <dl aria-label="Workspace overview" className="mt-5 grid grid-cols-3 divide-x divide-zinc-800 border-t border-zinc-800 pt-4 sm:mt-7">
          {[['Sessions', sessionCount], ['Attached', attachedCount], ['Detached', sessionCount - attachedCount]].map(([label, count]) =>
            <div key={label} className="flex flex-col-reverse gap-0.5 px-3 first:pl-0 sm:px-5">
              <dt className="text-xs text-zinc-400 sm:text-sm">{label}</dt>
              <dd className="font-mono-term text-2xl font-semibold tabular-nums">{count}</dd>
            </div>)}
        </dl>
      </header>
      <form id="agent-launch" hidden={!launchOpen} onSubmit={event => { event.preventDefault(); void execute(true); }}
        className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-950 p-4">
        <h2 className="font-semibold">Launch a session</h2>
        <fieldset disabled={busy} className="grid gap-3 text-sm sm:grid-cols-2 [&>label]:min-w-0">
          <label>Target<select ref={targetInput} required className={field} value={selected} onChange={event => { setSelected(event.target.value); setDraftUser(undefined); }}>
            <option value="">Select a saved host or container</option>
            {rows.map(row => <option key={keyOf(row)} value={keyOf(row)}>{describe(row)}</option>)}
          </select></label>
          <label>Linux username<input className={field} value={username ?? ''} readOnly={!target?.containerId}
            placeholder="Select a target" autoCapitalize="none" spellCheck={false} maxLength={32}
            onChange={event => { setDraftUser(event.target.value); setInstalled(undefined); }} /></label>
          <label>Repository directory<input className={field} required value={path} list="agent-paths" placeholder="/home/user/project" onChange={event => setPath(event.target.value)} /></label>
          <datalist id="agent-paths">{preference?.paths.map(item => <option key={item} value={item} />)}</datalist>
          <label>Session name<input className={field} required pattern="[A-Za-z0-9_\\-]{1,64}" value={session} onChange={event => setSession(event.target.value)} /></label>
          <fieldset className="grid grid-cols-2 gap-2 sm:col-span-2 sm:grid-cols-5">
            <legend className="mb-2">Agent</legend>
            {agentTools.map(id => {
              const { label, color, Icon } = agents[id];
              return <label key={id} className="relative min-w-0">
                <input type="radio" name="agent" value={id} checked={tool === id}
                  onChange={() => setTool(id)} disabled={installed !== undefined && !installed.includes(id)}
                  className="peer sr-only" />
                <span className="flex min-h-12 cursor-pointer items-center gap-2 rounded-xl border border-zinc-800 px-2 peer-checked:border-current peer-checked:bg-zinc-900 peer-focus-visible:outline-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-40"
                  style={{ color }}><Icon size={17} className="shrink-0" aria-hidden="true" />{label}</span>
              </label>;
            })}
          </fieldset>
          {tool === 'opencode' && <label className="flex items-center gap-2 sm:col-span-2">
            <input type="checkbox" checked={openCodeBridge} onChange={event => setOpenCodeBridge(event.target.checked)} />
            Use the installed OpenCode V2 approvals plugin (standalone)
          </label>}
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" className={button} disabled={!target || !validUser} onClick={() => void execute(false)}>Detect tools</button>
            <button className="btn-accent min-h-11 rounded-xl px-3 font-semibold disabled:opacity-40" disabled={!target || !validUser || (installed !== undefined && !installed.includes(tool))}>Launch and attach</button>
          </div>
        </fieldset>
        {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
      </form>
      <section aria-label="Session discovery" className="space-y-2">
        <details className="group rounded-2xl border border-zinc-800 bg-[#08080a]">
          <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-3.5 py-2 [&::-webkit-details-marker]:hidden sm:px-5">
            <span className="btn-accent-soft grid size-9 shrink-0 place-items-center rounded-lg border">
              <Terminal size={18} aria-hidden="true" />
            </span>
            <span className="flex-1 text-sm font-semibold sm:text-base">Available Sessions</span>
            <span className="rounded-md bg-zinc-900 px-2 py-1 text-xs tabular-nums text-zinc-300">{sessionCount}</span>
            <ChevronDown size={17} className="shrink-0 text-zinc-400 group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="space-y-3 border-t border-zinc-800 p-3 sm:p-4">
            <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
              <input type="search" aria-label="Search sessions" placeholder="Search sessions"
                className={field} value={search} onChange={event => setSearch(event.target.value)} />
              <select aria-label="Filter tmux attachment" className={field} value={attachment} onChange={event => setAttachment(event.target.value)}>
                <option value="all">All sessions</option>
                <option value="attached">Attached</option>
                <option value="detached">Detached</option>
              </select>
            </div>
            {!sessionRows.some(row => matchingSessions(row)?.length) && <p role="status" className="text-sm text-zinc-400">
              {!hosts.length ? 'Save an SSH host to discover sessions.'
                : discovering && !sessionCount ? 'Discovering sessions…'
                : searchText || attachment !== 'all' ? 'No matching sessions.' : 'No tmux sessions found.'}
            </p>}
            {sessionRows.map(row => matchingSessions(row)?.map(item => <article key={JSON.stringify([keyOf(row), item.name])}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-black p-3 sm:p-4">
              <div className="min-w-0 flex-[1_1_16rem] space-y-1.5 wrap-anywhere">
                <h3 className="text-base font-semibold">{item.name}</h3>
                <p className="text-xs text-zinc-400">{describe(row)}</p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  {Object.values(agents).filter(agent => item.agents?.includes(agent.label)).map(({ label, color, Icon }) =>
                    <span key={label} className="inline-flex items-center gap-1" style={{ color }}><Icon size={14} aria-hidden="true" />{label}</span>)}
                  <span className="inline-flex items-center gap-1.5 text-zinc-300">
                    <span className={`size-1.5 rounded-full ${item.attached ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                    {item.attached ? 'Attached' : 'Detached'}
                  </span>
                </div>
              </div>
              <div className="flex gap-2">
                <button className={`${button} inline-flex items-center gap-1.5 text-sm`} onClick={() => setRepository({
                  target: { hostId: row.hostId, containerId: row.containerId, username: row.username }, session: item.name,
                })}><GitBranch size={15} aria-hidden="true" />Git</button>
                <button className="btn-accent min-h-11 rounded-lg px-3 text-sm font-semibold" onClick={() => attach(row, item.name)}>Attach</button>
              </div>
            </article>))}
          </div>
        </details>
        <button type="button" onClick={() => discoveryDialog.current?.showModal()}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-zinc-400 hover:bg-zinc-950 hover:text-zinc-100">
          <Settings2 size={16} aria-hidden="true" />Manage Discovery
        </button>
      </section>
      <PendingApprovals open={item => void attachVerified(item, item.session)} />
      <section aria-labelledby="quick-access">
        <h2 id="quick-access" className="mb-2.5 text-sm font-semibold text-zinc-300">Quick Access</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          {[
            { label: 'Quick Connect', Icon: Zap, action: quickConnect },
            { label: 'My Hosts', Icon: Server, action: openHosts },
            { label: 'AI Launcher', Icon: Sparkle, action: () => setLaunchOpen(true) },
            { label: 'File Manager', Icon: FolderOpen, action: openFiles },
            ...(resume ? [{ label: 'Resume Last Session', Icon: Play, action: () => void resume() }] : []),
          ].map(({ label, Icon, action }) => <button type="button" key={label} onClick={action}
            aria-controls={label === 'AI Launcher' ? 'agent-launch' : undefined}
            aria-expanded={label === 'AI Launcher' ? launchOpen : undefined}
            className="flex min-h-19 min-w-0 flex-col items-start justify-center gap-2 rounded-xl border border-zinc-800 bg-[#08080a] px-3 py-2 text-left text-sm font-medium hover:border-accent hover:bg-zinc-950 sm:p-4">
            <Icon size={18} className="text-accent" aria-hidden="true" />{label}
          </button>)}
        </div>
      </section>
      {repository && <RepositoryPanel target={repository.target} session={repository.session} close={() => setRepository(undefined)} />}
      <dialog ref={discoveryDialog} aria-labelledby="discovery-title"
        className="m-auto max-h-[min(85dvh,48rem)] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-2xl border border-zinc-700 bg-black p-4 text-zinc-100 backdrop:bg-black/75 sm:p-6">
        <div className="space-y-4">
          <header className="flex items-center justify-between gap-2">
            <h2 id="discovery-title" className="text-lg font-semibold sm:text-xl">Manage Discovery</h2>
            <button type="button" className={button} aria-label="Close discovery" onClick={() => discoveryDialog.current?.close()}><X size={18} /></button>
          </header>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={`${button} inline-flex items-center gap-2 text-sm`} onClick={() => setRefresh(value => value + 1)}>
              <RefreshCw size={15} aria-hidden="true" />Refresh discovery
            </button>
            {discovering && <span role="status" className="text-sm text-zinc-400">Discovering…</span>}
          </div>
          <details className="rounded-xl border border-zinc-800 px-3">
            <summary className="cursor-pointer py-3 text-sm font-semibold">Diagnostics ({diagnostics.length})</summary>
            <div className="space-y-3 pb-3 text-sm">
              {!diagnostics.length && <p className="text-zinc-400">No discovery issues reported.</p>}
              {diagnostics.map(({ row, error, containers }) => <div key={JSON.stringify([keyOf(row), containers])} className="wrap-anywhere">
                <p className="font-medium">{describe(row)}</p>
                <p className="text-zinc-400">{explainDiscoveryError(error, containers)}</p>
                <details className="text-zinc-400">
                  <summary className="cursor-pointer py-2 text-accent">Technical details</summary>
                  <pre className="whitespace-pre-wrap text-xs">{error}</pre>
                </details>
              </div>)}
            </div>
          </details>
          <section aria-labelledby="discovery-targets" className="space-y-2">
            <h3 id="discovery-targets" className="text-sm font-semibold">Discovery targets</h3>
            {!hosts.length && <p className="text-sm text-zinc-400">Save an SSH host to discover sessions.</p>}
            {rows.filter(row => activeHosts.has(row.hostId)).map(row => <article key={keyOf(row)} className="space-y-2 rounded-xl border border-zinc-800 p-3">
              <h4 className="wrap-anywhere text-sm font-medium">{describe({ ...row, username: row.containerId ? users[keyOf(row)] ?? 'root' : row.username })}</h4>
              {row.containerId && <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={event => {
                event.preventDefault();
                if (selected === keyOf(row)) setDraftUser(undefined);
                changeUser(row, String(new FormData(event.currentTarget).get('username')));
              }}>
                <label className="min-w-0 flex-[1_1_9rem]">Linux username<input key={users[keyOf(row)]} name="username" required
                  pattern="[A-Za-z_][A-Za-z0-9_.\-]{0,31}" className={field} defaultValue={users[keyOf(row)] ?? 'root'}
                  autoCapitalize="none" spellCheck={false} maxLength={32} /></label>
                <button className={button}>Save username</button>
              </form>}
            </article>)}
          </section>
        </div>
      </dialog>
    </div>
  </section>;
}
