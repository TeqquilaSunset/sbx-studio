import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Кнопка (T-1.7.2, 12.9): основная — цвета текста с надписью цвета
   поверхности (12.5.2); вторичная, прозрачная, опасная — со своей рамкой.
   Размеры 28/32/36 px. Состояния: наведение, нажатие, фокус (общая рамка
   в index.css), недоступна, выполняется.
*/
const buttonVariants = cva(
  'inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-xs border font-medium transition-colors duration-120 ease-pult [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'border-fg bg-fg text-surface hover:bg-fg/90 active:bg-fg/80',
        secondary:
          'border-border bg-surface text-fg hover:bg-surface-2 active:bg-surface-3',
        ghost:
          'border-transparent bg-transparent text-fg hover:bg-surface-2 active:bg-surface-3',
        destructive:
          'border-danger bg-surface text-danger hover:bg-danger-bg active:bg-danger/10',
      },
      size: {
        sm: 'h-7 px-2 text-base',
        md: 'h-8 px-3 text-md',
        lg: 'h-9 px-4 text-md',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
)

export interface ButtonProps
  extends React.ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  /** Действие выполняется: кольцо, слово для диктора, кнопка неактивна */
  loading?: boolean
}

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const { t } = useTranslation('ui')
  const isDisabled = disabled || loading
  const Comp = asChild ? Slot : 'button'
  return (
    <Comp
      data-slot="button"
      aria-busy={loading || undefined}
      {...(asChild
        ? {}
        : { disabled: isDisabled || undefined, type: 'button' })}
      className={cn(
        buttonVariants({ variant, size }),
        isDisabled &&
          'pointer-events-none cursor-default border-border bg-surface-2 text-fg-subtle',
        className,
      )}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading && <Loader2 aria-hidden className="animate-spin" />}
          {children}
          {loading && <span className="sr-only">{t('button.loading')}</span>}
        </>
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
