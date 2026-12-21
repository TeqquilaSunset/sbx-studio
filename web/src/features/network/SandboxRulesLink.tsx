// Переход к правилам одной песочницы (T-3.11.9, FR-NET-04): с 21.12.2026
// на «Сети» вместо второй копии панели — компактная строка навигации.
// Правила живут во вкладке «Сеть» карточки песочницы; выбор песочницы
// и кнопка открывают карточку сразу на этой вкладке.

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

export function SandboxRulesLink() {
  const { t } = useTranslation('network')
  const navigate = useNavigate()
  const sandboxes = useSandboxes()
  const [name, setName] = useState('')

  const sandboxList = sandboxes.data ?? []
  // Выбранная песочница должна остаться в списке: пока её нет (или список
  // не прочитан), кнопка выключена и не ведёт на несуществующую карточку
  const selected = sandboxList.some((item) => item.name === name) ? name : ''
  const canOpen = selected !== ''

  return (
    <div className="flex flex-wrap items-end gap-3">
      {sandboxes.isError ? (
        <p role="status" className="sbx-muted m-0 text-md">
          {t('rules.sandboxesFailed')}
        </p>
      ) : (
        <Field label={t('rules.sandboxLabel')} className="max-w-xs">
          <Select
            value={selected}
            disabled={sandboxes.isPending}
            onChange={(event) => setName(event.target.value)}
          >
            <option value="">
              {sandboxes.isPending
                ? t('rules.loadingSandboxes')
                : sandboxList.length === 0
                  ? t('rules.noSandboxes')
                  : t('rules.choose')}
            </option>
            {sandboxList.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Button
        variant="secondary"
        disabled={!canOpen}
        onClick={() => {
          void navigate({
            to: '/sandboxes/$name',
            params: { name: selected },
            search: { tab: 'network' },
          })
        }}
      >
        {t('rules.open')}
      </Button>
    </div>
  )
}
