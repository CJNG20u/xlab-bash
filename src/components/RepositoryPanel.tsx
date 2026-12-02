import { useEffect, useState } from 'react';
import { request } from '../lib/api.ts';
import type { AgentTarget } from './AgentsView.tsx';

interface Repository {
  root: string;
  branch: string;
  status: string;
  commits: string;
  repository?: string;
  diff: string;
  staged: string;
  filtersConfigured: boolean;
  truncated: boolean;
  actions?: { error?: string; runs?: { id: number; name: string; status: string; conclusion: string | null }[] };
}

export function RepositoryPanel({ target, session, close }: { target: AgentTarget; session: string; close: () => void }) {
  const [data, setData] = useState<Repository>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState({ revision: 0, actions: false });

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError('');
    void request<Repository>('/api/agents/repository', {
      method: 'POST', signal: abort.signal, body: JSON.stringify({ ...target, session, actions: query.actions }),
    }).then(result => {
      if (!abort.signal.aborted) setData(result);
    }).catch(err => {
      if (!abort.signal.aborted) { setError(err.message); setData(undefined); }
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [target.hostId, target.containerId, target.username, session, query]);

  const style = 'min-h-11 rounded-lg border border-zinc-700 px-3 hover:bg-zinc-900';
  const pre = 'overflow-auto rounded-lg border border-zinc-800 p-3 text-xs';
  const github = data?.repository ? `https://github.com/${data.repository}` : undefined;
  return <section className="absolute inset-0 z-30 overflow-auto bg-black p-4 text-zinc-100" aria-label="Session repository">
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold">Repository · {session}</h2>
        <button className={style} disabled={loading} onClick={() => setQuery({ ...query, revision: query.revision + 1 })}>Refresh</button>
        <button className={style} onClick={close}>Close</button>
      </div>
      {loading && <p role="status">Reading repository…</p>}
      {error && <p role="alert">{error}</p>}
      {data && <>
        <p className="break-all">{data.root} · <strong>{data.branch}</strong></p>
        <h3>Working tree</h3><pre className={pre}>{data.filtersConfigured ? 'Working tree inspection is unavailable when Git filters are configured.' : data.status || 'Clean'}</pre>
        {data.truncated && <p role="status">The working tree or diff exceeded its display limit.</p>}
        <h3>Recent commits</h3><pre className={pre}>{data.commits || 'No commits'}</pre>
        {!data.filtersConfigured && <details><summary className="min-h-11 cursor-pointer py-2">Unstaged diff</summary><pre className={pre}>{data.diff || 'No changes'}</pre></details>}
        <details><summary className="min-h-11 cursor-pointer py-2">Staged diff</summary><pre className={pre}>{data.staged || 'No changes'}</pre></details>
        {github && <div className="space-y-2">
          <a target="_blank" rel="noreferrer" href={github} className="inline-flex min-h-11 items-center underline">GitHub repository</a>
          <button className={style + ' ml-3'} disabled={loading} onClick={() => setQuery({ actions: true, revision: query.revision + 1 })}>Check Actions</button>
          {data.actions?.error && <p role="status">{data.actions.error}</p>}
          {data.actions?.runs?.map(run => <p key={run.id}><a className="underline" href={`${github}/actions/runs/${run.id}`} target="_blank" rel="noreferrer">{run.name} · {run.conclusion ?? run.status}</a></p>)}
          {data.actions?.runs?.length === 0 && <p>No workflow runs for this branch.</p>}
        </div>}
      </>}
    </div>
  </section>;
}
