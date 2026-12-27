import { readFileSync } from 'node:fs'
import { cp, mkdir, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { parseSidebarColors } from './theme-tokens.ts'

const tokens = resolve(import.meta.dirname, 'src/renderer/src/styles/tokens.css')
const colors = parseSidebarColors(readFileSync(tokens, 'utf8'))
const mainEntry = resolve(import.meta.dirname, 'src/main/index.ts')
const workerEntry = resolve(import.meta.dirname, 'src/main/storage/worker.ts')
const pdfTextWorkerEntry = resolve(import.meta.dirname, 'src/agent-host/pdf-text-worker.ts')

export default defineConfig({
  main: {
    plugins: [
      {
        name: 'sova-window-icons',
        async writeBundle({ dir }) {
          const target = resolve(dir ?? 'out/main')
          await mkdir(target, { recursive: true })
          await Promise.all(['icon.ico', 'icon.png'].map((file) =>
            cp(resolve(import.meta.dirname, 'resources', file), resolve(target, file)),
          ))
        },
      },
      {
        name: 'sova-offline-pdfjs',
        async writeBundle({ dir }) {
          const dist = resolve(import.meta.dirname, 'node_modules/pdfjs-dist')
          const root = resolve(dir ?? 'out/main', 'pdfjs')
          await mkdir(resolve(root, 'worker'), { recursive: true })
          await cp(
            resolve(dist, 'build/pdf.worker.min.mjs'),
            resolve(root, 'worker/pdf.worker.min.mjs'),
          )
          for (const bucket of ['cmaps', 'standard_fonts', 'wasm']) {
            const source = resolve(dist, bucket)
            if (
              bucket === 'wasm' &&
              !(await stat(source).catch((err) => {
                if (err.code !== 'ENOENT') throw err
              }))
            )
              continue
            await cp(source, resolve(root, bucket), { recursive: true })
          }
        },
      },
    ],
    define: {
      __SOVA_BG_SIDEBAR_LIGHT__: JSON.stringify(colors.light),
      __SOVA_BG_SIDEBAR_DARK__: JSON.stringify(colors.dark),
    },
    build: {
      rollupOptions: {
        input: {
          index: mainEntry,
          'storage-worker': workerEntry,
          'pdf-text-worker': pdfTextWorkerEntry,
        },
        external: [
          'better-sqlite3',
          '@mariozechner/pi-ai',
          '@mariozechner/pi-ai/openai-completions',
          '@mariozechner/pi-agent-core',
          'typebox',
          'pdfjs-dist',
        ],
        output: { format: 'es', entryFileNames: '[name].js' },
      },
    },
  },
  preload: {
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } },
  },
  renderer: {
    build: {
      minify: 'esbuild',
      // Never inline font binaries into CSS data: URLs so `font-src 'self'`
      // can load KaTeX fonts offline over file://.
      assetsInlineLimit: (filePath) => (/\.(woff2?|ttf|otf)(\?.*)?$/i.test(filePath) ? false : undefined),
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'sova-dev-hmr-csp',
        apply: 'serve',
        transformIndexHtml(html) {
          return html
            .replace(/(script-src [^;]+);/, "$1 'unsafe-inline';")
            .replace(
              "connect-src 'self' sova-pdf:",
              "connect-src 'self' sova-pdf: ws://localhost:* ws://127.0.0.1:*",
            )
        },
      },
    ],
  },
})
