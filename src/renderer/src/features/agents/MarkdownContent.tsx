import { createMathPlugin } from '@streamdown/math'
import { Streamdown } from 'streamdown'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'

const mathPlugin = createMathPlugin({ singleDollarTextMath: true })

/**
 * Turns single-line `$$ ... $$` block formulas into fenced display math so KaTeX
 * renders them as display equations while streaming (models often emit them inline).
 */
export function normalizeDisplayMath(markdown: string) {
  return markdown
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
        const inner = trimmed.slice(2, -2).trim()
        if (!inner || inner.includes('$$')) return line
        return `$$\n${inner}\n$$`
      }
      return line
    })
    .join('\n')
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
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      animated={false}
      controls={false}
    >
      {normalizeDisplayMath(text)}
    </Streamdown>
  )
}
