import { randomUUID } from 'node:crypto';
import type { ApprovalDecision, PendingApproval } from '../src/types/index.ts';

const lifetime = 45_000;
const lease = 8_000;
const retention = 120_000;

interface Entry {
  approval: PendingApproval;
  owner: string;
  pollUntil: number;
  state: 'pending' | 'decided' | 'consumed' | 'closed';
  decision?: ApprovalDecision;
}

export function createApprovalStore(now = Date.now) {
  const entries = new Map<string, Entry>();
  const nonces = new Map<string, string>();
  const live = (entry: Entry) => entry.approval.expiresAt > now() && entry.pollUntil > now();

  return {
    create(owner: string, nonce: string, details: Omit<PendingApproval, 'id' | 'expiresAt'>) {
      for (const [id, entry] of entries) {
        if (entry.approval.expiresAt + retention <= now()) entries.delete(id);
      }
      for (const [key, id] of nonces) if (!entries.has(id)) nonces.delete(key);
      const key = JSON.stringify([owner, nonce]);
      if (nonces.has(key) || entries.size >= 4000) return;
      const approval = { ...details, id: randomUUID(), expiresAt: now() + lifetime };
      entries.set(approval.id, {
        approval, owner, state: 'pending',
        pollUntil: details.interactive ? now() + lease : approval.expiresAt,
      });
      nonces.set(key, approval.id);
      return approval;
    },
    list() {
      return [...entries.values()].filter(entry => entry.state === 'pending' && live(entry))
        .map(entry => entry.approval).reverse();
    },
    decide(id: string, decision: ApprovalDecision, hostExists: (id: string) => boolean) {
      const entry = entries.get(id);
      if (!entry || !live(entry) || !hostExists(entry.approval.hostId)) return 410;
      if (!entry.approval.interactive || entry.state !== 'pending') return 409;
      entry.decision = decision;
      entry.state = 'decided';
      return 202;
    },
    useTerminal(id: string) {
      const entry = entries.get(id);
      if (entry?.state === 'pending') entry.state = 'closed';
    },
    poll(owner: string, id: string, nonce: string, close: boolean) {
      const entry = entries.get(id);
      if (!entry || entry.owner !== owner || nonces.get(JSON.stringify([owner, nonce])) !== id ||
          !entry.approval.interactive || !live(entry)) return { status: 410 };
      if (entry.state === 'consumed' || entry.state === 'closed') return { status: 410 };
      if (close) {
        entry.state = 'closed';
        return { status: 204 };
      }
      entry.pollUntil = now() + lease;
      if (entry.state === 'pending') return { status: 204 };
      entry.state = 'consumed';
      return { status: 200, decision: entry.decision };
    },
  };
}
