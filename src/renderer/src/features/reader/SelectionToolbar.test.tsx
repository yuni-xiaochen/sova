// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { computeFloatingToolbarPosition, SelectionToolbar } from './SelectionToolbar.tsx'
afterEach(cleanup)
it('centers above, flips below, clamps on all edges', () => {
  const place = (x: number, y: number, h = 20) =>
    computeFloatingToolbarPosition(new DOMRect(x, y, 20, h), new DOMRect(20, 30, 300, 200), {
      width: 120,
      height: 40,
    })
  expect(place(160, 110)).toEqual({ left: 110, top: 62 })
  expect(place(0, 32)).toEqual({ left: 20, top: 60 })
  expect(place(310, 35, 200)).toEqual({ left: 200, top: 190 })
  expect(place(0, -100)).toEqual({ left: 20, top: 30 })
})
it('offers four colors and actions, supports edit and dismiss', () => {
  const props = {
    onAction: vi.fn(),
    onColor: vi.fn(),
    onClose: vi.fn(),
    container: document.body,
    selectionRect: new DOMRect(),
  }
  const { rerender } = render(<SelectionToolbar {...props} />)
  screen.getAllByRole('button').forEach((button) => fireEvent.click(button))
  expect(props.onColor.mock.calls.flat()).toEqual(['yellow', 'indigo', 'green', 'rose'])
  expect(props.onAction.mock.calls.flat()).toEqual([
    'explain',
    'derive-formula',
    'example',
    'save-card',
  ])
  const remove = vi.fn()
  rerender(<SelectionToolbar {...props} onDelete={remove} />)
  props.onAction.mockClear()
  props.onColor.mockClear()
  screen.getAllByRole('button').forEach((button) => fireEvent.click(button))
  expect(props.onColor.mock.calls.flat()).toEqual(['yellow', 'indigo', 'green', 'rose'])
  expect(props.onAction.mock.calls.flat()).toEqual([
    'explain',
    'derive-formula',
    'example',
    'save-card',
  ])
  expect(remove).toHaveBeenCalledOnce()
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.pointerDown(document.body)
  expect(props.onClose).toHaveBeenCalledTimes(2)
})
