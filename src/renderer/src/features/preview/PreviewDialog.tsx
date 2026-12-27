import { Dialog } from '@base-ui/react/dialog'
import { LogOut, Route } from 'lucide-react'
import { useEffect, useState, type ComponentType } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import './preview.css'

type Experience = ComponentType<{ onRecord: () => void }>

export function PreviewDialog({ onExit }: { onExit: (record: boolean) => void }) {
  const [Experience, setExperience] = useState<Experience>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    import('./FourYears.tsx').then(({ FourYears }) => {
      if (current) setExperience(() => FourYears)
    }).catch(() => {
      if (current) setFailed(true)
    })
    return () => { current = false }
  }, [attempt])

  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open) onExit(false) }}>
      <Dialog.Portal>
        <Dialog.Popup className="experience" aria-describedby={undefined}>
          <header className="experience-bar">
            <Owl /><strong className="brand">sova</strong>
            <Dialog.Title><Route />示例体验 · 数据不保存</Dialog.Title>
            <Dialog.Close className="control inline-flex items-center gap-2 px-3"><LogOut />退出</Dialog.Close>
          </header>
          {Experience ? <Experience onRecord={() => onExit(true)} /> : failed ? (
            <div className="m-auto" role="alert">示例暂时无法打开。
              <Button onClick={() => {
                setFailed(false)
                setAttempt((n) => n + 1)
              }}>重试</Button>
            </div>
          ) : <div role="status" className="skeleton m-auto" aria-label="正在加载四年体验" />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
