import { Button as BaseButton } from '@base-ui/react/button'
import { Tooltip } from '@base-ui/react/tooltip'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils.ts'

interface ButtonProps extends Omit<ComponentProps<typeof BaseButton>, 'className'> {
  className?: string
}

export function Button({ className, ...props }: ButtonProps) {
  return (
    <BaseButton
      className={cn('control inline-flex items-center justify-center gap-2 px-2', className)}
      {...props}
    />
  )
}

export function IconButton({ label, ...props }: ButtonProps & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={<Button aria-label={label} {...props} className="icon-button p-0" />}
      />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6}>
          <Tooltip.Popup className="tooltip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
