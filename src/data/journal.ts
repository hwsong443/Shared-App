/**
 * Durable per-user record of local writes that the server has not yet confirmed.
 *
 * This is NOT a second write queue: the Firestore SDK owns queuing and replay.
 * The journal only remembers what we asked for, so that after a reload we can
 * (a) show "Offline – N pending", (b) keep recovery drafts until confirmation,
 * and (c) detect writes that the server rejected as stale and offer recovery.
 */
import { local, userKey } from './localStore';

export type JournalKind = 'recipe' | 'meal' | 'other';
export type JournalStatus = 'pending' | 'conflict' | 'failed' | 'exhausted';

/** JSON-safe description of one document write. Server timestamps are re-added on (re)apply. */
export interface WriteOp {
  path: string;
  data: Record<string, unknown>;
  merge: boolean;
  /** Field names that receive serverTimestamp() when applied. */
  stamp: string[];
}

export interface JournalEntry {
  id: string;
  kind: JournalKind;
  label: string;
  createdAtMs: number;
  session: string;
  status: JournalStatus;
  ops: WriteOp[];
  /** For change-tokened records: the doc path, the change we wrote and the change we based it on. */
  target?: { path: string; changeId: string; baseChangeId: string | null };
  /** Recipe recovery data (the full draft) or a meal's desired state. */
  recovery?: Record<string, unknown>;
  error?: string;
  /** True once the SDK has stored the write in its local (offline) queue. */
  local?: boolean;
}

export const SESSION_ID = Math.random().toString(36).slice(2);

export class Journal {
  private entries: JournalEntry[];
  private readonly key: string;

  constructor(uid: string) {
    this.key = userKey(uid, 'journal');
    this.entries = local.getJSON<JournalEntry[]>(this.key, []).filter((e) => e && typeof e.id === 'string');
  }

  all(): readonly JournalEntry[] {
    return this.entries;
  }

  pending(): JournalEntry[] {
    return this.entries.filter((e) => e.status === 'pending');
  }

  /** Entries from earlier app sessions whose outcome is unknown. */
  stale(): JournalEntry[] {
    return this.entries.filter((e) => e.status === 'pending' && e.session !== SESSION_ID && e.local === true);
  }

  /**
   * Entries from earlier sessions that never reached the SDK's local queue (the app was
   * closed or reloaded within milliseconds of the change). They must be applied again.
   */
  unqueued(): JournalEntry[] {
    return this.entries.filter((e) => e.status === 'pending' && e.session !== SESSION_ID && e.local !== true);
  }

  add(e: JournalEntry): boolean {
    this.entries.push(e);
    return this.persist();
  }

  update(id: string, patch: Partial<JournalEntry>): void {
    this.entries = this.entries.map((e) => (e.id === id ? { ...e, ...patch } : e));
    this.persist();
  }

  remove(id: string): void {
    this.entries = this.entries.filter((e) => e.id !== id);
    this.persist();
  }

  get(id: string): JournalEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  private persist(): boolean {
    return local.setJSON(this.key, this.entries);
  }
}
