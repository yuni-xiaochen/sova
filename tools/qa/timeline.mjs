// pnpm build, then node --experimental-strip-types tools/qa/timeline.mjs (Node 22.18+)
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const output = resolve(import.meta.dirname, '../../.kettu/timeline-review')
const prefix = join(tmpdir(), 'sova-timeline-')

async function seed(profile) {
  const { StorageRepository } = await import('../../src/main/storage/repository.ts')
  const db = new StorageRepository(join(profile, 'sova.db'))
  const samples = [
    ['第一次站上新年音乐会的舞台', 'interest', '校民乐团', '开场前很紧张，直到第一声笛子响起来。\n\n这学期负责排练签到和舞台调度，也终于敢在台上独奏了。'],
    ['整理城市步行调研的访谈笔记', 'research', '城市观察'],
    ['和队友完成了展示彩排', 'course', '交互设计'],
    ['给下一次面试准备两个项目故事', 'career', '实习准备'],
    ['在校园里拍完了第一卷黑白胶片', 'interest', '摄影社'],
    ['把课程项目整理成作品集', 'course', '交互设计'],
    ['第一次独立完成田野访谈', 'research', '城市观察'],
    ['录下排练里最喜欢的一段合奏', 'interest', '校民乐团'],
    ['和朋友骑车绕湖一周', 'interest', '周末计划'],
    ['分享会的海报终于印好了', 'interest', '摄影社'],
    ['给大一的自己写了封信', 'interest', '周末计划'],
    ['把单元测试补到小组仓库', 'course', '软件工程'],
  ]
  const spaces = new Map()
  const now = new Date()
  for (let year = now.getFullYear() - 4; year <= now.getFullYear(); year++) {
    for (const [name, start, end] of [['春季学期', '-01-01', '-07-31'], ['秋季学期', '-08-01', '-12-31']]) {
      db.organizeSpace({ action: 'saveSemester', name: year + ' ' + name, startsOn: year + start, endsOn: year + end })
    }
  }
  const anchor = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  for (let i = 0; i < 10000; i++) {
    const [title, category, name, body = '记录这次尝试的过程和收获。'] = samples[i % samples.length]
    if (!spaces.has(name)) spaces.set(name, db.createSpace({ name, category }).id)
    const delta = i < samples.length ? i : samples.length + Math.floor((i - samples.length) * 1449 / (10000 - samples.length))
    const day = new Date(anchor - delta * 86400000).toISOString().slice(0, 10)
    const kind = i % 12 === 3 ? 'goal' : 'journal'
    db.createCard({ title: i < samples.length ? title : title + ' · ' + i, body,
      tags: ['sova:' + kind, 'sova:area:' + category, 'sova:space:' + spaces.get(name)],
      event: { day, milestone: i % 17 === 0 || i === 6 } })
  }
  db.close()
}

