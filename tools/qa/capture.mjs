// Run with Node after pnpm build. Both launches use the same disposable profile.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const output = resolve(import.meta.dirname, '../../.kettu/capture-review')
const sample = '第一次做社团主持'
const prefix = join(tmpdir(), 'sova-capture-')

async function launch() {
  const profile = await mkdtemp(prefix)
  try {
    await mkdir(output, { recursive: true })
    for (const stage of ['create', 'restart']) {
      const child = spawn(electron, [fileURLToPath(import.meta.url), stage], {
        env: { ...process.env, SOVA_CAPTURE_QA: profile },
        stdio: 'inherit',
      })
      const [code] = await once(child, 'close')
      if (code !== 0) throw new Error('Capture QA failed at ' + stage)
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function check(win) {
  const web = win.webContents
  const run = (source) => web.executeJavaScript(source)
  const element = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const until = async (condition) => {
    for (let i = 0; i < 160; i++) {
      if (await run(condition)) return
      await wait(50)
    }
    throw new Error('Timed out waiting for ' + condition)
  }
  const click = async (selector) => {
    const target = element(selector)
    await until(target + ' && !' + target + '.disabled')
    await run(target + '.click()')
  }
  const type = async (selector, value) => {
    const target = element(selector)
    await until('!!' + target)
    await run(target + '.focus();' + target + '.select()')
    await web.debugger.sendCommand('Input.insertText', { text: value })
    await until(target + '.value === ' + JSON.stringify(value))
  }
  const theme = async (name) => {
    const condition = 'document.documentElement.dataset.theme === ' + JSON.stringify(name)
    if (!(await run(condition))) await click('[aria-label^="切换到"]')
    await until(condition)
  }
  const shot = async (name) => {
    await web.capturePage()
    await wait(320)
    const image = await web.capturePage()
    const overflow = await run(`[...document.querySelectorAll(
      '.entry-dialog, .entry-dialog footer, .capture-tools, .record-feedback, .entry-details, .entry-owner'
    )].some(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().bottom > innerHeight)`)
    if (overflow) throw new Error('Layout overflow in ' + name)
    await writeFile(join(output, name + '.png'), image.toPNG())
  }
  const containsRecord = element('.entry-open') + '?.innerText.includes("' + sample + '")'
  const cards = () => run('window.sova.invoke("cards.list", {}).then(r => r.data)')
  let requests = 0
  web.session.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, reply) => {
    requests++
    reply({ cancel: true })
  })
  win.show = () => {}
  web.setBackgroundThrottling(false)
  await once(web, 'did-finish-load')
  win.setContentSize(1360, 880)
  web.debugger.attach('1.3')
  await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
  if (process.argv.includes('create')) {
    await until('!!' + element('.preview-start'))
    await theme('light')
    const start = performance.now()
    await click('.today-actions .solid')
    await until('document.activeElement === ' + element('.entry-title'))
    await type('.entry-title', sample)
    await click('.entry-dialog footer .solid')
    await until(containsRecord + ' && !!' + element('.record-feedback'))
    const elapsed = Math.round(performance.now() - start)
    console.log('Automated open, insert title and save to visible row (ms)', elapsed)
    if (elapsed >= 60000) throw new Error('First save took more than a minute')
    await until('document.activeElement === ' + element('#today-record'))
    await shot('saved')
    const items = await cards()
    if (items.length !== 1 || items[0].title !== sample || items[0].body ||
      items[0].tags.join() !== 'sova:journal' || items[0].source) throw new Error('Unexpected journal contents')
    await click('.record-feedback button')
    await until('document.activeElement === ' + element('.entry-open'))
    await click('[aria-label="工作台"]')
    await click('.month-grid [aria-current="date"]')
    await until(containsRecord)
    await click('[aria-label="知识库"]')
    await until('!!' + element('.collection-empty'))
    if (await run('!!' + element('.entry-open'))) throw new Error('Private journal shown in knowledge library')
    console.log('Calendar, focus and knowledge separation passed')
  } else {
    await until(containsRecord)
    await click('[aria-label="搜索"]')
    await type('.workspace-search input', '社团主持')
    await until(containsRecord)
    await click('.entry-open')
    await type('.entry-dialog textarea', '开场前先和观众聊了几句。')
    await click('.entry-dialog footer .solid')
    await until('!' + element('.entry-dialog'))
    const edited = await cards()
    if (edited.length !== 1 || !edited[0].body.includes('开场前')) throw new Error('Edit did not persist')
    await click('.entry-open')
    await click('.entry-dialog footer .mr-auto')
    await click('.entry-dialog footer .danger')
    await until('!' + element('.entry-dialog') + ' && !' + element('.entry-open'))
    if ((await cards()).length) throw new Error('Delete did not persist')
    await click('[aria-label="工作台"]')
    await until('!!' + element('.preview-start'))
    await theme('light')
    await click('.today-actions .solid')
    await until('document.activeElement === ' + element('.entry-title'))
    await shot('capture')
    await click('[aria-label="关闭编辑"]')
    await theme('dark')
    win.setContentSize(900, 560)
    await run('document.documentElement.dataset.size = "larger"')
    await web.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await click('[aria-label="快速记录"]')
    await type('.entry-title', sample)
    await type('.entry-dialog textarea', '上台前很紧张，听到第一阵掌声就放松了。')
    await click('.capture-tools button:nth-child(2)')
    await shot('prompts')
    await click('.capture-prompts button:last-child')
    await click('[aria-label="分类与空间"]')
    await shot('details')
    await click('[aria-label="关闭编辑"]')
    await shot('discard')
    await click('.entry-dialog footer .danger')
    await until('!' + element('.entry-dialog'))
    if ((await cards()).length) throw new Error('Discarded draft was saved')
    console.log('Restart, search, edit, delete, narrow layout and discard passed')
  }
  if (requests) throw new Error('Unexpected external request')
  web.debugger.detach()
}

if (!process.versions.electron) {
  await launch()
} else {
  const { app } = electron
  const profile = process.env.SOVA_CAPTURE_QA
  if (!profile || !resolve(profile).startsWith(prefix)) throw new Error('Run this script with Node')
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('force-device-scale-factor', '1')
  const fail = (error) => {
    console.error(error.message)
    app.exit(1)
  }
  setTimeout(() => fail(new Error('Timed out in capture QA')), 65000).unref()
  app.once('browser-window-created', (_, win) => check(win).then(() => app.quit(), fail))
  await import('../../out/main/index.js')
}
