// Мастер сброса sbx (T-3.6.6, FR-DIA-08): третий класс опасности — двойное
// подтверждение. Шаг 1 «Что будет удалено» — перечень последствий с живыми
// фактами (песочницы из общего запроса списка, ключи из запроса ключей,
// SSH из «Доктора»), переключатель сохранения ключей, ссылка на шаблоны
// и чек-лист восстановления. Шаг 2 — слово-подтверждение из словаря;
// кнопка сброса активна только при совпадении (регистр и пробелы — нет).

import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleCheck, CircleX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'
import type { ResetBody } from '@/shared/api/domains/maintenance'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'

const SSH_OK_CODE = 'health.detail.ssh_ok'

export interface ResetWizardProps {
  open: boolean
  onClose: () => void
  /** «Доктор»: состояние SSH в перечне последствий */
  health: EnvironmentHealth
  /** Число работающих песочниц; неизвестно — undefined */
  runningCount: number | undefined
  /** Число остановленных песочниц; неизвестно — undefined */
  stoppedCount: number | undefined
  /** Сброс подтверждён: родитель подаёт операцию и закрывает мастер */
  onSubmit: (body: ResetBody) => void
}

function sshState(health: EnvironmentHealth): string | null {
  const check = health.checks.find((item) => item.id === 'ssh')
  if (check === undefined) return null
  return check.detail.code === SSH_OK_CODE ? 'ok' : 'bad'
}

/** Строка перечня «что пропадёт» — как в диалоге подтверждения (12.4) */
function LostItem({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-baseline gap-2 text-md">
      <CircleX
        aria-hidden
        className="size-4 flex-none translate-y-0.5 text-danger"
      />
      <span>{children}</span>
    </li>
  )
}

/** Строка чек-листа восстановления */
function RecoverItem({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-baseline gap-2 text-md">
      <CircleCheck
        aria-hidden
        className="size-4 flex-none translate-y-0.5 text-success"
      />
      <span>{children}</span>
    </li>
  )
}

