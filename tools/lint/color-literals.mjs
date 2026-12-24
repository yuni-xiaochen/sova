#!/usr/bin/env node
/**
 * Design-system guardrail: forbids raw color literals outside `tokens.css`.
 * Keeps light/dark theming cohesive across human and AI contributors.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()
const SCAN_DIRS = ['src']
const ALLOWED_FILES = new Set(['src/renderer/src/styles/tokens.css'])
const TARGET_EXT = /\.(css|ts|tsx|js|jsx)$/

// Matches #hex (3/4/6/8), rgb()/rgba()/hsl()/hsla()/oklch() unless using CSS relative `from var(...)`
const HEX_RE = /(?<![&\w-])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g
const FUNC_COLOR_RE = /\b(?:rgba?|hsla?|oklch)\(\s*(?!from\s+var\()/g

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
for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, file).split(sep).join('/')
    if (ALLOWED_FILES.has(rel)) continue
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
      const matches = [...line.matchAll(HEX_RE), ...line.matchAll(FUNC_COLOR_RE)]
      for (const m of matches) {
        violations.push(`${rel}:${idx + 1} raw color literal "${m[0]}" (use a token from tokens.css)`)
      }
    })
  }
}

if (violations.length > 0) {
  console.error('Design token lint failed:\n' + violations.map((v) => `  - ${v}`).join('\n'))
  process.exit(1)
}

console.log('lint:design passed (0 raw color literals outside tokens.css)')
