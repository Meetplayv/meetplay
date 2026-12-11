import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import legacy from '@vitejs/plugin-legacy'
import svgr from 'vite-plugin-svgr'
import clerkPreconnect from './scripts/clerk-preconnect.mjs'

// Custom plugin to handle ?import&react syntax (alias to ?react)
const svgImportPlugin = () => ({
  name: 'svg-import-alias',
  resolveId(id: string) {
    // Transform ?import&react to ?react for vite-plugin-svgr
    if (id.includes('?import&react')) {
      return id.replace('?import&react', '?react');
    }
    return null;
  },
});

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    react(),
    tailwindcss(),

    // LEGACY BUILD — the reason old browsers showed a blank page.
    //
    // With no build.target, Vite emits ES2020: `?.`, `??`, `#private fields`.
    // Safari <= 13, Chrome <= 79 and old Android WebViews do not parse those,
    // so the app threw a syntax error before React existed and the user saw a
    // white screen with no explanation. This produces a transpiled nomodule
    // bundle + polyfills for engines that cannot take the modern one.
    legacy({
      targets: ['chrome 64', 'safari 12', 'firefox 60', 'edge 79'],
      // Inline the detection shim so the decision happens before any external
      // script is even fetched — a blocked/failed polyfill must not leave the
      // page blank.
      renderLegacyChunks: true,
      modernPolyfills: false,
    }),

    // Adds preconnect/dns-prefetch for Clerk's frontend-API host so the
    // sign-in form is not waiting on a cold TLS handshake. No-op when no
    // publishable key is configured.
    clerkPreconnect(),
    svgImportPlugin(),
    svgr({
      // Support named ReactComponent export (for ?react syntax)
      svgrOptions: {
        exportType: 'named',
        namedExport: 'ReactComponent',
        ref: true,
        svgo: false,
        titleProp: true,
      },
      include: '**/*.svg?react',
    }),
    // Intercept WebSocket upgrades to /rtc/v1 and fail fast with a 404,
    // so the LiveKit SDK's V1 → V0 fallback works through the Vite proxy
    // (the http-proxy hangs when the upstream returns non-101 to an upgrade).
    {
      name: 'livekit-v1-fallback',
      configureServer(server) {
        server.httpServer?.on('upgrade', (req, socket, _head) => {
          const url = req.url ?? '';
          if (url.startsWith('/rtc/v1')) {
            socket.write(
              'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
            );
            socket.destroy();
          }
        });
      },
    },
  ],
  build: {
    // ES2017 + Safari 12: covers every engine that still has WebRTC. Anything
    // older gets the legacy bundle above instead of a parse error.
    target: ['es2017', 'safari12'],
    // Keep the initial chunk small enough to matter on a 3G link.
    cssCodeSplit: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // Split the two dependencies that dominate the bundle and change least
        // often: they cache separately from app code, so a deploy does not
        // force a re-download of React on a metered connection.
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react';
            if (/[\\/]node_modules[\\/]@clerk[\\/]/.test(id)) return 'clerk';
            if (/[\\/]node_modules[\\/]livekit-client[\\/]/.test(id)) return 'livekit';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    allowedHosts: true as const,
    hmr: false,
    proxy: {
      // Forward API + WebSocket traffic to the MeetPlay backend, which
      // scripts/dev.mjs starts on :3001 (in-memory DB, no Postgres needed).
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        // The STT pipeline uses a WebSocket to same-origin /api/stt
        // (browser mic -> PCM16 -> WS -> Deepgram proxy). Without ws: true
        // the Vite proxy swallows the upgrade and the Deepgram adapter's
        // socket never opens, so captions stay empty.
        ws: true,
      },
      // Health check (used by Railway/paas readiness probes)
      '/health': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3001',
        ws: true,
      },
      // Proxy LiveKit WebSocket connections so the browser never connects
      // directly to the sandbox's localhost:7880 — it goes through the
      // same host that serves the page (Vite dev proxy or platform proxy).
      // Target uses http:// so both WebSocket upgrades and HTTP validation
      // requests (/rtc/validate) are forwarded to LiveKit on :7880.
      '/rtc': {
        target: 'http://localhost:7880',
        ws: true,
      },
    },
  },
}))
