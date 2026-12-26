import { useLayoutEffect, useRef, useState } from 'react'
import type { HighlightColor, SelectionAction } from '../../../../shared/index.ts'

export function computeFloatingToolbarPosition(
  selectionRect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  containerRect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  toolbarSize: { width: number; height: number },
) {
  const { width, height } = toolbarSize
  const above = selectionRect.top - height - 8
  return {
    left: Math.max(
      containerRect.left,
      Math.min((selectionRect.left + selectionRect.right - width) / 2, containerRect.right - width),
    ),
    top: Math.max(
      containerRect.top,
      Math.min(
        above >= containerRect.top ? above : selectionRect.bottom + 8,
        containerRect.bottom - height,
      ),
    ),
  }
}

const pens: [HighlightColor, string][] = [
  ['yellow', '黄色'],
  ['indigo', '靛蓝'],
  ['green', '绿色'],
  ['rose', '玫瑰'],
]
const actions: [SelectionAction, string][] = [
  ['explain', '大白话解释'],
  ['derive-formula', '推导公式'],
  ['example', '举例子'],
  ['save-card', '收入知识卡片'],
]

interface Props {
  selectionRect: DOMRect
  container: HTMLElement
  onColor: (color: HighlightColor) => void
  onAction: (action: SelectionAction) => void
  onDelete?: () => void
  onClose: () => void
}

export function SelectionToolbar({
  selectionRect,
  container,
  onColor,
  onAction,
  onDelete,
  onClose,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    const bar = ref.current!
    const bounds = container.getBoundingClientRect()
    const visible = {
      top: Math.max(0, bounds.top),
      left: Math.max(0, bounds.left),
      bottom: Math.min(innerHeight, bounds.bottom),
      right: Math.min(innerWidth, bounds.right),
    }
    bar.style.maxWidth = Math.max(0, visible.right - visible.left) + 'px'
    bar.style.maxHeight = Math.max(0, visible.bottom - visible.top) + 'px'
    const { left, top } = computeFloatingToolbarPosition(
      selectionRect,
      visible,
      bar.getBoundingClientRect(),
    )
    setPosition({ left: left - bounds.left, top: top - bounds.top })
    const outside = (e: PointerEvent) => {
      if (!bar.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
    }
  }, [container, selectionRect, onClose])
  return (
    <div
      role="toolbar"
      aria-label={onDelete ? '编辑高亮' : '划词操作'}
      className="selection-toolbar"
      ref={ref}
      style={position}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="flex">
        {pens.map(([color, label]) => (
          <button
            key={color}
            className="control pen"
            aria-label={label + '高亮'}
            title={label}
            onClick={() => onColor(color)}
          >
            <span style={{ backgroundColor: `var(--hl-${color})` }} />
          </button>
        ))}
      </div>
      {actions.map(
        ([action, label]) =>
          (!onDelete || action === 'explain' || action === 'save-card') && (
            <button key={action} className="control px-2" onClick={() => onAction(action)}>
              {label}
            </button>
          ),
      )}
      {onDelete && (
        <button className="control px-2" onClick={onDelete}>
          删除高亮
        </button>
      )}
    </div>
  )
}
