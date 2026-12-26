import { Send, Square } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'

interface AgentComposerProps {
  running: boolean
  disabled?: boolean
  onSend: (text: string) => void
  onStop: () => void
}

export function AgentComposer({ running, disabled, onSend, onStop }: AgentComposerProps) {
  const [value, setValue] = useState('')
  const composing = useRef(false)

  function submit() {
    const text = value.trim()
    if (!text || running || disabled) return
    setValue('')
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
        placeholder={running ? '正在生成，可随时停止…' : '输入问题，Enter 发送，Shift+Enter 换行'}
        rows={2}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey) return
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (running) return
          submit()
        }}
      />
      {running ? (
        <Button type="button" className="agent-send agent-stop" onClick={onStop}>
          <Square />
          <span>停止生成</span>
        </Button>
      ) : (
        <Button type="submit" className="agent-send primary" disabled={disabled || !value.trim()}>
          <Send />
          <span>发送</span>
        </Button>
      )}
    </form>
  )
}
