// Тесты уведомления при уходе с формы с несохранёнными изменениями
// (T-3.12.20): один раз за сеанс, закрытие кнопкой и по времени, сохранение
// перед уходом уведомления не показывает.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import type { LibraryOut } from '@/shared/api/contracts'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

import { clearFormState, getFormStates, setFormState } from './form-state'
import { DirtyLeftNotice } from './use-dirty-left-notice'
import { useDraftForm, type DraftForm } from './use-draft-form'

const LIBRARIES: LibraryOut[] = [
  {
    id: 'lib-main',
    name: 'Основная',
    path: 'C:/Users/demo/library',
    isCurrent: true,
  },
]

interface FormShape {
  title: string
}

interface FormRef {
  current: DraftForm<FormShape> | null
}

function DraftFormProbe({ formRef }: { formRef: FormRef }) {
  const form = useDraftForm<FormShape>({
    formKey: 'image-new',
    draftKey: 'new',
    saved: null,
    initial: { title: '' },
  })
  useEffect(() => {
    formRef.current = form
  })
  return <p>форма</p>
}

function Harness({
  showForm,
  formRef,
}: {
  showForm: boolean
  formRef: FormRef
}) {
  return (
    <>
      {showForm ? <DraftFormProbe formRef={formRef} /> : null}
      <DirtyLeftNotice />
    </>
  )
}

function renderHarness() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const formRef: FormRef = { current: null }
  const tree = (showForm: boolean) => (
    <QueryClientProvider client={client}>
      <Harness showForm={showForm} formRef={formRef} />
    </QueryClientProvider>
  )
  const view = render(tree(true))
  return {
    view,
    formRef,
    unmountForm: () => view.rerender(tree(false)),
    remountForm: () => view.rerender(tree(true)),
  }
}

async function editForm(formRef: FormRef): Promise<void> {
  act(() => {
    formRef.current?.set({ title: 'Правка' })
  })
  await waitFor(() =>
    expect(getFormStates().get('image-new')?.dirty).toBe(true),
  )
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  DirtyLeftNotice.__resetForTests()
  for (const key of [...getFormStates().keys()]) clearFormState(key)
  vi.spyOn(api, 'listLibraries').mockResolvedValue(LIBRARIES)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DirtyLeftNotice: уход с несохранённой формы', () => {
  it('показывает уведомление один раз за сеанс и закрывается кнопкой', async () => {
    const { view, formRef, unmountForm, remountForm } = renderHarness()
    await editForm(formRef)
    unmountForm()

    expect(
      await screen.findByText('Изменения не сохранены'),
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Черновик сохранён до конца сеанса вкладки — продолжить можно с того же места.',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByText('Изменения не сохранены')).toBeNull()

    // Ещё одна несохранённая форма и её уход: второго уведомления нет
    remountForm()
    await editForm(formRef)
    unmountForm()
    expect(screen.queryByText('Изменения не сохранены')).toBeNull()
    view.unmount()
  })

  it('уход с чистой формы уведомления не показывает', () => {
    const { view, unmountForm } = renderHarness()
    unmountForm()
    expect(screen.queryByText('Изменения не сохранены')).toBeNull()
    view.unmount()
  })

  it('сохранённая форма перед уходом уведомления не показывает', async () => {
    const { view, formRef, unmountForm } = renderHarness()
    await editForm(formRef)
    act(() => {
      formRef.current?.markSaved({ title: 'Сохранено' })
    })
    await waitFor(() =>
      expect(getFormStates().get('image-new')?.dirty).toBe(false),
    )
    unmountForm()
    expect(screen.queryByText('Изменения не сохранены')).toBeNull()
    view.unmount()
  })

  it('уведомление закрывается само через 8 секунд', () => {
    vi.useFakeTimers()
    try {
      render(<DirtyLeftNotice />)
      act(() => {
        setFormState('image-new', { dirty: true, saving: false })
        clearFormState('image-new')
      })
      expect(screen.getByText('Изменения не сохранены')).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(8000)
      })
      expect(screen.queryByText('Изменения не сохранены')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
