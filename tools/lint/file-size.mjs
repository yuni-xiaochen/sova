#!/usr/bin/env node
/**
 * Modularity guardrail: rejects overly large source files so modules stay clean and reviewable.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()
const MAX_LINES = 800
const SCAN_DIRS = ['src', 'tools']
const TARGET_EXT = /\.(ts|tsx|js|jsx|mjs|css)$/

function walk(dir, acc = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, acc)
    else if (TARGET_EXT.test(entry.name)) acc.push(full)
  }
  return acc
}

const violations = []
let checked = 0

for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    checked++
    const rel = relative(ROOT, file).split(sep).join('/')
    const lineCount = readFileSync(file, 'utf8').split(/\r?\n/).length
    if (lineCount > MAX_LINES) {
      violations.push(`${rel}: ${lineCount} lines (max ${MAX_LINES})`)
    }
  }
}

if (violations.length > 0) {
  console.error('File size lint failed:\n' + violations.map((v) => `  - ${v}`).join('\n'))
  process.exit(1)
}

console.log(`lint:size passed (${checked} files checked, max ${MAX_LINES} lines)`)
