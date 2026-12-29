import { CircleCheck, CircleX } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

/*
   Диалог подтверждения (T-1.7.2, 12.9, 12.10): одно предложение о
   последствиях и две кнопки; для разрушающих действий — перечень того,
   что пропадёт и что сохранится, и ввод имени (третий класс опасности,
   12.4). Ctrl+Enter подтверждает, Escape закрывает.
*/
interface ConfirmDialogBaseProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: ReactNode
  /** Одно предложение о последствиях (12.13) */
  description?: ReactNode
  /** Заголовок списка последствий (по умолчанию — «Что пропадёт») */
  consequencesTitle?: ReactNode
  /** Что сохранится — списком */
  keeps?: readonly ReactNode[]
  /** Имя сущности для ввода; кнопка неактивна до совпадения */
  requireName?: string
  /** Подпись поля имени: какая сущность вводится (по умолчанию — образ) */
  nameLabel?: ReactNode
  confirmLabel?: ReactNode
  cancelLabel?: ReactNode
  /** Кнопка подтверждения недоступна (например, действие уже не отменить) */
  confirmDisabled?: boolean
  className?: string
  /** Дополнительно после списков: например, карточка ошибки действия */
  children?: ReactNode
}

interface ConfirmDialogDestructiveProps {
  destructive: true
  /** Что пропадёт — списком; у разрушающего подтверждения обязателен */
  consequences: readonly ReactNode[]
}

interface ConfirmDialogRegularProps {
  destructive?: false
  /** Что пропадёт — списком */
  consequences?: readonly ReactNode[]
}

/** Разрушающее подтверждение без перечня последствий не собирается */
export type ConfirmDialogProps = ConfirmDialogBaseProps &
  (ConfirmDialogDestructiveProps | ConfirmDialogRegularProps)

function CheckList({
  title,
  items,
  icon,
}: {
  title: ReactNode
  items: readonly ReactNode[]
  icon: 'lost' | 'kept'
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium text-fg">{title}</p>
      <ul className="flex flex-col gap-1">
        {items.map((item, index) => (
          <li key={index} className="flex items-baseline gap-2 text-md">
            {icon === 'lost' ? (
              <CircleX
                aria-hidden
                className="size-4 flex-none translate-y-0.5 text-danger"
              />
            ) : (
              <CircleCheck
                aria-hidden
                className="size-4 flex-none translate-y-0.5 text-success"
              />
            )}
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Поле имени разрушающего действия: получает фокус при открытии */
function NameInput({
  onNameChange,
  nameLabel,
  nameHint,
}: {
  onNameChange: (value: string) => void
  nameLabel: ReactNode
  nameHint: ReactNode
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // Фокус после панели диалога
    const timer = window.setTimeout(() => {
      ref.current?.focus()
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [])
  return (
    <Field label={nameLabel} hint={nameHint} className="mt-2 max-w-[420px]">
      <Input
        ref={ref}
        mono
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          onNameChange(event.target.value)
        }}
      />
    </Field>
  )
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  consequences,
  consequencesTitle,
  keeps,
  destructive = false,
  requireName,
  nameLabel,
  confirmLabel,
  cancelLabel,
  confirmDisabled = false,
  className,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation(['common', 'ui'])
  const [typedName, setTypedName] = useState('')

  const nameMatches =
    requireName === undefined || typedName.trim() === requireName

  // Родитель может закрыть диалог и сам, мимо onClose (смена open на false):
  // подстраиваем состояние при рендере, чтобы к открытию поле было пустым
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (!open) {
      setTypedName('')
    }
  }

  // Введённое имя сбрасывается при любом закрытии — к следующему
  // открытию диалог требует подтверждения заново
  const handleClose = () => {
    setTypedName('')
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={title}
      size={requireName ? 'md' : 'sm'}
      className={className}
      onPrimary={nameMatches && !confirmDisabled ? onConfirm : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={handleClose}>
            {cancelLabel ?? t('common:actions.cancel')}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'primary'}
            onClick={onConfirm}
            disabled={!nameMatches || confirmDisabled}
          >
            {confirmLabel ??
              (destructive
                ? t('ui:dialog.delete')
                : t('common:actions.confirm'))}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {description && <p className="text-md text-fg">{description}</p>}
        {consequences && consequences.length > 0 && (
          <CheckList
            title={consequencesTitle ?? t('ui:dialog.consequencesTitle')}
            items={consequences}
            icon="lost"
          />
        )}
        {keeps && keeps.length > 0 && (
          <CheckList
            title={t('ui:dialog.keepsTitle')}
            items={keeps}
            icon="kept"
          />
        )}
        {requireName && (
          <NameInput
            onNameChange={setTypedName}
            nameLabel={nameLabel ?? t('ui:dialog.nameLabel')}
            nameHint={t('ui:dialog.nameHint')}
          />
        )}
        {children}
      </div>
    </Dialog>
  )
}
