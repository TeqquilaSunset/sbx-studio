// Диалог смены режима глобальной политики (T-3.2.4, FR-NET-10): выбор из
// трёх режимов с описанием и перечень последствий с живыми фактами — число
// локальных правил, которые пропадут при сбросе, число работающих песочниц,
// перезапуск демона. «Разрешено всё» — третий класс опасности: двойное
// подтверждение с вводом слова (по образцу мастера сброса sbx); остальные
// режимы — подтверждение второго класса: тот же перечень и кнопка смены.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import type { PolicyMode } from '@/shared/api/domains/network-policy'
import type { GlobalPolicyView } from '@/shared/api/domains/network-rules'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import {
  useChangePolicyMode,
  useLocalRulesCount,
} from '@/features/network/use-network'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Radio } from '@/shared/ui/radio'
import { StatusBadge } from '@/shared/ui/status-badge'

const MODES: PolicyMode[] = ['deny-all', 'balanced', 'allow-all']

const MODE_LABEL_KEY: Record<PolicyMode, string> = {
  'allow-all': 'policyMode.modeAllowAll',
  balanced: 'policyMode.modeBalanced',
  'deny-all': 'policyMode.modeDenyAll',
}

const MODE_HINT_KEY: Record<PolicyMode, string> = {
  'allow-all': 'policyMode.modeAllowAllHint',
  balanced: 'policyMode.modeBalancedHint',
  'deny-all': 'policyMode.modeDenyAllHint',
}

/** Метка режима — те же слова, что у бейджа на экране */
function modeLabel(
  mode: GlobalPolicyView['mode'],
  t: (key: string) => string,
): string {
  switch (mode) {
    case 'deny-all':
      return t('policy.modeDenyAll')
    case 'allow-all':
      return t('policy.modeAllowAll')
    case 'balanced':
      return t('policy.modeBalanced')
    case 'not_initialized':
      return t('policy.modeNotInitialized')
    default:
      return t('policy.modeUnknown')
  }
}

export interface PolicyModeDialogProps {
  open: boolean
  /** Текущий режим — показан у поля выбора и исключён из списка */
  currentMode: GlobalPolicyView['mode']
  onClose: () => void
  /** Режим принят ядром: родитель закрывает диалог и показывает операцию */
  onSubmitted: (operation: Operation) => void
}

export function PolicyModeDialog({
  open,
  currentMode,
  onClose,
  onSubmitted,
}: PolicyModeDialogProps) {
  const { t } = useTranslation('network')
  const sandboxes = useSandboxes()
  const changeMode = useChangePolicyMode()

  const selectable = MODES.filter((mode) => mode !== currentMode)
  const [mode, setMode] = useState<PolicyMode>(selectable[0] ?? 'deny-all')
  const [step, setStep] = useState<1 | 2>(1)
  const [word, setWord] = useState('')

  // Живые факты для перечня последствий: правила и песочницы читаются,
  // пока диалог открыт
  const sandboxNames = (sandboxes.data ?? []).map((item) => item.name)
  const runningCount = (sandboxes.data ?? []).filter(
    (item) => item.status === 'running',
  ).length
  const localRules = useLocalRulesCount(sandboxNames, open)

  // «Разрешено всё» — третий класс: шаг 2 с вводом слова; остальные —
  // второй класс: перечня последствий и кнопки достаточно (12.4)
  const thirdClass = mode === 'allow-all'
  const confirmWord = t('policyMode.confirmWord')
  const wordMatches =
    word.trim().toLowerCase() === confirmWord.trim().toLowerCase()

  const close = () => {
    setStep(1)
    setWord('')
    onClose()
  }

  const submit = () => {
    changeMode.mutate(mode, {
      onSuccess: (operation) => onSubmitted(operation),
    })
  }

  const consequences: string[] = []
  consequences.push(
    localRules.known && localRules.editableCount > 0
      ? t('policyMode.consequenceRules', { count: localRules.editableCount })
      : t('policyMode.consequenceRulesUnknown'),
  )
  if (sandboxes.data === undefined) {
    consequences.push(t('policyMode.consequenceSandboxesUnknown'))
  } else if (runningCount > 0) {
    consequences.push(
      t('policyMode.consequenceSandboxes', { count: runningCount }),
    )
  } else {
    consequences.push(t('policyMode.consequenceSandboxesNone'))
  }
  consequences.push(t('policyMode.consequenceDaemon'))

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('policyMode.dialogTitle')}
      size="md"
      onPrimary={() => {
        if (changeMode.isPending) return
        if (step === 2) {
          if (wordMatches) submit()
          return
        }
        if (thirdClass) setStep(2)
        else submit()
      }}
      footer={
        step === 1 ? (
          <>
            <Button variant="secondary" onClick={close}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant={thirdClass ? 'destructive' : 'primary'}
              disabled={changeMode.isPending}
              onClick={() => (thirdClass ? setStep(2) : submit())}
            >
              {thirdClass ? t('policyMode.next') : t('policyMode.confirm')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep(1)}>
              {t('policyMode.back')}
            </Button>
            <Button
              variant="destructive"
              disabled={!wordMatches || changeMode.isPending}
              onClick={submit}
            >
              {t('policyMode.confirm')}
            </Button>
          </>
        )
      }
    >
      {step === 1 ? (
        <div className="flex flex-col gap-4" data-testid="policy-mode-step-1">
          <p className="m-0 text-md">
            {t('policyMode.currentLabel')}:{' '}
            <StatusBadge tone="neutral" variant="pill">
              {modeLabel(currentMode, t)}
            </StatusBadge>
          </p>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium text-fg">
              {t('policyMode.modeLabel')}
            </legend>
            {selectable.map((item) => (
              <div key={item} className="flex flex-col gap-0.5">
                <Radio
                  name="policy-mode"
                  label={t(MODE_LABEL_KEY[item])}
                  inputProps={{
                    value: item,
                    checked: mode === item,
                    onChange: () => setMode(item),
                  }}
                />
                <p className="sbx-muted m-0 pl-6 text-sm">
                  {t(MODE_HINT_KEY[item])}
                </p>
              </div>
            ))}
          </fieldset>
          <div className="flex flex-col gap-1">
            <p className="font-medium text-fg">
              {t('policyMode.consequencesTitle')}
            </p>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
              {consequences.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
          {changeMode.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('policyMode.failed')}
              error={changeMode.error.body}
              namespaces={['network']}
            />
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-4" data-testid="policy-mode-step-2">
          <p className="m-0 text-md">{t('policyMode.step2Title')}</p>
          <p className="m-0 text-md">{t('policyMode.step2Text')}</p>
          <Field
            label={t('policyMode.confirmWordLabel', { word: confirmWord })}
            hint={t('policyMode.confirmWordHint')}
            className="max-w-[420px]"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={word}
              onChange={(event) => setWord(event.target.value)}
              data-testid="policy-mode-confirm-input"
            />
          </Field>
        </div>
      )}
    </Dialog>
  )
}
