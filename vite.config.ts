import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// The built app may only talk to its own origin and GitHub, so journal text can't be sent elsewhere.
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'self'; connect-src 'self' https://api.github.com; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend',
    },
  ],
}

export default defineConfig({
  // Entries belong to one address, so the ports must never change by themselves.
  // Login is handled by the Worker, which `npm run serve` runs on port 4173.
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 1200 },
  plugins: [
    react(),
    csp,
    VitePWA({
      registerType: 'prompt',
      // Login pages must reach the server, not the offline copy of the app.
      workbox: { navigateFallbackDenylist: [/^\/auth\//] },
      includeAssets: ['icon.svg', 'icon-180.png'],
      manifest: {
        id: '/',
        name: 'mySB',
        short_name: 'mySB',
        description: 'A private journal that connects your days.',
        start_url: '/',
        display: 'standalone',
        background_color: '#eceaf4',
        theme_color: '#eceaf4',
        categories: ['lifestyle', 'productivity'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [{ name: 'New entry', url: '/#/new', icons: [{ src: '/icon-192.png', sizes: '192x192' }] }],
      },
    }),
  ],
})
