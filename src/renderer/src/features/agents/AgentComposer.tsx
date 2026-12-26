import { ArrowUp, Square } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '../../components/ui/Button.tsx'

interface AgentComposerProps {
  initialValue?: string
  onDraft?: (value: string) => void
  children?: ReactNode
  running: boolean
  disabled?: boolean
  onSend: (text: string) => void
  onStop: () => void
}

export function AgentComposer({
  running, disabled, onSend, onStop, children, initialValue = '', onDraft,
}: AgentComposerProps) {
  const [value, setValue] = useState(initialValue)
  const composing = useRef(false)
  const interrupted = useRef(false)

  function submit() {
    if (composing.current) return
    // A blur during IME composition may skip compositionend; swallow the immediate
    // submit of that same gesture and recover on the next deliberate action.
    if (interrupted.current) {
      interrupted.current = false
      return
    }
    const text = value.trim()
    if (!text || running || disabled) return
    setValue('')
    onDraft?.('')
    onSend(text)
  }

  return (
    <form
      className="agent-composer"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <textarea
        className="agent-input"
        aria-label="向智能体提问"
        placeholder={running ? '正在生成，可随时停止…' : '输入你的问题…'}
        title="Enter 发送，Shift + Enter 换行"
        rows={2}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          interrupted.current = false
          setValue(event.target.value)
          onDraft?.(event.target.value)
        }}
        onFocus={() => {
          interrupted.current = false
        }}
        onCompositionStart={() => {
          composing.current = true
          interrupted.current = false
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onBlur={() => {
          if (composing.current) {
            composing.current = false
            interrupted.current = true
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey) return
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (running) return
          submit()
        }}
      />
      <div className="composer-actions">
        {children}
        {running ? (
          <Button type="button" className="agent-send agent-stop" onClick={onStop}>
            <Square />
            <span>停止生成</span>
          </Button>
        ) : (
          <Button
            type="submit"
            className="agent-send primary"
            title="发送 (Enter)"
            aria-label="发送"
            disabled={disabled || !value.trim()}
            onMouseDown={(event) => {
              // Keep textarea focus (and active IME composition) when clicking send mid-composition.
              if (composing.current) event.preventDefault()
            }}
          >
            <ArrowUp />
          </Button>
        )}
      </div>
    </form>
  )
}
