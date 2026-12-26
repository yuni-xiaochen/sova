import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { CourseSpace } from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { createSpace } from './actions.ts'
import { SPACE_CATEGORIES } from './constants.ts'
import { useShell } from '../shell/store.ts'

interface NewSpaceFormProps {
  instanceId: number
  onBusyChange?: (busy: boolean) => void
  onDone: (instanceId: number) => void
}

export function NewSpaceForm({ instanceId, onBusyChange, onDone }: NewSpaceFormProps) {
  const [name, setName] = useState('')
  const [category, setCategory] = useState<CourseSpace['category']>(
    () => useShell.getState().area ?? 'course',
  )
  const [semester, setSemester] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [nameError, setNameError] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  function cancel() {
    if (submitting) return
    onDone(instanceId)
  }

  async function submit() {
    if (submitting) return
    if (!name.trim()) {
      setNameError(true)
      nameRef.current?.focus()
      return
    }
    setNameError(false)
    setSubmitting(true)
    onBusyChange?.(true)
    const created = await createSpace({ name, category, semester })
    if (!alive.current) return
    setSubmitting(false)
    onBusyChange?.(false)
    if (created) onDone(instanceId)
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (submitting) return
      event.preventDefault()
      cancel()
      return
    }
    if (event.key !== 'Enter') return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void submit()
  }

  function onFormKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      if (submitting) return
      event.preventDefault()
      cancel()
    }
  }

  return (
    <div className="space-form" role="group" aria-label="新建空间" onKeyDown={onFormKeyDown}>
      <strong>新建空间</strong>
      <div className="form-row">
        <input
          ref={nameRef}
          className="field"
          aria-label="空间名称"
          placeholder="空间名称"
          value={name}
          autoFocus
          maxLength={80}
          disabled={submitting}
          onChange={(event) => {
            setName(event.target.value)
            if (nameError) setNameError(false)
          }}
          onKeyDown={onInputKeyDown}
        />
      </div>
      {nameError && (
        <p className="form-error" role="alert">
          请输入空间名称
        </p>
      )}
      <div className="form-row">
        <select
          className="field"
          aria-label="空间分类"
          value={category}
          disabled={submitting}
          onChange={(event) => setCategory(event.target.value as CourseSpace['category'])}
        >
          {SPACE_CATEGORIES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <input
          className="field"
          aria-label="学期（可选）"
          placeholder="学期（可选）"
          value={semester}
          maxLength={40}
          disabled={submitting}
          onChange={(event) => setSemester(event.target.value)}
          onKeyDown={onInputKeyDown}
        />
      </div>
      <div className="form-actions">
        <Button type="button" onClick={cancel} disabled={submitting}>
          取消
        </Button>
        <Button type="button" className="primary" onClick={() => void submit()} disabled={submitting}>
          {submitting ? '创建中…' : '创建'}
        </Button>
      </div>
    </div>
  )
}
