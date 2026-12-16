import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  connectAuthEmulator,
  initializeAuth,
  indexedDBLocalPersistence,
  type Auth,
} from 'firebase/auth';
import {
  clearIndexedDbPersistence,
  connectFirestoreEmulator,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  type Firestore,
} from 'firebase/firestore';
import type { AppConfig } from '../config';
import { local } from '../data/localStore';

/** Soft cache target, not a reservation or guarantee. */
export const CACHE_SIZE_BYTES = 128 * 1024 * 1024;

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let cfg: AppConfig | null = null;
let persistence: 'persistent' | 'memory' | 'unavailable' = 'memory';

export function isTrustedDevice(): boolean {
  return local.get('trustedDevice') !== 'false';
}

export function setTrustedDevice(trusted: boolean): void {
  local.set('trustedDevice', trusted ? 'true' : 'false');
}

export function initFirebase(config: AppConfig): { app: FirebaseApp; auth: Auth } {
  if (app && auth) return { app, auth };
  cfg = config;
  app = initializeApp(config.firebase);
  auth = initializeAuth(app, {
    persistence: isTrustedDevice() ? [indexedDBLocalPersistence, browserLocalPersistence] : [browserSessionPersistence],
  });
  if (config.emulator) {
    // Connect explicitly before any use. Demo mode never falls back to production.
    connectAuthEmulator(auth, `http://${config.emulator.host}:${config.emulator.authPort}`, { disableWarnings: true });
  }
  return { app, auth };
}

/** Probes the emulators in demo mode so a missing emulator fails visibly. */
export async function checkEmulators(config: AppConfig): Promise<string | null> {
  if (!config.emulator) return null;
  const { host, authPort, firestorePort } = config.emulator;
  const probe = async (url: string) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    try {
      await fetch(url, { signal: ctrl.signal, mode: 'no-cors' });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
    }
  };
  const [a, f] = await Promise.all([probe(`http://${host}:${authPort}/`), probe(`http://${host}:${firestorePort}/`)]);
  if (a && f) return null;
  return `Local ${!a ? 'Authentication' : ''}${!a && !f ? ' and ' : ''}${!f ? 'Firestore' : ''} emulator is not reachable at ${host}. Start it with “npm run dev:local”.`;
}

function indexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

/**
 * Creates Firestore for a signed-in user. Persistent cache only on trusted devices,
 * and only after any other user's cache has been cleared from this device.
 */
export async function initFirestoreForUser(uid: string): Promise<Firestore> {
  if (db) return db;
  if (!app || !cfg) throw new Error('Firebase not initialised');
  const owner = local.get('cacheOwner');
  const pendingClear = local.get('cacheNeedsClear') === 'true';
  if ((owner && owner !== uid) || pendingClear) {
    try {
      // Must run before Firestore starts; prevents another account's cached data being visible.
      const tmp = initializeFirestore(app, { localCache: memoryLocalCache() });
      await terminate(tmp);
      await clearIndexedDbPersistence(tmp);
      local.remove('cacheNeedsClear');
    } catch (e) {
      console.warn('Could not clear previous offline cache', e);
      local.set('cacheNeedsClear', 'true');
      throw new CacheClearError();
    }
  }
  const trusted = isTrustedDevice();
  const usePersistent = trusted && indexedDbAvailable();
  persistence = usePersistent ? 'persistent' : trusted ? 'unavailable' : 'memory';
  db = initializeFirestore(app, {
    localCache: usePersistent
      ? persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_BYTES })
      : memoryLocalCache(),
  });
  if (cfg.emulator) connectFirestoreEmulator(db, cfg.emulator.host, cfg.emulator.firestorePort);
  if (usePersistent) local.set('cacheOwner', uid);
  return db;
}

export class CacheClearError extends Error {
  constructor() {
    super('The offline data from a previous account could not be cleared.');
  }
}

export function persistenceMode() {
  return persistence;
}

export function getDb(): Firestore {
  if (!db) throw new Error('Firestore not initialised');
  return db;
}

export function getAuthInstance(): Auth {
  if (!auth) throw new Error('Auth not initialised');
  return auth;
}

export function getConfig(): AppConfig {
  if (!cfg) throw new Error('Config not loaded');
  return cfg;
}

/** Stops listeners and clears this user's persistent cache. Returns false if clearing failed. */
export async function shutdownFirestore(): Promise<boolean> {
  if (!db) return true;
  const instance = db;
  db = null;
  try {
    await terminate(instance);
    await clearIndexedDbPersistence(instance);
    local.remove('cacheOwner');
    local.remove('cacheNeedsClear');
    return true;
  } catch (e) {
    console.warn('Failed to clear offline cache', e);
    local.set('cacheNeedsClear', 'true');
    return false;
  }
}
