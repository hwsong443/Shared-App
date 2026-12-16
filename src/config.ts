/** Build-time configuration. Demo and release settings are kept strictly apart. */

export type Mode = 'demo' | 'release';

export interface AppConfig {
  mode: Mode;
  appName: string;
  firebase: { apiKey: string; authDomain?: string; projectId: string; appId?: string };
  emulator: { host: string; authPort: number; firestorePort: number } | null;
  /** Namespaces local storage + caches so demo and release never share data on one device. */
  storagePrefix: string;
}

function env(name: string): string {
  const v = (import.meta.env as Record<string, string | undefined>)[name];
  return typeof v === 'string' ? v.trim() : '';
}

export class ConfigError extends Error {}

export function loadConfig(): AppConfig {
  const appName = env('VITE_APP_NAME') || 'Meal Planner';
  const projectId = env('VITE_FIREBASE_PROJECT_ID');
  if (env('VITE_FIREBASE_MODE') === 'demo') {
    if (!projectId.startsWith('demo-')) {
      throw new ConfigError('Demo mode requires a "demo-" project ID so it can never reach a real Firebase project.');
    }
    const host = env('VITE_EMULATOR_HOST') || '127.0.0.1';
    return {
      mode: 'demo',
      appName,
      firebase: { apiKey: env('VITE_FIREBASE_API_KEY') || 'demo-api-key', projectId },
      emulator: {
        host,
        authPort: Number(env('VITE_AUTH_EMULATOR_PORT') || 9099),
        firestorePort: Number(env('VITE_FIRESTORE_EMULATOR_PORT') || 8080),
      },
      storagePrefix: `mp-demo-${projectId}`,
    };
  }
  const apiKey = env('VITE_FIREBASE_API_KEY');
  const authDomain = env('VITE_FIREBASE_AUTH_DOMAIN');
  const appId = env('VITE_FIREBASE_APP_ID');
  if (!apiKey || !projectId || !authDomain || !appId || projectId.startsWith('demo-')) {
    throw new ConfigError('Release configuration is missing or invalid. See README “Release configuration”.');
  }
  return {
    mode: 'release',
    appName,
    firebase: { apiKey, authDomain, projectId, appId },
    emulator: null,
    storagePrefix: `mp-${projectId}`,
  };
}
