import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ConfigError, loadConfig } from './config';
import { setStoragePrefix } from './data/localStore';
import { checkEmulators, initFirebase } from './firebase/app';
import { StatusScreen } from './screens/Status';
import './styles/app.css';

// iOS Safari ignores user-scalable=no, so also cancel its pinch gestures (Safari-only events).
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

const root = createRoot(document.getElementById('root')!);

async function boot() {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    root.render(
      <StatusScreen title="Configuration problem">
        <p>{e instanceof ConfigError ? e.message : String(e)}</p>
      </StatusScreen>,
    );
    return;
  }
  setStoragePrefix(config.storagePrefix);
  document.title = config.appName;
  // Offline launches are legitimate (cached app + data), so only probe when the browser is online.
  if (config.emulator && navigator.onLine) {
    // Demo mode must never fall back to production: if the emulators are down, say so.
    const problem = await checkEmulators(config);
    if (problem) {
      root.render(
        <StatusScreen title="Local emulators not running" action={{ label: 'Retry', onClick: () => location.reload() }}>
          <p>{problem}</p>
        </StatusScreen>,
      );
      return;
    }
  }
  initFirebase(config);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
