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
/** uncertain: an earlier session's write whose outcome couldn't be confirmed on the server (F11). */
export type JournalStatus = 'pending' | 'conflict' | 'failed' | 'exhausted' | 'uncertain';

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
  /** Every change-tokened document in the batch (a move has two). Older entries have only `target`. */
  targets?: { path: string; changeId: string; baseChangeId: string | null }[];
  /** Recipe recovery data (the full draft) or a meal's desired state. */
  recovery?: Record<string, unknown>;
  error?: string;
  /** True once the SDK has stored the write in its local (offline) queue. */
  local?: boolean;
  /** Write order on this device (F11); older entries have none. */
  seq?: number;
}

export const SESSION_ID = Math.random().toString(36).slice(2);

export class Journal {
  private entries: JournalEntry[];
  private readonly key: string;
  private readonly orderKey: string;
  /** Per document path, the sequence number of this device's latest write (kept after confirmation). */
  private order: { seq: number; last: Record<string, number> };

  constructor(uid: string) {
    this.key = userKey(uid, 'journal');
    this.orderKey = userKey(uid, 'writeOrder');
    this.entries = local.getJSON<JournalEntry[]>(this.key, []).filter((e) => e && typeof e.id === 'string');
    this.order = local.getJSON(this.orderKey, { seq: 0, last: {} as Record<string, number> });
  }

  /** True if this device wrote `path` again after entry `e` (so `e`'s values may be legitimately gone). */
  supersededLocally(e: JournalEntry, path: string): boolean {
    return e.seq !== undefined && (this.order.last[path] ?? 0) > e.seq;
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
    const seq = ++this.order.seq;
    for (const op of e.ops) this.order.last[op.path] = seq;
    const paths = Object.keys(this.order.last);
    if (paths.length > 600) for (const p of paths.sort((a, b) => this.order.last[a]! - this.order.last[b]!).slice(0, paths.length - 500)) delete this.order.last[p];
    local.setJSON(this.orderKey, this.order);
    this.entries.push({ ...e, seq });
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