async function launch() {
  const profile = await mkdtemp(prefix)
  try {
    await mkdir(output, { recursive: true })
    await seed(profile)
    const child = spawn(electron, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, SOVA_TIMELINE_QA: profile },
      stdio: 'inherit',
    })
    const [code] = await once(child, 'close')
    if (code !== 0) throw new Error('Timeline QA failed')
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
  const theme = async (name) => {
    const condition = 'document.documentElement.dataset.theme === ' + JSON.stringify(name)
    if (!(await run(condition))) await click('[aria-label^="切换到"]')
    await until(condition)
  }
  const shot = async (name) => {
    console.log('Checking layout', name)
    await web.capturePage()
    await wait(320)
    const image = await web.capturePage()
    const overflow = await run(`[...document.querySelectorAll(
      '.time-event, .time-detail, .time-controls, .timeline-scroll, .time-buttons, .entry-dialog, .capture-tools'
    )].some(el => el.scrollWidth > el.clientWidth + 1)`)
    if (overflow) throw new Error('Layout overflow in ' + name)
    await writeFile(join(output, name + '.png'), image.toPNG())
  }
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
  await until('!!' + element('.memory-link'))
  await theme('light')
  const start = performance.now()
  await run('[...document.querySelectorAll(".workspace-nav button")].find(b => b.innerText.includes("成长时间线")).click()')
  await until('!!' + element('.time-event'))
  const readyMs = Math.round(performance.now() - start)
  const result = await run(`(async () => {
    const times = []
    const ids = new Set()
    let previous, cursor
    do {
      const start = performance.now()
      const page = await window.sova.invoke('cards.timeline', { limit: 80, cursor })
      times.push(performance.now() - start)
      if (!page.ok) throw new Error('Query failed')
      for (const item of page.data.items) {
        const key = item.day + '/' + item.id
        if (ids.has(item.id) || key >= previous || 'body' in item) throw new Error('Invalid page')
        ids.add(item.id)
        previous = key
      }
      cursor = page.data.next
    } while (cursor)
    if (ids.size !== 10000) throw new Error('Missing results')
    return { pages: times.length, total: ids.size, firstMs: times[0],
      p95Ms: times.sort((a,b) => a-b)[Math.floor(times.length * .95)], last: [...ids].at(-1) }
  })()`)
  const { last, ...stats } = result
  console.log('Timeline query', { readyMs, ...stats })
  await run('document.querySelector(".time-event").focus({ focusVisible: false })')
  await click('.time-event')
  await until('!!' + element('.time-detail h2'))
  await shot('timeline')
  await click('.time-detail > button')
  await until('document.activeElement === ' + element('.time-event'))
  // Keep Chromium producing frames for the scrolling test without taking focus.
  win.setSkipTaskbar(true)
  win.setOpacity(0)
  win.showInactive()
  const scroll = await run(`(async () => {
    const root = document.querySelector('.timeline-scroll')
    const first = document.activeElement
    const frame = () => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Renderer did not produce a frame')), 2000)
      requestAnimationFrame(() => { clearTimeout(timeout); resolve() })
    })
    const count = () => document.querySelectorAll('.time-event').length
    let peak = count()
    const intervals = []
    const start = performance.now()
    let mark = start
    for (let step = 0; step < 100; step++) {
      root.scrollTop += 210
      await frame()
      const now = performance.now()
      intervals.push(now - mark)
      mark = now
      peak = Math.max(peak, count())
    }
    while (!document.querySelector('[data-event-id="${last}"]')) {
      if (performance.now() - start > 60000) throw new Error('Could not reach the end')
      root.scrollTop = root.scrollHeight
      await frame()
      peak = Math.max(peak, count())
      if (document.activeElement !== first || peak > 30) throw new Error('Focus or DOM bound failed')
    }
    root.scrollTop = 0
    return { peak, scrollMs: Math.round(performance.now() - start),
      frameP95Ms: intervals.sort((a,b) => a-b)[94] }
  })()`)
  console.log('Virtual scrolling', scroll)
  console.log('Switching to narrow layout')
  await theme('dark')
  await web.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  win.setContentSize(900, 560)
  await run('document.documentElement.dataset.size = "larger"')
  await click('.time-milestones')
  await until('!!' + element('.time-event') + ' && !' + element('.time-event[data-milestone="false"]'))
  await shot('milestones')
  await click('.time-event')
  await until('!!' + element('.time-detail h2'))
  await shot('narrow')
  await click('.time-buttons button')
  await until('!!' + element('.event-fields'))
  await shot('editing')
  console.log('Light and dark, narrow details, edit dialog and reduced motion passed')
  const id = await run('document.querySelector(".time-event[aria-pressed=true]").dataset.eventId')
  const read = () => run('window.sova.invoke("cards.get", { cardId: ' + JSON.stringify(id) + ' }).then(r => r.data)')
  const original = await read()
  const yesterday = new Date(Date.parse(original.event.day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  await run(`{
    const input = document.querySelector('.event-fields input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${yesterday}')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }`)
  await click('.entry-dialog footer .solid')
  await until('!' + element('.entry-dialog'))
  const updated = await read()
  if (updated.id !== id || updated.event.day !== yesterday || !updated.event.milestone ||
      updated.createdAt !== original.createdAt || updated.body !== original.body ||
      updated.tags.join() !== original.tags.join()) throw new Error('Date edit changed record identity or content')
  await click('[aria-label="工作台"]')
  const day = '.month-grid [aria-label="' + yesterday + '"]'
  await until('!!' + element('.month-grid'))
  if (!(await run('!!' + element(day)))) await click('[aria-label="上个月"]')
  await click(day + '[data-marked=true]')
  const row = '.entry-open[title="' + original.title + '"]'
  await until('!!' + element(row))
  await click('[aria-label="搜索"]')
  await until('!!' + element('.workspace-search input'))
  await run('document.querySelector(".workspace-search input").focus()')
  await web.debugger.sendCommand('Input.insertText', { text: original.title })
  await click(row)
  await until(element('.event-fields input') + '?.value === "' + yesterday + '"')
  if (await run(element('.entry-dialog textarea') + '.value') !== original.body) throw new Error('Search opened wrong body')
  console.log('Backdating, original ID, tags, body, calendar and search passed')
  if (requests) throw new Error('Unexpected external request')
  web.debugger.detach()
}

if (!process.versions.electron) {
  await launch()
} else {
  const { app } = electron
  const profile = process.env.SOVA_TIMELINE_QA
  if (!profile || !resolve(profile).startsWith(prefix)) throw new Error('Run this script with Node')
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu-compositing')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('force-device-scale-factor', '1')
  const fail = (error) => {
    console.error(error.message)
    app.exit(1)
  }
  setTimeout(() => fail(new Error('Timed out in timeline QA')), 100000).unref()
  app.once('browser-window-created', (_, win) => check(win).then(() => app.quit(), fail))
  await import('../../out/main/index.js')
}
