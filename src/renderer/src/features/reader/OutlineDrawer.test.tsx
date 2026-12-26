// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { OutlineDrawer } from './OutlineDrawer.tsx'
afterEach(cleanup)
it('ignores older destinations, unresolved page indexes and closed drawers', async () => {
  let destination!: (value: number[]) => void
  let index!: (value: number) => void
  const pdf = {
    getOutline: async () => [
      { title: 'slow', dest: 'delayed' },
      { title: 'page', dest: [{ num: 1 }] },
      { title: 'fast', dest: [6] },
    ],
    getDestination: () =>
      new Promise((resolve) => {
        destination = resolve
      }),
    getPageIndex: () =>
      new Promise((resolve) => {
        index = resolve
      }),
  } as unknown as PDFDocumentProxy
  const onJump = vi.fn()
  const view = render(<OutlineDrawer pdf={pdf} onJump={onJump} />)
  fireEvent.click(await screen.findByText('slow'))
  fireEvent.click(screen.getByText('page'))
  fireEvent.click(screen.getByText('fast'))
  await act(async () => {
    destination([3])
    index(4)
  })
  expect(onJump.mock.calls).toEqual([[7]])
  fireEvent.click(screen.getByText('slow'))
  view.unmount()
  await act(async () => destination([1]))
  expect(onJump.mock.calls).toEqual([[7]])
})
