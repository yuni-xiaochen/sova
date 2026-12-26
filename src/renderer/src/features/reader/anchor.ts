import type { DocumentAnchor, NormalizedRect } from '../../../../shared/index.ts'

export interface SelectionContext {
  anchor: DocumentAnchor
  surroundingContext: string
}

export function normalizedRects(rects: Iterable<DOMRect>, page: DOMRect): NormalizedRect[] {
  if (!page.width || !page.height) return []
  const lines: { left: number; top: number; right: number; bottom: number }[] = []
  for (const r of rects) {
    const left = Math.max(page.left, r.left)
    const top = Math.max(page.top, r.top)
    const right = Math.min(page.right, r.right)
    const bottom = Math.min(page.bottom, r.bottom)
    if (right <= left || bottom <= top) continue
    const prev = lines.at(-1)
    const tolerance = (bottom - top) * 0.3
    if (
      prev &&
      Math.abs(prev.top - top) <= tolerance &&
      Math.abs(prev.bottom - bottom) <= tolerance &&
      left <= prev.right + tolerance &&
      right >= prev.left - tolerance
    ) {
      prev.left = Math.min(left, prev.left)
      prev.top = Math.min(top, prev.top)
      prev.right = Math.max(right, prev.right)
      prev.bottom = Math.max(bottom, prev.bottom)
    } else lines.push({ left, top, right, bottom })
  }
  return lines.map((r) => ({
    x: (r.left - page.left) / page.width,
    y: (r.top - page.top) / page.height,
    width: (r.right - r.left) / page.width,
    height: (r.bottom - r.top) / page.height,
  }))
}

// PDF.js uses <br> for line endings. Include them in offsets and in quote matching.
function flow(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const spans: { node: Node; start: number; end: number }[] = []
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') text += '\n'
    if (node.nodeType !== Node.TEXT_NODE) continue
    const start = text.length
    text += node.nodeValue
    spans.push({ node, start, end: text.length })
  }
  return { text, spans }
}

export function extractSelectionAnchor(
  selection: Selection,
  pageElement: HTMLElement,
  pageNumber: number,
  documentId: string,
): SelectionContext | null {
  const layer = pageElement.querySelector('.textLayer')
  if (!layer || !selection.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!layer.contains(range.commonAncestorContainer)) return null
  const before = document.createRange()
  before.selectNodeContents(layer)
  before.setEnd(range.startContainer, range.startOffset)
  const startOffset = flow(before.cloneContents()).text.length
  const endOffset = startOffset + flow(range.cloneContents()).text.length
  const { text } = flow(layer)
  const exactQuote = text.slice(startOffset, endOffset)
  if (!exactQuote.trim()) return null
  const rects = normalizedRects(range.getClientRects(), pageElement.getBoundingClientRect())
  return {
    anchor: {
      documentId,
      page: pageNumber,
      exactQuote,
      startOffset,
      endOffset,
      prefix: text.slice(Math.max(0, startOffset - 80), startOffset),
      suffix: text.slice(endOffset, endOffset + 80),
      ...(rects.length <= 200 ? { rects } : {}),
    },
    surroundingContext: text.slice(Math.max(0, startOffset - 300), endOffset + 300),
  }
}

function collapse(text: string) {
  return text.replace(/\s+/g, ' ')
}

function locate(anchor: DocumentAnchor, text: string) {
  const quote = collapse(anchor.exactQuote).trim()
  if (!quote) return
  const offsets: number[] = []
  const compact = text.replace(/\s+|\S/g, (part: string, index: number) => {
    offsets.push(index)
    return part.length > 1 || /\s/.test(part) ? ' ' : part
  })
  const prefix = collapse(anchor.prefix ?? '').trimEnd()
  const suffix = collapse(anchor.suffix ?? '').trimStart()
  let best: { start: number; end: number; score: number } | undefined
  for (let at = compact.indexOf(quote); at >= 0; at = compact.indexOf(quote, at + 1)) {
    const start = offsets[at]
    const end = offsets[at + quote.length - 1] + 1
    const left = compact.slice(Math.max(0, at - prefix.length - 1), at).trimEnd()
    const right = compact
      .slice(at + quote.length, at + quote.length + suffix.length + 1)
      .trimStart()
    let score = 1 / (1 + Math.abs(start - (anchor.startOffset ?? start)))
    for (let n = 1; n <= prefix.length && left.at(-n) === prefix.at(-n); n++) score++
    for (let n = 0; n < suffix.length && right[n] === suffix[n]; n++) score++
    if (!best || score > best.score) best = { start, end, score }
    if (!prefix && !suffix && anchor.startOffset === undefined) break
  }
  return best
}

export function resolveAnchorRects(
  anchor: DocumentAnchor,
  pageElement: HTMLElement,
): NormalizedRect[] {
  if (anchor.rects?.length) return anchor.rects
  const layer = pageElement.querySelector('.textLayer')
  if (!layer) return []
  const { text, spans } = flow(layer)
  const match = locate(anchor, text)
  if (!match) return []
  const first = spans.find((s) => s.end > match.start)
  const last = spans.find((s) => s.end >= match.end)
  if (!first || !last) return []
  const range = document.createRange()
  range.setStart(first.node, match.start - first.start)
  range.setEnd(last.node, match.end - last.start)
  return normalizedRects(range.getClientRects(), pageElement.getBoundingClientRect())
}
