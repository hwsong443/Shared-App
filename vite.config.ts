import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const appName = env.VITE_APP_NAME || 'Meal Planner';
  // Demo/test and release builds use separate service-worker caches.
  const cacheId = `meal-planner-${mode === 'production' ? 'release' : mode}`;
  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        includeAssets: ['icon.svg', 'apple-touch-icon.png'],
        manifest: {
          name: appName,
          short_name: appName,
          description: 'A private shared meal planner for two.',
          lang: 'en-GB',
          start_url: '/today',
          scope: '/',
          display: 'standalone',
          orientation: 'any',
          background_color: '#FCFAF4',
          theme_color: '#FCFAF4',
          icons: [
            { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          cacheId,
          globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/__\//],
          cleanupOutdatedCaches: true,
          // Private API responses are never cached by the service worker:
          // Firestore data lives only in the SDK's own per-user cache.
          runtimeCaching: [],
        },
        devOptions: { enabled: false },
      }),
    ],
    define: {
      __BUILD_ID__: JSON.stringify(new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')),
    },
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
    // Firebase + React are ~1 MB minified; precached by the service worker once per release.
    build: { sourcemap: false, target: 'es2022', chunkSizeWarningLimit: 1200 },
  };
});
