/**
 * Namespaced localStorage for device preferences and per-user recovery data.
 * Wrapped in try/catch: storage can be unavailable (private mode, quota).
 */
let prefix = 'mp';

export function setStoragePrefix(p: string): void {
  prefix = p;
}

const k = (key: string) => `${prefix}:${key}`;

export const local = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(k(key));
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(k(key), value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(k(key));
    } catch {
      /* ignore */
    }
  },
  getJSON<T>(key: string, fallback: T): T {
    const raw = this.get(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },
  setJSON(key: string, value: unknown): boolean {
    return this.set(key, JSON.stringify(value));
  },
  /** Removes all keys for a user (private state) — called on sign-out. */
  clearUser(uid: string): void {
    try {
      const marker = `${prefix}:u:${uid}:`;
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(marker)) toRemove.push(key);
      }
      toRemove.forEach((key) => localStorage.removeItem(key));
    } catch {
      /* ignore */
    }
  },
};

/** Per-user key helper: private state is always namespaced by uid. */
export const userKey = (uid: string, key: string) => `u:${uid}:${key}`;
