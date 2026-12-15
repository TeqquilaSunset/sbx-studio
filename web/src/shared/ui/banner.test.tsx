import { CircleAlert } from 'lucide-react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { Banner, BannerAction } from '@/shared/ui/banner'
import { ErrorCard } from '@/shared/ui/error-card'

describe('Banner', () => {
  it('роль status, нейтральная поверхность со значком', () => {
    render(
      <Banner
        icon={CircleAlert}
        title={ruUi.banner.title}
        description={ruUi.banner.description}
      />,
    )
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.getByText(ruUi.banner.title)).toBeInTheDocument()
    expect(screen.getByText(ruUi.banner.description)).toBeInTheDocument()
  })

  it('с действием', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <Banner
        title={ruUi.banner.title}
        action={
          <BannerAction onClick={onClick}>{ruUi.banner.action}</BannerAction>
        }
      />,
    )
    await user.click(screen.getByRole('button', { name: ruUi.banner.action }))
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('закрытие с подписью для диктора', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    render(<Banner title={ruUi.banner.title} onDismiss={onDismiss} />)
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.close }),
    )
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

describe('ErrorCard', () => {
  it('три части с заголовками: что случилось, почему, что сделать', () => {
    render(
      <ErrorCard
        title={ruUi.errorCard.title}
        what={ruUi.errorCard.whatText}
        why={ruUi.errorCard.whyText}
        whatToDo={ruUi.errorCard.whatToDoText}
        command={ruUi.errorCard.command}
        exitCode={1}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert).toBeInTheDocument()
    expect(screen.getByText(ruUi.errorCard.title)).toBeInTheDocument()
    expect(screen.getByText(ruUi.errorCard.what)).toBeInTheDocument()
    expect(screen.getByText(ruUi.errorCard.why)).toBeInTheDocument()
    expect(screen.getByText(ruUi.errorCard.whatToDo)).toBeInTheDocument()
  })

  it('команда и код выхода — моноширинно', () => {
    render(
      <ErrorCard
        title={ruUi.errorCard.title}
        what={ruUi.errorCard.whatText}
        command={ruUi.errorCard.command}
        exitCode={1}
      />,
    )
    expect(screen.getByText(ruUi.errorCard.command)).toHaveClass('font-mono')
    expect(screen.getByText(`код выхода: 1`)).toHaveClass('font-mono')
  })

  it('ссылка на журнал доступна и нажимается', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <ErrorCard
        title={ruUi.errorCard.title}
        what={ruUi.errorCard.whatText}
        logLink={{ label: ruCommon.actions.openLog, onClick }}
      />,
    )
    await user.click(
      screen.getByRole('button', { name: ruCommon.actions.openLog }),
    )
    expect(onClick).toHaveBeenCalledOnce()
  })
})
