import { expect, it } from 'vitest'
import { advance, start } from './story.ts'

it('allows reversible scheduling, source jumps and a clean start', () => {
  const notice = advance(start, { type: 'go', chapter: 'demo:notice' })
  const scheduled = advance(notice, { type: 'schedule' })
  expect(scheduled.scene.scheduled).toBe(true)
  expect(advance(scheduled, { type: 'undo' }).scene).toEqual(notice.scene)
  expect(advance(advance(scheduled, { type: 'undo' }), { type: 'redo' }).scene).toEqual(scheduled.scene)
  const source = advance(scheduled, { type: 'go', chapter: 'demo:report', expand: true })
  expect(source.scene.expanded).toBe(true)
  expect(advance(source, { type: 'reset' })).toEqual(start)
  expect(start.scene.scheduled).toBe(false)
})

it('keeps common and route-specific tasks separate when switching plans', () => {
  let history = advance(start, { type: 'go', chapter: 'demo:paths' })
  history = advance(history, { type: 'check', task: 'notes' })
  history = advance(history, { type: 'check', task: 'research' })
  history = advance(history, { type: 'route', route: 'internship' })
  expect(history.scene.checked).toEqual(['notes', 'research'])
  history = advance(history, { type: 'check', task: 'internship' })
  history = advance(history, { type: 'undo' })
  history = advance(history, { type: 'check', task: 'notes' })
  expect(history.future).toHaveLength(0)
  expect(history.scene.checked).toEqual(['research'])
})
