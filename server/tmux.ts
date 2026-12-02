import { Client, type ConnectConfig } from 'ssh2';
import { getHostWithSecrets } from './db.ts';
import { formatSha256Fingerprint } from './sshManager.ts';
import {
  containerSessionsCommand,
  listContainersCommand,
  readContainerList,
  readTmuxSessions,
  quote,
  tmuxListScript,
  type RemoteResult,
} from './proxmox.ts';

const remoteQueue: (() => void)[] = [];
let activeQueries = 0;

export async function runSavedHostCommand(hostId: string, command: string): Promise<RemoteResult> {
  if (activeQueries >= 6) {
    if (remoteQueue.length >= 48) throw new Error('Remote queries are busy. Try again shortly.');
    await new Promise<void>(resolve => remoteQueue.push(resolve));
  } else {
    activeQueries++;
  }
  try {
    return await executeSavedHostCommand(hostId, command);
  } finally {
    const next = remoteQueue.shift();
    if (next) next();
    else activeQueries--;
  }
}

async function executeSavedHostCommand(hostId: string, command: string): Promise<RemoteResult> {
  const saved = getHostWithSecrets(hostId);
  if (!saved) throw new Error('Saved host not found.');
  const { summary } = saved;
  if (!summary.hostFingerprint) throw new Error('Connect to this host and verify its SSH key first.');
  if (summary.authType === 'password' && !saved.password) throw new Error('Saved password unavailable.');
  if (summary.authType === 'key' && !saved.privateKey) throw new Error('Saved SSH key unavailable.');

  return await new Promise<RemoteResult>((resolve, reject) => {
    const client = new Client();
    let finished = false;
    const timeout = setTimeout(() => finish(new Error('Remote SSH query timed out.')), 25000);
    const finish = (error: Error | null, result?: RemoteResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      client.end();
      if (error) reject(error);
      else resolve(result!);
    };
    const config: ConnectConfig = {
      host: summary.host, port: summary.port, username: summary.username,
      readyTimeout: 20000,
      hostVerifier: (key: Buffer) => formatSha256Fingerprint(key) === summary.hostFingerprint,
    };
    if (summary.authType === 'key') {
      config.privateKey = saved.privateKey!;
      if (saved.passphrase) config.passphrase = saved.passphrase;
    } else {
      config.password = saved.password!;
      config.tryKeyboard = true;
      client.on('keyboard-interactive', (_n, _i, _l, prompts, done) =>
        done(prompts.map(() => saved.password || '')));
    }
    client.on('error', err => finish(new Error('SSH connection failed or host key changed: ' + err.message)));
    client.on('close', () => finish(new Error('SSH connection closed before the query finished.')));
    client.on('ready', () => {
      client.exec(`sh -c ${quote(command)}`, { pty: false }, (err, stream) => {
        if (err) return finish(new Error('Unable to start the remote SSH command: ' + err.message));
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let bytes = 0;
        const collect = (target: Buffer[]) => (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 65536) finish(new Error('Remote query returned too much output.'));
          else target.push(chunk);
        };
        stream.on('data', collect(stdout));
        stream.stderr.on('data', collect(stderr));
        stream.on('error', (error: Error) => finish(error));
        stream.on('close', (code: number | undefined) => finish(null, {
          code,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        }));
        stream.end();
      });
    });
    try {
      client.connect(config);
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Unable to connect over SSH.'));
    }
  });
}

export async function listRemoteTmuxSessions(hostId: string) {
  return readTmuxSessions(await runSavedHostCommand(hostId, tmuxListScript));
}

export async function listRemoteContainers(hostId: string) {
  return readContainerList(await runSavedHostCommand(hostId, listContainersCommand));
}

export async function listContainerTmuxSessions(hostId: string, id: unknown, user: unknown) {
  return readTmuxSessions(await runSavedHostCommand(hostId, containerSessionsCommand(id, user)));
}
