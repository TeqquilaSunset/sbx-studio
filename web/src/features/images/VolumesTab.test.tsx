// Тесты вкладки «Тома» редактора образа и блока томов мастера (T-3.7.5):
// добавление, изменение и удаление строк, подсветка строки по details
// сохранения, сохранение документа из редактора и мастера.

import { useMemo, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import type { ErrorDetail } from '@/shared/api/contracts'
import { mockReadImage, resetMockLibrary } from '@/shared/api/mock/world'
import { ImageEditor } from './ImageEditor'
import { ImageWizard } from './ImageWizard'
import { emptyImageDocument, type ImageVolumeDocument } from './model'
import { volumeIssuesByRow } from './volumes-model'
import { VolumesBlock, VolumesTab } from './VolumesTab'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

function harness(initial: ImageVolumeDocument[] = []) {
  function Harness() {
    const [volumes, setVolumes] = useState<ImageVolumeDocument[]>(initial)
    const draft = useMemo(
      () => ({ ...emptyImageDocument('Тома'), volumes }),
      [volumes],
    )
    return (
      <>
        <VolumesTab
          draft={draft}
          patch={(changes) => {
            if (changes.volumes !== undefined) setVolumes(changes.volumes)
          }}
        />
        <pre data-testid="volumes">{JSON.stringify(volumes)}</pre>
      </>
    )
  }
  return <Harness />
}

const volumesOf = () =>
  JSON.parse(
    screen.getByTestId('volumes').textContent ?? '[]',
  ) as ImageVolumeDocument[]

beforeEach(() => {
  resetMockLibrary()
})

describe('volumeIssuesByRow', () => {
  it('понимает ключи volumes[0].path, volumes.1.size и отбрасывает чужие', () => {
    const issues: ErrorDetail[] = [
      {
        key: 'volumes[0].path',
        code: 'volume.path_invalid',
        params: { value: 'x' },
      },
      {
        key: 'volumes.1.size',
        code: 'volume.size_invalid',
        params: { value: 'big' },
      },
      { key: 'title', code: 'schema.field_required', params: {} },
    ]
    const rows = volumeIssuesByRow(issues)
    expect([...rows.keys()].sort()).toEqual([0, 1])
    expect(rows.get(0)?.get('path')?.code).toBe('volume.path_invalid')
    expect(rows.get(1)?.get('size')?.code).toBe('volume.size_invalid')
  })
})

describe('VolumesTab', () => {
  it('добавляет, изменяет и удаляет строки тома', async () => {
    const user = userEvent.setup()
    render(harness())

    expect(screen.getByText(/Томов пока нет — добавьте/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Новый том' }))

    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '2g')
    await user.type(screen.getByLabelText('Права тома 1'), '0755')
    await user.click(screen.getByLabelText('В памяти (tmpfs), том 1'))
    expect(volumesOf()).toEqual([
      {
        path: '/home/agent/data',
        size: '2g',
        mode: '0755',
        tmpfs: true,
      },
    ])

    await user.clear(screen.getByLabelText('Размер тома 1'))
    expect(volumesOf()[0]?.size).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Удалить том 1' }))
    expect(volumesOf()).toEqual([])
    expect(screen.getByText(/Томов пока нет — добавьте/)).toBeInTheDocument()
  })

  it('подсвечивает строку и показывает ошибки проверки из details', () => {
    const volumes: ImageVolumeDocument[] = [
      { path: '/srv/data', size: '1g', mode: '0755', tmpfs: false },
      { path: 'relative', size: 'big', mode: '8888', tmpfs: false },
    ]
    const issues: ErrorDetail[] = [
      {
        key: 'volumes[1].path',
        code: 'volume.path_invalid',
        params: { value: 'relative' },
      },
      {
        key: 'volumes[1].size',
        code: 'volume.size_invalid',
        params: { value: 'big' },
      },
      {
        key: 'volumes[1].mode',
        code: 'volume.mode_invalid',
        params: { value: '8888' },
      },
    ]
    render(
      <VolumesBlock
        volumes={volumes}
        onChange={() => {}}
        serverIssues={issues}
      />,
    )

    const badRow = screen.getByLabelText('Путь тома 2').closest('tr')
    expect(badRow?.className).toContain('bg-danger-bg')
    expect(
      screen.getByLabelText('Путь тома 1').closest('tr')?.className,
    ).not.toContain('bg-danger-bg')
    expect(
      screen.getByText(/Путь тома «relative» недопустим/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Размер тома «big» недопустим/)).toBeInTheDocument()
    expect(
      screen.getByText(/Права тома «8888» недопустимы/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Путь тома 2')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })
})

describe('ImageEditor — вкладка «Тома»', () => {
  it('открывает вкладку, добавляет том и сохраняет его в документ', async () => {
    const user = userEvent.setup()
    renderWithClient(<ImageEditor id="dotnet10" onBack={() => {}} />)
    await screen.findByLabelText('Название')

    await user.click(screen.getByRole('tab', { name: 'Тома' }))
    await user.click(screen.getByRole('button', { name: 'Новый том' }))
    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '2g')
    await user.type(screen.getByLabelText('Права тома 1'), '0755')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      const saved = mockReadImage('dotnet10').document as unknown as {
        volumes: ImageVolumeDocument[]
      }
      expect(saved.volumes).toEqual([
        {
          path: '/home/agent/data',
          size: '2g',
          mode: '0755',
          tmpfs: false,
        },
      ])
    })
  })
})

describe('ImageWizard — блок томов', () => {
  it('создаёт образ с объявленным томом', async () => {
    const user = userEvent.setup()
    let created = ''
    renderWithClient(
      <ImageWizard
        onClose={() => {}}
        onCreated={(id) => {
          created = id
        }}
      />,
    )
    await screen.findByRole('heading', { name: 'Мастер создания образа' })
    await user.type(screen.getByLabelText('Имя файла'), 'wizard-volumes')
    await user.type(screen.getByLabelText('Название'), 'Образ с томом')
    const version = screen.getByLabelText('Версия')
    await user.clear(version)
    await user.type(version, '1.0.0')
    await user.click(screen.getByRole('button', { name: 'Новый том' }))
    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '1g')
    const create = screen.getByRole('button', { name: /^Создать$/ })
    await waitFor(() => expect(create).toBeEnabled())
    await user.click(create)

    await waitFor(() => expect(created).toBe('wizard-volumes'))
    const saved = mockReadImage('wizard-volumes').document as unknown as {
      volumes: ImageVolumeDocument[]
    }
    expect(saved.volumes).toEqual([
      { path: '/home/agent/data', size: '1g', mode: null, tmpfs: false },
    ])
    // Блок томов виден в мастере
    expect(document.body.textContent).toContain('Необязательно')
  })
})
