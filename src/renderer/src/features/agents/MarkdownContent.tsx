import { createMathPlugin } from '@streamdown/math'
import type { ComponentProps } from 'react'
import { Streamdown, type Components } from 'streamdown'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'

const mathPlugin = createMathPlugin({ singleDollarTextMath: true })

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function leadingColumns(line: string) {
  let columns = 0
  for (const ch of line) {
    if (ch === ' ') columns += 1
    else if (ch === '\t') columns += 4 - (columns % 4)
    else break
  }
  return columns
}

function stripIndentColumns(text: string, maxColumns: number) {
  let columns = 0
  let index = 0
  while (index < text.length && columns < maxColumns) {
    const ch = text[index]
    if (ch === ' ') {
      columns += 1
      index += 1
    } else if (ch === '\t') {
      const step = 4 - (columns % 4)
      if (columns + step > maxColumns) break
      columns += step
      index += 1
    } else {
      break
    }
  }
  return text.slice(index)
}

function stripBlockquotePrefix(line: string) {
  let rest = line
  let prefix = ''
  while (true) {
    const quote = /^ {0,3}>[ \t]?/.exec(rest)
    if (!quote) break
    prefix += quote[0]
    rest = rest.slice(quote[0].length)
  }
  return { content: rest, prefix }
}

/** Strips blockquote and list container markers for block syntax detection. */
function stripContainerPrefix(line: string) {
  const quoted = stripBlockquotePrefix(line)
  let rest = quoted.content
  const continuation = quoted.prefix
  let indent = 0
  let outputPrefix = continuation
  while (true) {
    const list = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])([ \t]+)/.exec(rest)
    if (!list) break
    const consumed = list[0]
    const width = consumed.replace(/\t/g, '    ').length
    outputPrefix += ' '.repeat(width)
    indent += width
    rest = rest.slice(consumed.length)
  }
  return {
    content: rest,
    continuation: outputPrefix,
    indent,
  }
}

/** Tracks Markdown inline code spans (including spans crossing line breaks). */
function scanInlineCode(line: string, openLength: number) {
  let open = openLength
  let index = 0
  while (index < line.length) {
    if (line[index] !== '`') {
      index += 1
      continue
    }
    let end = index
    while (end < line.length && line[end] === '`') end += 1
    const runLength = end - index
    if (open === 0) open = runLength
    else if (runLength === open) open = 0
    index = end
  }
  return open
}

/**
 * Turns standalone single-line `$$ ... $$` body lines into fenced display math so KaTeX
 * renders display equations while streaming, without touching blockquote/list fenced code
 * blocks, mixed space/tab indented code lines, multiline inline code spans or inline code.
 */
export function normalizeDisplayMath(markdown: string) {
  const output: string[] = []
  let fence: { char: string; length: number; indent: number } | undefined
  let inlineCodeOpen = 0
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const stripped = stripContainerPrefix(raw)
    const { content, continuation } = stripped
    if (fence) {
      // Only blockquote markers and list content indentation may prefix closing fences;
      // code that happens to start with a list marker must stay literal inside the fence.
      const quotedForClose = stripBlockquotePrefix(raw).content
      const closingCandidate = stripIndentColumns(quotedForClose, fence.indent)
      const close = FENCE_CLOSE.exec(closingCandidate)
      if (close) {
        const marker = close[1]!
        if (marker[0] === fence.char && marker.length >= fence.length) fence = undefined
      }
      output.push(raw)
      continue
    }
    if (raw.trim() === '' || content.trim() === '') {
      inlineCodeOpen = 0
      output.push(raw)
      continue
    }
    if (inlineCodeOpen > 0) {
      inlineCodeOpen = scanInlineCode(content, inlineCodeOpen)
      output.push(raw)
      continue
    }
    if (leadingColumns(content) >= 4) {
      output.push(raw)
      continue
    }
    const open = FENCE_OPEN.exec(content)
    if (open) {
      const marker = open[1]!
      const info = open[2] ?? ''
      const char = marker[0]!
      if (!(char === '`' && info.includes('`'))) {
        fence = { char, length: marker.length, indent: stripped.indent }
        output.push(raw)
        continue
      }
    }
    inlineCodeOpen = scanInlineCode(content, 0)
    if (inlineCodeOpen > 0 || content.includes('`')) {
      output.push(raw)
      continue
    }
    const trimmed = content.trim()
    if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
      const inner = trimmed.slice(2, -2).trim()
      if (inner && !inner.includes('$$')) {
        const indent = content.slice(0, content.length - content.trimStart().length)
        if (continuation === '') {
          output.push(`${indent}$$\n${inner}\n${indent}$$`)
        } else {
          const outerPrefix = raw.slice(0, raw.length - content.length)
          const linePrefix = continuation + indent
          output.push(`${outerPrefix}${indent}$$\n${linePrefix}${inner}\n${linePrefix}$$`)
        }
        continue
      }
    }
    output.push(raw)
  }
  return output.join('\n')
}

function SafeImage({ src, alt, title }: ComponentProps<'img'>) {
  const url = typeof src === 'string' ? src : undefined
  if (url && /^(?:https?:)?\/\//i.test(url)) {
    return (
      <span className="agent-blocked-image" role="note">
        <a href={url} target="_blank" rel="noreferrer noopener">
          {alt || '外部图片'}
        </a>
        <span>（离线模式不加载远程图片）</span>
      </span>
    )
  }
  return <img src={url} alt={alt ?? ''} title={title} loading="lazy" />
}

const COMPONENTS = { img: SafeImage } as Components

interface MarkdownContentProps {
  text: string
  streaming?: boolean
  className?: string
}

/**
 * Streams Markdown with GFM tables and KaTeX math (inline `$...$` and block `$$...$$`).
 */
export function MarkdownContent({ text, streaming = false, className }: MarkdownContentProps) {
  return (
    <Streamdown
      className={className ? `agent-markdown ${className}` : 'agent-markdown'}
      plugins={{ math: mathPlugin }}
      components={COMPONENTS}
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      animated={false}
      controls={false}
    >
      {normalizeDisplayMath(text)}
    </Streamdown>
  )
}
