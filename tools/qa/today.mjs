/**
 * Run with Node after pnpm build. Only the child runs Electron. Use a new
 * profile for each process, and never open the student's normal workspace.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

async function launch() {
  const profile = await mkdtemp(join(tmpdir(), 'sova-today-'))
  try {
    const child = spawn(electron, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, SOVA_QA_PROFILE: profile },
      stdio: 'inherit',
    })
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (exitCode !== 0) throw new Error('Electron measurement failed')
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function measure(window) {
  const web = window.webContents
  const run = (script) => web.executeJavaScript(script)
  await new Promise((resolve) => web.once('did-finish-load', resolve))
  await run(`new Promise(resolve => {
    function ready() {
      if (!document.querySelector('.inspirations') || !document.querySelector('.today-actions .solid:enabled')) {
        requestAnimationFrame(ready)
        return
      }
      requestAnimationFrame(() => resolve(true))
    }
    requestAnimationFrame(ready)
  })`)
  const readyMs = Math.round(process.uptime() * 1000)
  await run("document.querySelector('.today-actions .solid').click()")
  await run(`new Promise(resolve => {
    function focus() {
      const field = document.querySelector('.entry-title')
      if (!field) return requestAnimationFrame(focus)
      field.focus()
      window.samples = []
      field.addEventListener('keydown', event => {
        const start = event.timeStamp
        const length = field.value.length
        requestAnimationFrame(() => {
          if (field.value.length > length) samples.push(performance.now() - start)
        })
      })
      resolve(true)
    }
    requestAnimationFrame(focus)
  })`)
  window.focus()
  await wait(500)
  for (let i = 0; i < 20; i++) {
    for (const type of ['keyDown', 'char', 'keyUp']) web.sendInputEvent({ type, keyCode: 'a' })
    await wait(100)
  }
  await wait(500)
  const timings = await run('window.samples.sort((a,b) => a-b).map(value => +value.toFixed(1))')
  if (timings.length !== 20) throw new Error('Input samples incomplete. Keep the window focused.')
  console.log(JSON.stringify({ readyMs, keyToFrameMs: timings, p95Ms: timings[18] }))
}

if (process.versions.electron) {
  const { app } = electron
  const profile = process.env.SOVA_QA_PROFILE
  if (!profile) throw new Error('Run this script with Node')
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  const fail = (err) => {
    console.error(err.message)
    app.exit(1)
  }
  setTimeout(() => fail(new Error('Timed out measuring Today')), 30000).unref()
  app.once('browser-window-created', (_, window) => {
    measure(window).then(() => app.quit(), fail)
  })
  await import('../../out/main/index.js')
} else {
  await launch()
}
