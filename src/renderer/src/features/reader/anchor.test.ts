// @vitest-environment jsdom
import { expect, it, vi, afterEach } from 'vitest'
import { extractSelectionAnchor, normalizedRects, resolveAnchorRects } from './anchor.ts'

const page = new DOMRect(10, 20, 200, 400)
const line = new DOMRect(30, 60, 80, 20)
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
})
function sheet() {
  const el = document.createElement('div')
  el.innerHTML =
    '<div class="textLayer"><span>开头</span><br><span>计算公式</span><span>  的含义</span><br><span>结尾</span></div>'
  document.body.append(el)
  el.getBoundingClientRect = () => page
  return el
}

it('clips fragments and merges nearby pieces on one line only', () => {
  expect(
    normalizedRects(
      [
        line,
        new DOMRect(110, 60, 20, 20),
        new DOMRect(110, 80, 0, 20),
        new DOMRect(190, 100, 50, 20),
      ],
      page,
    ),
  ).toEqual([
    { x: 0.1, y: 0.1, width: 0.5, height: 0.05 },
    { x: 0.9, y: 0.2, width: 0.1, height: 0.05 },
  ])
})

it('extracts exact multi-span quotes, offsets and adjacent paragraphs', () => {
  const el = sheet()
  const spans = el.querySelectorAll('span')
  const range = document.createRange()
  range.setStart(spans[1].firstChild!, 2)
  range.setEnd(spans[2].firstChild!, 5)
  const selection = window.getSelection()!
  selection.addRange(range)
  Object.assign(Range.prototype, { getClientRects: () => [line] })
  const result = extractSelectionAnchor(selection, el, 7, 'doc')!
  expect(result.anchor).toMatchObject({
    page: 7,
    documentId: 'doc',
    exactQuote: '公式  的含义',
    prefix: '开头\n计算',
    suffix: '\n结尾',
    startOffset: 5,
    endOffset: 12,
  })
  expect(result.surroundingContext).toBe('开头\n计算公式  的含义\n结尾')
  const spy = vi.spyOn(el, 'querySelector')
  expect(resolveAnchorRects(result.anchor, el)).toBe(result.anchor.rects)
  expect(spy).not.toHaveBeenCalled()
})

it('uses actual DOM ranges, whitespace, context and offset to disambiguate repeated quotes', () => {
  const el = sheet()
  const text = el.querySelector('span')!
  text.textContent = '甲 A B 丙 A   B 乙'
  const starts: number[] = []
  Object.assign(Range.prototype, {
    getClientRects(this: Range) {
      starts.push(this.startOffset)
      return [line]
    },
  })
  const anchor = { documentId: 'd', page: 2, exactQuote: 'A B' }
  for (const fields of [{}, { startOffset: 8 }, { prefix: '丙 ', suffix: ' 乙', startOffset: 2 }]) {
    expect(resolveAnchorRects({ ...anchor, ...fields }, el)).toHaveLength(1)
  }
  expect(starts).toEqual([2, 8, 8])
  expect(resolveAnchorRects({ ...anchor, exactQuote: 'missing' }, el)).toEqual([])
})
