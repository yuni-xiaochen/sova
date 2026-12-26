import { createMathPlugin } from '@streamdown/math'
import type { ComponentProps } from 'react'
import { Streamdown, defaultRemarkPlugins, type Components } from 'streamdown'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'

const mathPlugin = createMathPlugin({ singleDollarTextMath: true })

interface MarkdownAstNode {
  type?: unknown
  value?: unknown
  children?: MarkdownAstNode[]
  data?: Record<string, unknown>
  position?: {
    start?: { offset?: number }
    end?: { offset?: number }
  }
}

function createDisplayMathNode(value: string): MarkdownAstNode {
  return {
    type: 'math',
    value,
    data: {
      hName: 'pre',
      hChildren: [
        {
          type: 'element',
          tagName: 'code',
          properties: { className: ['language-math', 'math-display'] },
          children: [{ type: 'text', value }],
        },
      ],
    },
  }
}

function isStandaloneDoubleDollarMath(node: MarkdownAstNode, source: unknown): boolean {
  if (typeof source !== 'string') return false
  const start = node.position?.start?.offset
  const end = node.position?.end?.offset
  if (typeof start !== 'number' || typeof end !== 'number') return false
  const raw = source.slice(start, end)
  return (
    raw.length > 4 &&
    raw.startsWith('$$') &&
    raw.endsWith('$$') &&
    !raw.slice(2, -2).includes('$$')
  )
}

/**
 * Remark AST plugin promoting standalone single-line `$$...$$` paragraphs (including
 * standalone lines inside soft-wrapped paragraphs) to block math. The Markdown parser
 * has already classified fenced/indented code and inline code spans, so those nodes
 * are never touched. Single-dollar `$...$` math remains inline.
 */
export function displayMathRemarkPlugin() {
  return (tree: MarkdownAstNode, file?: { value?: unknown }) => {
    const source = file?.value
    const isWhitespaceText = (node: MarkdownAstNode) =>
      node.type === 'text' && typeof node.value === 'string' && node.value.trim() === ''

    interface MarkdownLine {
      nodes: MarkdownAstNode[]
      hardBreakBefore: boolean
    }

    const splitLines = (children: MarkdownAstNode[]): MarkdownLine[] => {
      const lines: MarkdownLine[] = [{ nodes: [], hardBreakBefore: false }]
      for (const child of children) {
        if (child.type === 'break') {
          lines.push({ nodes: [], hardBreakBefore: true })
          continue
        }
        if (
          child.type === 'text' &&
          typeof child.value === 'string' &&
          child.value.includes('\n')
        ) {
          const parts = child.value.split('\n')
          for (let index = 0; index < parts.length; index++) {
            if (index > 0) lines.push({ nodes: [], hardBreakBefore: false })
            const part = parts[index]!
            if (part.length > 0) {
              lines[lines.length - 1]!.nodes.push({ type: 'text', value: part })
            }
          }
        } else {
          lines[lines.length - 1]!.nodes.push(child)
        }
      }
      return lines
    }

    const mathForLine = (line: MarkdownLine): MarkdownAstNode | undefined => {
      const significant = line.nodes.filter((part) => !isWhitespaceText(part))
      const inline = significant[0]
      if (
        significant.length !== 1 ||
        inline?.type !== 'inlineMath' ||
        typeof inline.value !== 'string' ||
        inline.value.trim().length === 0 ||
        !isStandaloneDoubleDollarMath(inline, source)
      ) {
        return undefined
      }
      return createDisplayMathNode(inline.value.trim())
    }

    const paragraphFromLines = (lines: MarkdownLine[]): MarkdownAstNode | undefined => {
      let start = 0
      let end = lines.length
      while (start < end && lines[start]!.nodes.every(isWhitespaceText)) start++
      while (end > start && lines[end - 1]!.nodes.every(isWhitespaceText)) end--
      if (start >= end) return undefined
      const children: MarkdownAstNode[] = []
      for (let index = start; index < end; index++) {
        if (index > start) {
          children.push(
            lines[index]!.hardBreakBefore
              ? { type: 'break' }
              : { type: 'text', value: '\n' },
          )
        }
        children.push(...lines[index]!.nodes)
      }
      return { type: 'paragraph', children }
    }

    const transformParagraph = (paragraph: MarkdownAstNode): MarkdownAstNode[] => {
      if (!Array.isArray(paragraph.children)) return [paragraph]
      const lines = splitLines(paragraph.children)
      if (!lines.some((line) => mathForLine(line) !== undefined)) return [paragraph]
      const replacement: MarkdownAstNode[] = []
      let buffer: MarkdownLine[] = []
      const flushBuffer = () => {
        const block = paragraphFromLines(buffer)
        if (block) replacement.push(block)
        buffer = []
      }
      for (const line of lines) {
        const math = mathForLine(line)
        if (math) {
          flushBuffer()
          replacement.push(math)
        } else {
          buffer.push(line)
        }
      }
      flushBuffer()
      return replacement.length > 0 ? replacement : [paragraph]
    }

    const visit = (node: MarkdownAstNode) => {
      const children = node.children
      if (!Array.isArray(children)) return
      for (let index = 0; index < children.length; index++) {
        const child = children[index]
        if (!child || typeof child !== 'object') continue
        if (child.type === 'paragraph') {
          const replacement = transformParagraph(child)
          if (replacement.length === 1 && replacement[0] === child) continue
          children.splice(index, 1, ...replacement)
          index += replacement.length - 1
          continue
        }
        if (child.type === 'code' || child.type === 'inlineCode') continue
        visit(child)
      }
    }
    visit(tree)
  }
}

const REMARK_PLUGINS = [...Object.values(defaultRemarkPlugins), displayMathRemarkPlugin]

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
      remarkPlugins={REMARK_PLUGINS}
      components={COMPONENTS}
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      animated={false}
      controls={false}
    >
      {text}
    </Streamdown>
  )
}
