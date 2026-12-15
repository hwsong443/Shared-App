import { signOut } from 'firebase/auth';
import { getAuthInstance, shutdownFirestore } from '../firebase/app';
import { local } from '../data/localStore';
import type { HouseholdStore } from '../data/store';

/**
 * Stops listeners, signs out, clears this user's persistent cache and private local state.
 * If the cache can't be cleared, a flag makes the next sign-in clear it before opening data.
 */
export async function signOutSafely(store: HouseholdStore | null): Promise<{ cacheCleared: boolean }> {
  const uid = store?.uid ?? getAuthInstance().currentUser?.uid ?? null;
  store?.dispose();
  const cacheCleared = await shutdownFirestore();
  try {
    await signOut(getAuthInstance());
  } catch {
    /* already signed out */
  }
  if (uid) local.clearUser(uid);
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  if (!cacheCleared) {
    try {
      sessionStorage.setItem('mp:signoutWarning', '1');
    } catch {
      /* ignore */
    }
  }
  location.replace('/');
  return { cacheCleared };
}
