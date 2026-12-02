import { hookEnvironment, hookHostIdentity } from './push.ts';
import { Router } from 'express';
import { getHostWithSecrets } from './db.ts';
import { containerScriptCommand, validateContainerId, validateContainerUser } from './proxmox.ts';
import { runSavedHostCommand } from './tmux.ts';
import { agentTools } from '../src/types/index.ts';
import { githubRepository, launchCommand, probeTools, repositoryCommand } from './agentCommands.ts';

export function resolveTarget(raw: Record<string, unknown>) {
  if (typeof raw.hostId !== 'string') throw new Error('Select a saved host.');
  const host = getHostWithSecrets(raw.hostId)?.summary;
  if (!host) throw new Error('Saved host not found.');
  if (raw.containerId === undefined) {
    if (raw.username !== undefined && raw.username !== host.username) throw new Error('Use the saved SSH username.');
    return { host, containerId: undefined, username: host.username };
  }
  return { host, containerId: validateContainerId(raw.containerId), username: validateContainerUser(raw.username) };
}

export function runOnTarget(target: ReturnType<typeof resolveTarget>, command: string) {
  return runSavedHostCommand(target.host.id, target.containerId
    ? containerScriptCommand(target.containerId, target.username, command)
    : command);
}

export function agentsRouter() {
  const router = Router();
  router.post('/tools', async (req, res) => {
    try {
      const result = await runOnTarget(resolveTarget(req.body ?? {}), probeTools);
      if (result.code !== 0) throw new Error('Unable to detect tools on this target.');
      res.json({ tools: agentTools.filter(tool => result.stdout.split(/\r?\n/).includes(tool)) });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });
  router.post('/launch', async (req, res) => {
    try {
      const body = req.body ?? {};
      const target = resolveTarget(body);
      if (body.openCodeBridge !== undefined && typeof body.openCodeBridge !== 'boolean') throw new Error('Invalid OpenCode bridge option.');
      const command = launchCommand(body.session, body.path, body.tool, (session, tool, path) =>
        tool === 'opencode' && !body.openCodeBridge ? {} :
          hookEnvironment({ hostId: target.host.id, containerId: target.containerId, username: target.username,
            session, tool, repository: path, hostIdentity: hookHostIdentity(target.host) }), body.openCodeBridge === true);
      const result = await runOnTarget(target, command);
      if (result.code !== 0) {
        if (result.code === 66) throw new Error('The remote directory does not exist or is inaccessible.');
        if (result.code === 127) throw new Error('The CLI, tmux, or Proxmox command is unavailable in the remote PATH.');
        if (/^duplicate session:/m.test(result.stderr)) {
          res.status(409).json({ error: 'That tmux session already exists. Attach to it or choose another name.' });
          return;
        }
        throw new Error('Launch could not be confirmed. Check remote permissions and refresh sessions before retrying.');
      }
      res.status(201).json({ ok: true });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });
  router.post('/repository', async (req, res) => {
    try {
      const body = req.body ?? {};
      const output = await runOnTarget(resolveTarget(body), repositoryCommand(body.session));
      if (output.code !== 0) throw new Error('The active tmux pane is unavailable or is outside a Git repository.');
      const [root, branch, status, commits, remote, diff, staged, filterConfig] = output.stdout.split('\0');
      if (filterConfig === undefined) throw new Error('Git returned an incomplete response.');
      const repository = githubRepository(remote);
      const actions = repository && body.actions === true ? await readActions(repository, branch.trim()) : undefined;
      res.json({ root: root.replace(/\n$/, ''), branch: branch.trim(), status, commits, repository, diff, staged, actions,
        filtersConfigured: filterConfig !== '1',
        truncated: Buffer.byteLength(status) >= 12000 || Buffer.byteLength(diff) >= 18000 || Buffer.byteLength(staged) >= 18000 });
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
    }
  });
  return router;
}


async function readActions(repository: string, branch: string) {
  const url = new URL(`https://api.github.com/repos/${repository}/actions/runs`);
  url.search = new URLSearchParams({ branch, per_page: '5' }).toString();
  const token = process.env.GITHUB_ACTIONS_TOKEN;
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { error: `GitHub Actions unavailable (HTTP ${response.status}).` };
    const data = await response.json() as { workflow_runs: { id: number; name: string; status: string; conclusion: string | null }[] };
    return { runs: data.workflow_runs.map(({ id, name, status, conclusion }) => ({ id, name, status, conclusion })) };
  } catch {
    return { error: 'GitHub Actions request failed.' };
  }
}
