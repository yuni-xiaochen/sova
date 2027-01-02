// pnpm build, then node --experimental-strip-types tools/qa/portfolio.mjs (Node 22.18+)
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const output = resolve(import.meta.dirname, '../../.kettu/portfolio-review')
const prefix = join(tmpdir(), 'sova-portfolio-')

const title = '校园夜行路线优化与照明调研'

function samplePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[5, 6].map((n) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 740] /Resources << >> /Contents ' + n + ' 0 R >>'),
    ...[80, 240].map((x) => {
      const content = 'q 0.6 g ' + x + ' 100 120 160 re f Q'
      return '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
    }),
  ]
  let pdf = '%PDF-1.4\n'
  let offsets = ''
  objects.forEach((obj, index) => {
    offsets += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += (index + 1) + ' 0 obj\n' + obj + '\nendobj\n'
  })
  const start = pdf.length
  return pdf + 'xref\n0 7\n0000000000 65535 f \n' + offsets +
    'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n'
}

async function seed(profile) {
  const { StorageRepository } = await import('../../src/main/storage/repository.ts')
  const db = new StorageRepository(join(profile, 'sova.db'))
  db.organizeSpace({ action: 'saveSemester', name: '大二 · 秋季学期', startsOn: '2026-09-01', endsOn: '2027-01-31' })
  const spaceId = db.createSpace({ name: '数学建模小组', category: 'research' }).id
  db.createSpace({ name: '校摄影社', category: 'interest' })
  db.createSpace({ name: '交互设计', category: 'course' })
  const filePath = join(profile, 'paper.pdf')
  await writeFile(filePath, samplePdf())
  await db.importPdf({ spaceId, filePath, title: '校园夜行路线建模报告' })
  db.createCard({ title: '步行访谈提纲', body: '如何选择夜间路线？', tags: [] })
  for (const [index, name] of ['校摄影展布置', '第一次做交互原型', title].entries()) {
    db.createCard({ title: name, body: '仅供个人回顾的原始记录',
      tags: ['sova:journal', 'sova:area:research', 'sova:space:' + spaceId],
      event: { day: '2026-11-1' + index, milestone: index === 2 } })
  }
  db.close()
}

