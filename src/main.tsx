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

// The app fills exactly the window. iOS can keep 100dvh at the previous screen's height after the
// phone is folded or unfolded, which leaves the whole app scrollable; so size it from the
// window's current height on every resize, and put back any scroll that slipped in.
function fitToWindow() {
  document.documentElement.style.setProperty('--vh', `${window.innerHeight}px`);
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
}
fitToWindow();
for (const type of ['resize', 'orientationchange']) {
  window.addEventListener(type, () => {
    fitToWindow();
    // iOS can report the final size a frame later after folding or rotating.
    requestAnimationFrame(() => requestAnimationFrame(fitToWindow));
  });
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
