// Тесты реестра состояний экранных форм и хука формы с черновиком
// (T-3.12.18/20, FR-GEN-11): правки переживают перемонтирование, сохранение
// и отбрасывание, секреты не пишутся, реестр и beforeunload отражают
// состояние, черновик принадлежит текущей библиотеке.

import { act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import type { LibraryOut } from '@/shared/api/contracts'
import { useLibraries } from '@/shared/api/queries'
import {
  __resetDraftStorageForTests,
  draftStorageKey,
  hasDraft,
  readDraft,
  writeDraft,
} from '@/shared/lib/draft-store'

import {
  clearFormState,
  getFormStates,
  setFormState,
  subscribeDirtyLeft,
  useAnyDirtyForm,
  useFormStates,
} from './form-state'
import {
  useDraftExists,
  useDraftForm,
  type DraftFormOptions,
} from './use-draft-form'

interface FormValues {
  title: string
}

const INITIAL: FormValues = { title: '' }

function librariesWith(currentId: string): LibraryOut[] {
  return [
    {
      id: 'lib-main',
      name: 'Основная',
      path: 'C:/Users/demo/library',
      isCurrent: currentId === 'lib-main',
    },
    {
      id: 'lib-other',
      name: 'Другая',
      path: 'C:/Users/demo/other',
      isCurrent: currentId === 'lib-other',
    },
  ]
}

function makeClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

function renderForm<T extends object>(
  initialProps: DraftFormOptions<T>,
  client = makeClient(),
) {
  return renderHook(
    (props: DraftFormOptions<T>) => {
      const form = useDraftForm(props)
      const libraries = useLibraries()
      return { form, loaded: libraries.isSuccess }
    },
    { initialProps, wrapper: makeWrapper(client) },
  )
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  for (const key of [...getFormStates().keys()]) {
    clearFormState(key)
  }
  vi.spyOn(api, 'listLibraries').mockResolvedValue(librariesWith('lib-main'))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('form-state', () => {
  it('setFormState хранит состояние и заменяет карту только при изменении', () => {
    const empty = getFormStates()
    setFormState('image-new', { dirty: true, saving: false })
    expect(getFormStates().get('image-new')).toEqual({
      dirty: true,
      saving: false,
    })
    expect(getFormStates()).not.toBe(empty)

    const current = getFormStates()
    setFormState('image-new', { dirty: true, saving: false })
    expect(getFormStates()).toBe(current)
    expect(current.get('image-new')).toEqual({ dirty: true, saving: false })

    setFormState('image-new', { dirty: true, saving: true })
    expect(getFormStates()).not.toBe(current)
    expect(getFormStates().get('image-new')).toEqual({
      dirty: true,
      saving: true,
    })

    const saved = getFormStates()
    clearFormState('image-new')
    expect(getFormStates()).not.toBe(saved)
    expect(getFormStates().has('image-new')).toBe(false)
    const cleared = getFormStates()
    clearFormState('image-new')
    expect(getFormStates()).toBe(cleared)
  })

  it('useFormStates обновляется при изменении и очистке', () => {
    const { result } = renderHook(() => useFormStates())
    expect(result.current.size).toBe(0)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
    })
    expect(result.current.get('image-new')).toEqual({
      dirty: true,
      saving: false,
    })
    act(() => {
      clearFormState('image-new')
    })
    expect(result.current.has('image-new')).toBe(false)
  })

  it('subscribeDirtyLeft сообщает об уходе только несохранённой формы', () => {
    const left: string[] = []
    const unsubscribe = subscribeDirtyLeft((formKey) => left.push(formKey))
    try {
      setFormState('image-new', { dirty: false, saving: false })
      clearFormState('image-new')
      expect(left).toEqual([])

      // Уход чистой формы и повторная очистка события не дают
      clearFormState('image-new')
      expect(left).toEqual([])

      setFormState('image-new', { dirty: true, saving: false })
      clearFormState('image-new')
      expect(left).toEqual(['image-new'])

      // Сохранение идёт, но правки ещё не сохранены — событие есть
      setFormState('profile', { dirty: true, saving: true })
      clearFormState('profile')
      expect(left).toEqual(['image-new', 'profile'])

      // После отписки события не приходят
      unsubscribe()
      setFormState('provider', { dirty: true, saving: false })
      clearFormState('provider')
      expect(left).toEqual(['image-new', 'profile'])
    } finally {
      unsubscribe()
    }
  })

  it('useAnyDirtyForm — true, пока есть хотя бы одна несохранённая форма', () => {
    const { result } = renderHook(() => useAnyDirtyForm())
    expect(result.current).toBe(false)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
    })
    expect(result.current).toBe(true)
    act(() => {
      setFormState('image-new', { dirty: false, saving: true })
    })
    expect(result.current).toBe(false)
    act(() => {
      setFormState('image-new', { dirty: true, saving: false })
      setFormState('profile', { dirty: true, saving: false })
    })
    act(() => {
      clearFormState('image-new')
    })
    expect(result.current).toBe(true)
    act(() => {
      clearFormState('profile')
    })
    expect(result.current).toBe(false)
  })
})

