import { lazy, Suspense } from 'react'

interface LazyMarkdownContentProps {
  text: string
  streaming?: boolean
  className?: string
}

const LazyMarkdown = lazy(() =>
  import('./MarkdownContent.tsx').then((module) => ({ default: module.MarkdownContent })),
)

/**
 * Defers loading streamdown + KaTeX + math CSS/fonts until a message or card actually
 * needs Markdown rendering, keeping them out of the cold-start renderer bundle.
 */
export function LazyMarkdownContent({ text, streaming, className }: LazyMarkdownContentProps) {
  return (
    <Suspense
      fallback={
        <div className={className ? `agent-markdown agent-markdown-fallback ${className}` : 'agent-markdown agent-markdown-fallback'}>
          {text}
        </div>
      }
    >
      <LazyMarkdown text={text} streaming={streaming} className={className} />
    </Suspense>
  )
}