async function launch() {
  const profile = await mkdtemp(prefix)
  try {
    await mkdir(output, { recursive: true })
    await seed(profile)
    const child = spawn(electron, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, SOVA_PORTFOLIO_QA: profile },
      stdio: 'inherit',
    })
    const [code] = await once(child, 'close')
    if (code !== 0) throw new Error('Portfolio QA failed')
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
      '.folio-inner, .folio-row, .folio-page, .folio-dialog, .folio-actions, .folio-materials, .folio-dialog footer'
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
  win.setSkipTaskbar(true)
  win.setOpacity(0)
  win.showInactive()
  const button = async (text, scope = 'button') => {
    const find = '[...document.querySelectorAll(' + JSON.stringify(scope) + ')].find(b => b.innerText.trim() === ' +
      JSON.stringify(text) + ' && !b.disabled)'
    await until('!!' + find)
    await run(find + '.click()')
  }
  const type = async (selector, value) => {
    const target = element(selector)
    await until('!!' + target)
    await run(target + '.focus();' + target + '.select()')
    await web.debugger.sendCommand('Input.insertText', { text: value })
    await until(target + '.value === ' + JSON.stringify(value))
  }
  await theme('light')
  await button('成果库')
  await until('!!' + element('.folio-empty'))
  await shot('empty')
  await button('成长时间线', '.workspace-nav button')
  await click('.time-event')
  await button('收为成果')
  await until(element('.entry-title') + '?.value === ' + JSON.stringify(title))
  await run("const kind = document.querySelector('.folio-basics select'); kind.value='competition';kind.dispatchEvent(new Event('change', {bubbles:true}))")
  for (const [i, value] of [
    '我们把校内步道、路灯和宿舍区连成一张网络，比较不同夜行路线。',
    '我设计了访谈提纲，将步行记录整理为数据表，并完成两组路线的可视化。',
    '小组提交了建模论文和夜间步行地图，附上路线选择建议。',
    '下次先安排一次小规模试访，统一对照明强度的记录方式。',
  ].entries()) await type('.folio-notes label:nth-child(' + (i+1) + ') textarea', value)
  await button('添加材料')
  await click('.folio-options button')
  await type('.folio-pdf-page input', '2')
  await button('确认关联')
  await button('添加材料')
  await button('知识卡片', '.folio-tabs button')
  await click('.folio-options button')
  await button('确认关联')
  await shot('editor')
  await button('保存成果')
  await until('!!' + element('.folio-story'))
  await until('document.querySelectorAll(".inspector .folio-source").length === 3')
  await shot('detail')
  await click('.inspector .folio-source:nth-of-type(2)')
  await until(element('.reader-detail') + '?.innerText.includes("2 / 2")')
  await click('[aria-label="后退"]')
  await until('!!' + element('.folio-story'))
  // Never write to the user's clipboard during QA.
  await run('Object.defineProperty(navigator,"clipboard",{value:{writeText:async (s)=>{window.qaCopy=s}}})')
  await button('复制预览')
  await click('.folio-checks label:nth-child(7) input')
  await button('复制所选')
  await until('!!window.qaCopy')
  const outputText = await run('window.qaCopy')
  if (outputText.includes('试访') || outputText.includes('原始记录') || !outputText.includes('第 2 页') ||
      !outputText.includes('访谈提纲')) throw new Error('Unexpected clipboard contents')
  await button('关闭', '.folio-dialog footer button')
  await button('全部成果')
  await until('!!' + element('.folio-row'))
  await button('成长时间线', '.workspace-nav button')
  await click('.time-event')
  await button('收为成果')
  await until('!!' + element('.folio-story'))
  const total = await run('window.sova.invoke("portfolio.list", {}).then(r => r.data.total)')
  if (total !== 1) throw new Error('Duplicate entry after collection')
  await run(`(async () => {
    for (const [title, type, area, day] of [
      ['秋季影展 · 城市边缘', 'practice', 'interest', '2026-10-28'],
      ['图书馆座位预约交互原型', 'project', 'course', '2026-10-13'],
      ['校园无障碍路线观察笔记', 'paper', 'research', '2026-09-29'],
    ]) await window.sova.invoke('portfolio.save', { title, type, area, day, work: '', contribution: '',
      outcome: '', reflection: '', draft: type === 'paper', evidence: [] })
  })()`)
  await button('全部成果')
  await until('document.querySelectorAll(".folio-row").length === 4')
  await shot('library')
  await theme('dark')
  await web.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  win.setContentSize(900, 560)
  await run('document.documentElement.dataset.size = "larger"')
  await click('.folio-row[title="' + title + '"]')
  await until('!!' + element('.folio-story'))
  await shot('narrow')
  await button('复制预览')
  await until('!!' + element('.folio-preview'))
  await shot('copy')
  await button('关闭', '.folio-dialog footer button')
  await button('编辑', '.folio-actions button')
  await until('!!' + element('.folio-notes'))
  await shot('narrow-editor')
  await type('.folio-notes label:nth-child(2) textarea', '我绘制了两张夜行路线图。')
  await button('保存成果')
  await until(element('.folio-story') + '?.innerText.includes("两张夜行路线图")')
  await click('.folio-source:nth-of-type(1)')
  await button('删除', '.entry-dialog footer button')
  await until(element('.folio-impact') + '?.innerText.includes("1 项成果")')
  await button('确认删除', '.entry-dialog footer button')
  const broken = '.folio-source[data-missing="true"]'
  await until('!' + element('.entry-dialog') + ' && !!' + element(broken))
  await shot('missing')
  await click(broken)
  await button('已失效 · 重新关联', '.folio-chip button')
  await type('.folio-inner input[type="search"]', '第一次做交互原型')
  await until(element('.folio-options button') + '?.innerText.includes("第一次做交互原型")')
  await click('.folio-options button')
  await button('确认替换')
  await button('添加材料')
  await button('作品链接', '.folio-tabs button')
  const url = 'https://example.org/campus-map'
  await type('.folio-inner input[type="url"]', url + '?token=example')
  await until('!!' + element('.folio-inner [role="alert"]'))
  await type('.folio-inner input[type="url"]', url)
  await button('确认关联')
  await button('保存成果')
  await until('!' + element('.entry-dialog') + ' && !!' + element('.folio-story') + ' && !' + element(broken))
  await until(element('.folio-source') + '?.innerText.includes("第一次做交互原型")')
  await click('.folio-source:nth-of-type(4)')
  await until(element('.folio-preview') + '?.textContent === ' + JSON.stringify('作品链接｜' + url))
  await button('关闭', '.folio-dialog footer button')
  await button('删除成果', '.folio-remove button')
  await button('确认删除', '.folio-remove button')
  await until('document.querySelectorAll(".folio-row").length === 3')
  for (const kind of ['pdf', 'card', 'record']) {
    const count = await run('window.sova.invoke("portfolio.materials", {kind:' + JSON.stringify(kind) +
      ',query:""}).then(r => r.data.length)')
    if (count !== (kind === 'record' ? 2 : 1)) throw new Error('Lost material on achievement deletion')
  }
  console.log('Collection, PDF page, copy isolation, deduplication, narrow editing, source repair and deletion passed')
  if (requests) throw new Error('Unexpected external request')
  web.debugger.detach()
}

if (!process.versions.electron) {
  await launch()
} else {
  const { app } = electron
  const profile = process.env.SOVA_PORTFOLIO_QA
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
  setTimeout(() => fail(new Error('Timed out in portfolio QA')), 100000).unref()
  app.once('browser-window-created', (_, win) => check(win).then(() => app.quit(), fail))
  await import('../../out/main/index.js')
}
