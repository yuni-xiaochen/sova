import { createMathPlugin } from '@streamdown/math'
import type { ComponentProps } from 'react'
import { Streamdown, type Components } from 'streamdown'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'

const mathPlugin = createMathPlugin({ singleDollarTextMath: true })

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const INDENTED_CODE = /^(?: {4}|\t)/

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

/**
 * Turns standalone single-line `$$ ... $$` body lines into fenced display math so KaTeX
 * renders display equations while streaming, without touching fenced code blocks,
 * indented code lines or inline code.
 */
export function normalizeDisplayMath(markdown: string) {
  const output: string[] = []
  let fence: { char: string; length: number } | undefined
  for (const line of markdown.split('\n')) {
    if (fence) {
      output.push(line)
      const close = FENCE_CLOSE.exec(line)
      if (close) {
        const marker = close[1]!
        if (marker[0] === fence.char && marker.length >= fence.length) fence = undefined
      }
      continue
    }
    const open = FENCE_OPEN.exec(line)
    if (open) {
      const marker = open[1]!
      const info = open[2] ?? ''
      const char = marker[0]!
      if (!(char === '`' && info.includes('`'))) {
        fence = { char, length: marker.length }
        output.push(line)
        continue
      }
    }
    if (INDENTED_CODE.test(line)) {
      output.push(line)
      continue
    }
    const trimmed = line.trim()
    if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
      const inner = trimmed.slice(2, -2).trim()
      if (inner && !inner.includes('$$')) {
        const indent = line.slice(0, line.length - line.trimStart().length)
        output.push(`${indent}$$\n${inner}\n${indent}$$`)
        continue
      }
    }
    output.push(line)
  }
  return output.join('\n')
}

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
