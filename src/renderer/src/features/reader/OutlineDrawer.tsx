import { useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { ChevronDown, ChevronRight } from 'lucide-react'

type Outline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>
interface TreeProps {
  nodes: Outline
  visit: (node: Outline[number]) => void
}

function Branch({ node, visit }: { node: Outline[number]; visit: TreeProps['visit'] }) {
  const [expanded, setExpanded] = useState(false)
  const parent = !!node.items?.length
  return (
    <li>
      <div className="flex items-center">
        {parent && (
          <button
            className="control icon-button"
            aria-expanded={expanded}
            aria-label={(expanded ? '折叠' : '展开') + node.title}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </button>
        )}
        <button
          className="control truncate px-2 text-left"
          title={node.title}
          disabled={!node.dest && !parent}
          onClick={() => (node.dest ? visit(node) : setExpanded(!expanded))}
        >
          {node.title}
        </button>
      </div>
      {expanded && <Tree nodes={node.items} visit={visit} />}
    </li>
  )
}

function Tree({ nodes, visit }: TreeProps) {
  return (
    <ul>
      {nodes.map((node, i) => (
        <Branch key={i} node={node} visit={visit} />
      ))}
    </ul>
  )
}

export function OutlineDrawer({
  pdf,
  onJump,
}: {
  pdf: PDFDocumentProxy
  onJump: (page: number) => void
}) {
  const [nodes, setNodes] = useState<Outline>()
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const navSeqRef = useRef(0)
  useLayoutEffect(() => {
    setNodes(undefined)
    setError(false)
    let active = true
    pdf.getOutline().then(
      (outline) => {
        if (active) setNodes(outline ?? [])
      },
      () => {
        if (active) setError(true)
      },
    )
    return () => {
      navSeqRef.current++
      active = false
    }
  }, [pdf, retry])
  async function visit(node: Outline[number]) {
    const seq = ++navSeqRef.current
    try {
      const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
      if (seq !== navSeqRef.current) return
      if (!dest) throw new Error()
      const index = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])
      if (seq === navSeqRef.current) onJump(index + 1)
    } catch {
      if (seq === navSeqRef.current) setError(true)
    }
  }
  return (
    <nav aria-label="文档目录" className="outline-drawer">
      <strong>目录</strong>
      {error ? (
        <p role="alert">
          无法读取目录{' '}
          <button
            className="control"
            onClick={() => {
              setError(false)
              setRetry((n) => n + 1)
            }}
          >
            重试
          </button>
        </p>
      ) : !nodes ? (
        <div className="skeleton" />
      ) : nodes.length ? (
        <Tree nodes={nodes} visit={visit} />
      ) : (
        <p className="text-muted">当前文档未包含目录大纲</p>
      )}
    </nav>
  )
}
