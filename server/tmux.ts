import { Client, type ConnectConfig } from 'ssh2';
import { getHostWithSecrets } from './db.ts';
import { formatSha256Fingerprint } from './sshManager.ts';

export interface TmuxSession { name: string; windows: number; attached: boolean; }
export const validTmuxName = (name: unknown): name is string =>
  typeof name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(name);

export async function listRemoteTmuxSessions(hostId: string): Promise<TmuxSession[]> {
  const saved = getHostWithSecrets(hostId);
  if (!saved) throw new Error('Saved host not found.');
  const { summary } = saved;
  if (!summary.hostFingerprint) throw new Error('Connect to this host and verify its SSH key first.');
  if (summary.authType === 'password' && !saved.password) throw new Error('Saved password unavailable.');
  if (summary.authType === 'key' && !saved.privateKey) throw new Error('Saved SSH key unavailable.');

  return await new Promise<TmuxSession[]>((resolve, reject) => {
    const client = new Client();
    let finished = false;
    const timeout = setTimeout(() => finish(new Error('Remote tmux query timed out.')), 25000);
    const finish = (error?: Error, sessions?: TmuxSession[]) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      client.end();
      if (error) reject(error); else resolve(sessions ?? []);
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
    client.on('ready', () => {
      // Fixed command; never interpolate browser-controlled text.
      client.exec("command -v tmux >/dev/null 2>&1 || { echo TMUX_MISSING; exit 127; }; tmux list-sessions -F '#{session_name}\\t#{session_windows}\\t#{session_attached}' 2>/dev/null", (err, stream) => {
        if (err) return finish(err);
        let output = '';
        stream.on('data', (chunk: Buffer) => {
          output += chunk.toString('utf8');
          if (output.length > 65536) finish(new Error('Too many tmux sessions.'));
        });
        stream.on('close', (code: number) => {
          if (finished) return;
          if (output.includes('TMUX_MISSING')) return finish(new Error('tmux is not installed on this host.'));
          if (code !== 0 && !output.trim()) return finish(undefined, []);
          const sessions = output.split('\n').filter(Boolean).map(line => {
            const [name, windows, attached] = line.split('\t');
            return { name, windows: Number(windows) || 0, attached: attached === '1' };
          }).filter(s => validTmuxName(s.name));
          finish(undefined, sessions);
        });
      });
    });
    client.connect(config);
  });
}