describe('useDraftForm', () => {
  it('новая форма: правка делает её несохранённой, черновик переживает перемонтирование', async () => {
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.form.value).toEqual(INITIAL)
    expect(view.result.current.form.dirty).toBe(false)

    act(() => {
      view.result.current.form.set({ title: 'Мой образ' })
    })
    expect(view.result.current.form.value).toEqual({ title: 'Мой образ' })
    expect(view.result.current.form.dirty).toBe(true)
    expect(
      window.sessionStorage.getItem(
        draftStorageKey('lib-main', 'image-new:new'),
      ),
    ).toBe('{"title":"Мой образ"}')
    view.unmount()

    const remounted = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(remounted.result.current.loaded).toBe(true))
    await waitFor(() =>
      expect(remounted.result.current.form.value).toEqual({
        title: 'Мой образ',
      }),
    )
    expect(remounted.result.current.form.dirty).toBe(true)
    remounted.unmount()
  })

  it('set объединяет частичную правку с текущими значениями', async () => {
    const view = renderForm({
      formKey: 'profile',
      draftKey: 'new',
      saved: null,
      initial: { title: '', note: '' },
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ title: 'Профиль' })
    })
    expect(view.result.current.form.value).toEqual({
      title: 'Профиль',
      note: '',
    })
    act(() => {
      view.result.current.form.set((previous) => ({
        ...previous,
        note: 'Заметка',
      }))
    })
    expect(view.result.current.form.value).toEqual({
      title: 'Профиль',
      note: 'Заметка',
    })
  })

  it('markSaved запоминает документ, снимает признак и удаляет черновик', async () => {
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ title: 'Черновик' })
    })
    expect(view.result.current.form.dirty).toBe(true)
    expect(hasDraft('lib-main', 'image-new:new')).toBe(true)

    act(() => {
      view.result.current.form.markSaved({ title: 'Сохранённый' })
    })
    expect(view.result.current.form.value).toEqual({ title: 'Сохранённый' })
    expect(view.result.current.form.dirty).toBe(false)
    expect(hasDraft('lib-main', 'image-new:new')).toBe(false)
    expect(
      window.sessionStorage.getItem(
        draftStorageKey('lib-main', 'image-new:new'),
      ),
    ).toBeNull()
  })

  it('после markSaved новый проп saved не откатывает value на старый документ', async () => {
    const savedOld = { title: 'Старый' }
    const view = renderForm({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved: savedOld,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ title: 'Новое' })
    })
    act(() => {
      view.result.current.form.markSaved({ title: 'Новое' })
    })
    view.rerender({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved: savedOld,
      initial: INITIAL,
    })
    expect(view.result.current.form.value).toEqual({ title: 'Новое' })
    expect(view.result.current.form.dirty).toBe(false)

    view.rerender({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved: { title: 'Новое' },
      initial: INITIAL,
    })
    expect(view.result.current.form.value).toEqual({ title: 'Новое' })
    expect(view.result.current.form.dirty).toBe(false)
  })

  it('discard отбрасывает правки и черновик, возвращая значения по умолчанию', async () => {
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ title: 'Правка' })
    })
    expect(hasDraft('lib-main', 'image-new:new')).toBe(true)

    act(() => {
      view.result.current.form.discard()
    })
    expect(view.result.current.form.value).toEqual(INITIAL)
    expect(view.result.current.form.dirty).toBe(false)
    expect(hasDraft('lib-main', 'image-new:new')).toBe(false)
  })

  it('discard возвращает сохранённый документ', async () => {
    const saved = { title: 'Сохранённый' }
    const view = renderForm({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ title: 'Правка' })
    })
    act(() => {
      view.result.current.form.discard()
    })
    expect(view.result.current.form.value).toEqual(saved)
    expect(view.result.current.form.dirty).toBe(false)
  })

  it('поля из secrets не попадают в хранилище черновиков', async () => {
    const view = renderForm<{ name: string; apiKey: string }>({
      formKey: 'provider',
      draftKey: 'new',
      saved: null,
      initial: { name: '', apiKey: '' },
      secrets: ['apiKey'],
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    act(() => {
      view.result.current.form.set({ name: 'Провайдер', apiKey: 'секрет-123' })
    })
    expect(view.result.current.form.dirty).toBe(true)
    const stored = window.sessionStorage.getItem(
      draftStorageKey('lib-main', 'provider:new'),
    )
    expect(stored).toBe('{"name":"Провайдер"}')
    expect(stored).not.toContain('секрет-123')
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index) ?? ''
      const value = window.sessionStorage.getItem(key) ?? ''
      expect(key).not.toContain('секрет-123')
      expect(value).not.toContain('секрет-123')
    }
  })

  it('правка только в поле-секрете — несохранённое изменение', async () => {
    const view = renderForm<{ name: string; apiKey: string }>({
      formKey: 'provider',
      draftKey: 'new',
      saved: { name: 'Провайдер', apiKey: '' },
      initial: { name: 'Провайдер', apiKey: '' },
      secrets: ['apiKey'],
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.form.dirty).toBe(false)

    act(() => {
      view.result.current.form.set({ apiKey: 'секрет-456' })
    })
    expect(view.result.current.form.dirty).toBe(true)

    act(() => {
      view.result.current.form.discard()
    })
    expect(view.result.current.form.value.apiKey).toBe('')
    expect(view.result.current.form.dirty).toBe(false)
  })

  it('реестр показывает состояние формы, после размонтирования ключа нет', async () => {
    const client = makeClient()
    const view = renderHook(
      () => {
        const form = useDraftForm({
          formKey: 'image-new',
          draftKey: 'new',
          saved: null,
          initial: INITIAL,
        })
        const libraries = useLibraries()
        const states = useFormStates()
        return { form, loaded: libraries.isSuccess, states }
      },
      { wrapper: makeWrapper(client) },
    )
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.states.get('image-new')).toEqual({
      dirty: false,
      saving: false,
    })

    act(() => {
      view.result.current.form.set({ title: 'Правка' })
    })
    expect(view.result.current.form.dirty).toBe(true)
    await waitFor(() =>
      expect(view.result.current.states.get('image-new')).toEqual({
        dirty: true,
        saving: false,
      }),
    )

    act(() => {
      view.result.current.form.setSaving(true)
    })
    await waitFor(() =>
      expect(view.result.current.states.get('image-new')).toEqual({
        dirty: true,
        saving: true,
      }),
    )

    view.unmount()
    expect(getFormStates().has('image-new')).toBe(false)
  })

  it('beforeunload отменяется при несохранённых изменениях и пропускается в чистой форме', async () => {
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))

    const cleanEvent = new Event('beforeunload', { cancelable: true })
    fireEvent(window, cleanEvent)
    expect(cleanEvent.defaultPrevented).toBe(false)

    act(() => {
      view.result.current.form.set({ title: 'Правка' })
    })
    const dirtyEvent = new Event('beforeunload', { cancelable: true })
    fireEvent(window, dirtyEvent)
    expect(dirtyEvent.defaultPrevented).toBe(true)

    act(() => {
      view.result.current.form.discard()
    })
    const discardedEvent = new Event('beforeunload', { cancelable: true })
    fireEvent(window, discardedEvent)
    expect(discardedEvent.defaultPrevented).toBe(false)
  })

  it('useDraftExists показывает наличие черновика и пропадает после discard', async () => {
    const client = makeClient()
    const view = renderHook(
      () => {
        const form = useDraftForm({
          formKey: 'image-new',
          draftKey: 'new',
          saved: null,
          initial: INITIAL,
        })
        const libraries = useLibraries()
        const exists = useDraftExists('image-new')
        return { form, loaded: libraries.isSuccess, exists }
      },
      { wrapper: makeWrapper(client) },
    )
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.exists).toBe(false)

    act(() => {
      view.result.current.form.set({ title: 'Правка' })
    })
    await waitFor(() => expect(view.result.current.exists).toBe(true))

    act(() => {
      view.result.current.form.discard()
    })
    await waitFor(() => expect(view.result.current.exists).toBe(false))
  })

  it('черновик принадлежит текущей библиотеке и не читается в другой', async () => {
    writeDraft('lib-main', 'image-new:new', { title: 'Из основной' })
    vi.mocked(api.listLibraries).mockResolvedValue(librariesWith('lib-other'))
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.form.value).toEqual(INITIAL)
    expect(view.result.current.form.dirty).toBe(false)
    expect(readDraft('lib-main', 'image-new:new')).toEqual({
      title: 'Из основной',
    })
    expect(hasDraft('lib-other', 'image-new:new')).toBe(false)
  })

  it('библиотека стала известна после начала правки — правка не теряется', async () => {
    let resolveLibraries: (value: LibraryOut[]) => void = () => {}
    vi.mocked(api.listLibraries).mockReturnValue(
      new Promise<LibraryOut[]>((resolve) => {
        resolveLibraries = resolve
      }),
    )
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
    })
    // Список библиотек ещё читается: область неизвестна, черновик не пишется
    expect(view.result.current.loaded).toBe(false)
    act(() => {
      view.result.current.form.set({ title: 'Правка до ответа' })
    })
    expect(view.result.current.form.value.title).toBe('Правка до ответа')
    expect(window.sessionStorage.length).toBe(0)

    await act(async () => {
      resolveLibraries(librariesWith('lib-main'))
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))

    expect(view.result.current.form.value.title).toBe('Правка до ответа')
    expect(view.result.current.form.dirty).toBe(true)
    await waitFor(() =>
      expect(
        window.sessionStorage.getItem(
          draftStorageKey('lib-main', 'image-new:new'),
        ),
      ).toBe('{"title":"Правка до ответа"}'),
    )
  })

  it('ready: false — черновик не читается и не пишется', async () => {
    writeDraft('lib-main', 'image-new:new', { title: 'Из черновика' })
    const view = renderForm({
      formKey: 'image-new',
      draftKey: 'new',
      saved: null,
      initial: INITIAL,
      ready: false,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.form.value).toEqual(INITIAL)
    expect(view.result.current.form.dirty).toBe(false)

    act(() => {
      view.result.current.form.set({ title: 'Новая правка' })
    })
    expect(view.result.current.form.dirty).toBe(true)
    expect(readDraft('lib-main', 'image-new:new')).toEqual({
      title: 'Из черновика',
    })
  })

  it('после ready: true черновик подхватывается и дополняется документом', async () => {
    writeDraft('lib-main', 'image-edit:img-1', { title: 'Из черновика' })
    const saved = { title: 'Из документа', note: 'Заметка' }
    const view = renderForm({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved,
      initial: { title: '', note: '' },
      ready: false,
    })
    await waitFor(() => expect(view.result.current.loaded).toBe(true))
    expect(view.result.current.form.value).toEqual(saved)

    view.rerender({
      formKey: 'image-edit',
      draftKey: 'img-1',
      saved,
      initial: { title: '', note: '' },
      ready: true,
    })
    expect(view.result.current.form.value).toEqual({
      title: 'Из черновика',
      note: 'Заметка',
    })
    expect(view.result.current.form.dirty).toBe(true)
  })
})
