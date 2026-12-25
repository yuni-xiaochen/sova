import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { parseSidebarColors } from './theme-tokens.ts'

const tokens = resolve(import.meta.dirname, 'src/renderer/src/styles/tokens.css')
const colors = parseSidebarColors(readFileSync(tokens, 'utf8'))
const mainEntry = resolve(import.meta.dirname, 'src/main/index.ts')
const workerEntry = resolve(import.meta.dirname, 'src/main/storage/worker.ts')

export default defineConfig({
  main: {
    define: {
      __SOVA_BG_SIDEBAR_LIGHT__: JSON.stringify(colors.light),
      __SOVA_BG_SIDEBAR_DARK__: JSON.stringify(colors.dark),
    },
    build: {
      rollupOptions: {
        input: { index: mainEntry, 'storage-worker': workerEntry },
        external: ['better-sqlite3'],
        output: { format: 'es', entryFileNames: '[name].js' },
      },
    },
  },
  preload: {
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } },
  },
  renderer: {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'sova-dev-hmr-csp',
        apply: 'serve',
        transformIndexHtml(html) {
          return html
            .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            .replace("connect-src 'none'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*")
        },
      },
    ],
  },
})