export function ResetWizard({
  open,
  onClose,
  health,
  runningCount,
  stoppedCount,
  onSubmit,
}: ResetWizardProps) {
  const { t } = useTranslation('diagnostics')
  const [step, setStep] = useState<1 | 2>(1)
  const [preserveSecrets, setPreserveSecrets] = useState(false)
  const [word, setWord] = useState('')

  // Закрытие возвращает мастер к исходному состоянию: следующее открытие
  // начинается с первого шага с чистыми полями (как в ConfirmDialog)
  const close = () => {
    setStep(1)
    setPreserveSecrets(false)
    setWord('')
    onClose()
  }

  // Число сохранённых ключей — из существующего запроса списка ключей
  const secrets = useQuery({
    queryKey: ['environment', 'secrets', ''],
    queryFn: () => api.listSecrets(),
    enabled: open,
    retry: 0,
  })
  const secretsCount =
    secrets.data === undefined
      ? undefined
      : secrets.data.service.length + secrets.data.custom.length

  const confirmWord = t('maintenance.reset.confirmWord')
  const wordMatches =
    word.trim().toLowerCase() === confirmWord.trim().toLowerCase()

  const sandboxesKnown =
    runningCount !== undefined && stoppedCount !== undefined
  const ssh = sshState(health)

  const consequences: ReactNode[] = []
  if (!sandboxesKnown || (runningCount === 0 && stoppedCount === 0)) {
    consequences.push(t('maintenance.reset.consequenceSandboxesUnknown'))
  } else {
    if (runningCount > 0) {
      consequences.push(
        t('maintenance.reset.consequenceRunning', { count: runningCount }),
      )
    }
    if (stoppedCount > 0) {
      consequences.push(
        t('maintenance.reset.consequenceStopped', { count: stoppedCount }),
      )
    }
  }
  if (!preserveSecrets) {
    if (secretsCount === undefined) {
      consequences.push(t('maintenance.reset.consequenceSecretsUnknown'))
    } else {
      consequences.push(
        t('maintenance.reset.consequenceSecrets', { count: secretsCount }),
      )
    }
  }
  consequences.push(t('maintenance.reset.consequencePolicy'))
  consequences.push(t('maintenance.reset.consequenceAuth'))
  consequences.push(t('maintenance.reset.consequenceBuilder'))
  consequences.push(
    t('maintenance.reset.consequenceSsh', {
      state:
        ssh === 'ok'
          ? t('health.detail.ssh_ok')
          : ssh === 'bad'
            ? t('health.detail.ssh_bad')
            : t('maintenance.reset.sshUnknown'),
    }),
  )

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('maintenance.reset.wizardTitle')}
      size="md"
      onPrimary={() => {
        if (step === 1) {
          setStep(2)
          return
        }
        if (wordMatches) onSubmit({ preserveSecrets })
      }}
      footer={
        step === 1 ? (
          <>
            <Button variant="secondary" onClick={close}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="destructive" onClick={() => setStep(2)}>
              {t('maintenance.reset.next')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep(1)}>
              {t('maintenance.reset.back')}
            </Button>
            <Button
              variant="destructive"
              disabled={!wordMatches}
              onClick={() => onSubmit({ preserveSecrets })}
            >
              {t('maintenance.reset.confirmLabel')}
            </Button>
          </>
        )
      }
    >
      {step === 1 ? (
        <div className="flex flex-col gap-4" data-testid="reset-step-1">
          <p className="m-0 text-md">{t('maintenance.reset.step1Text')}</p>
          <div className="flex flex-col gap-1">
            <p className="font-medium text-fg">
              {t('maintenance.reset.step1Title')}
            </p>
            <ul className="flex list-none flex-col gap-1 p-0">
              {consequences.map((item, index) => (
                <LostItem key={index}>{item}</LostItem>
              ))}
            </ul>
            {preserveSecrets ? (
              <p className="m-0 text-md text-success" role="status">
                {t('maintenance.reset.keepSecrets')}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1">
            <Switch
              label={t('maintenance.reset.preserveSecrets')}
              checked={preserveSecrets}
              onCheckedChange={setPreserveSecrets}
            />
            <p className="sbx-muted m-0 text-sm">
              {t('maintenance.reset.preserveSecretsHint')}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Link
              to="/distribution/tars"
              className="text-md underline underline-offset-2 hover:text-fg-muted"
            >
              {t('maintenance.reset.saveTemplates')}
            </Link>
            <p className="sbx-muted m-0 text-sm">
              {t('maintenance.reset.saveTemplatesHint')}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="font-medium text-fg">
              {t('maintenance.reset.recoveryTitle')}
            </p>
            <ul className="flex list-none flex-col gap-1 p-0">
              <RecoverItem>{t('maintenance.reset.recoveryLogin')}</RecoverItem>
              <RecoverItem>{t('maintenance.reset.recoveryPolicy')}</RecoverItem>
              <RecoverItem>
                {t('maintenance.reset.recoveryTelemetry')}
              </RecoverItem>
              <RecoverItem>{t('maintenance.reset.recoverySsh')}</RecoverItem>
            </ul>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4" data-testid="reset-step-2">
          <p className="m-0 text-md">{t('maintenance.reset.step2Title')}</p>
          {preserveSecrets ? (
            <p className="m-0 text-md text-success" role="status">
              {t('maintenance.reset.keepSecrets')}
            </p>
          ) : null}
          <Field
            label={t('maintenance.reset.confirmWordLabel', {
              word: confirmWord,
            })}
            hint={t('maintenance.reset.confirmWordHint')}
            className="max-w-[420px]"
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              value={word}
              onChange={(event) => setWord(event.target.value)}
              data-testid="reset-confirm-input"
            />
          </Field>
        </div>
      )}
    </Dialog>
  )
}
