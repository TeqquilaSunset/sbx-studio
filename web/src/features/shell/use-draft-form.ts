// Хук экранной формы с черновиком (T-3.12.18/20): значения, признак
// несохранённых изменений и запись в хранилище черновиков текущей библиотеки.
// Состояние формы — в реестре каркаса; при уходе вкладки с несохранёнными
// изменениями предупреждает beforeunload.

import { useCallback, useEffect, useState } from 'react'

import { useLibraries } from '@/shared/api/queries'
import {
  hasDraft,
  readDraft,
  removeDraft,
  stableStringify,
  useDraftKeys,
  writeDraft,
} from '@/shared/lib/draft-store'

import { clearFormState, setFormState } from './form-state'

export interface DraftFormOptions<T extends object> {
  /** Имя формы в реестре: 'image-new', 'image-edit', 'profile', 'provider', 'network-group' */
  formKey: string
  /** 'new' или идентификатор документа */
  draftKey: string
  /** Сохранённый документ; null — новая запись */
  saved: T | null
  /** Значения новой записи (и запасные, пока saved не прочитан) */
  initial: T
  /** Поля-секреты (ключи, пароли): в черновик не пишутся */
  secrets?: readonly (keyof T & string)[]
  /** Сохранённый документ прочитан; false — хук не читает и не пишет черновик. По умолчанию true */
  ready?: boolean
}

export interface DraftForm<T> {
  value: T
  set(next: Partial<T> | ((prev: T) => T)): void
  /** Текущие значения отличаются от сохранённого документа (или от initial для новой записи) */
  dirty: boolean
  saving: boolean
  setSaving(saving: boolean): void
  /** После успешного сохранения: запомнить `next` как сохранённый документ,
   *  поставить его в `value`, удалить черновик */
  markSaved(next: T): void
  /** Отбросить правки и черновик: вернуть сохранённый документ */
  discard(): void
}

interface FormModel<T extends object> {
  /** Область, форма и документ: при их смене состояние пересоздаётся */
  identity: string
  value: T
  /** Последний сохранённый документ (для новой записи — initial) */
  base: T
  /** Подпись пропа saved, по которой база сверяется с документом родителя */
  savedSignature: string
  saving: boolean
}

function omitSecrets<T extends object>(
  value: T,
  secrets?: readonly (keyof T & string)[],
): Partial<T> {
  const copy: Record<string, unknown> = {
    ...(value as Record<string, unknown>),
  }
  if (secrets) {
    for (const secret of secrets) {
      delete copy[secret]
    }
  }
  return copy as Partial<T>
}

function createModel<T extends object>(args: {
  identity: string
  scope: string
  storageKey: string
  ready: boolean
  saved: T | null
  initial: T
}): FormModel<T> {
  const { identity, scope, storageKey, ready, saved, initial } = args
  const base = saved ?? initial
  let value = base
  if (scope !== '' && ready) {
    const draft = readDraft<Partial<T>>(scope, storageKey)
    if (draft !== null) {
      value = { ...base, ...draft } as T
    }
  }
  return {
    identity,
    value,
    base,
    savedSignature: stableStringify(saved),
    saving: false,
  }
}

/** Идентификатор текущей библиотеки — область черновиков форм и баннеров правок */
export function useDraftScope(): string {
  const libraries = useLibraries()
  const current = libraries.data?.find((library) => library.isCurrent)
  return current?.id ?? ''
}

export function useDraftForm<T extends object>(
  options: DraftFormOptions<T>,
): DraftForm<T> {
  const { formKey, draftKey, saved, initial, secrets } = options
  const ready = options.ready ?? true
  const scope = useDraftScope()
  const storageKey = `${formKey}:${draftKey}`
  const identity = `${scope}\u0000${formKey}\u0000${draftKey}\u0000${ready ? '1' : '0'}`
  const savedSignature = stableStringify(saved)

  const [modelState, setModelState] = useState<FormModel<T>>(() =>
    createModel({ identity, scope, storageKey, ready, saved, initial }),
  )

  let model = modelState
  if (model.identity !== identity) {
    model = createModel({ identity, scope, storageKey, ready, saved, initial })
    // Библиотека стала известна уже после начала правки (список библиотек
    // прочитан с опозданием): правки, сделанные до этого, не теряются —
    // если в хранилище нет черновика этой формы и менялась только область
    const [oldScope, oldForm, oldDocument, oldReady] =
      modelState.identity.split('\u0000')
    const oldDirty =
      stableStringify(omitSecrets(modelState.value, secrets)) !==
      stableStringify(omitSecrets(modelState.base, secrets))
    const fresh = model.value === model.base
    if (
      oldScope === '' &&
      scope !== '' &&
      oldForm === formKey &&
      oldDocument === draftKey &&
      oldReady === '1' &&
      ready &&
      oldDirty &&
      fresh
    ) {
      model = { ...model, value: modelState.value }
    }
    setModelState(model)
  }

  let currentSerialized = stableStringify(omitSecrets(model.value, secrets))
  let baseSerialized = stableStringify(omitSecrets(model.base, secrets))
  // Документ родителя изменился (перечитан или пришёл после сохранения):
  // принимаем его, только когда форма чиста и черновика нет — иначе не
  // затираем правки пользователя
  if (
    model.savedSignature !== savedSignature &&
    currentSerialized === baseSerialized
  ) {
    const noDraft = scope === '' || !hasDraft(scope, storageKey)
    if (noDraft) {
      const nextBase = saved ?? initial
      model = { ...model, value: nextBase, base: nextBase, savedSignature }
      setModelState(model)
      baseSerialized = stableStringify(omitSecrets(nextBase, secrets))
      currentSerialized = baseSerialized
    }
  }
  // Правка только в поле-секрете — тоже несохранённое изменение: в черновик
  // секрет не попадает, но форма не должна считаться чистой
  const secretsDirty =
    secrets?.some((key) => model.value[key] !== model.base[key]) === true
  const dirty = currentSerialized !== baseSerialized || secretsDirty

  const set = useCallback((next: Partial<T> | ((prev: T) => T)) => {
    setModelState((previous) => {
      const value =
        typeof next === 'function'
          ? (next as (prev: T) => T)(previous.value)
          : { ...previous.value, ...next }
      return { ...previous, value }
    })
  }, [])

  const setSaving = useCallback((saving: boolean) => {
    setModelState((previous) =>
      previous.saving === saving ? previous : { ...previous, saving },
    )
  }, [])

  const markSaved = useCallback(
    (next: T) => {
      setModelState((previous) => ({
        ...previous,
        value: next,
        base: next,
      }))
      if (scope !== '') {
        removeDraft(scope, storageKey)
      }
    },
    [scope, storageKey],
  )

  const discard = useCallback(() => {
    if (scope !== '') {
      removeDraft(scope, storageKey)
    }
    setModelState((previous) => ({ ...previous, value: previous.base }))
  }, [scope, storageKey])

  const saving = model.saving

  useEffect(() => {
    setFormState(formKey, { dirty, saving })
  }, [formKey, dirty, saving])

  useEffect(() => {
    return () => {
      clearFormState(formKey)
    }
  }, [formKey])

  // Запись черновика зависит от сериализованной строки, а не от объекта:
  // перерисовка без правки не даёт лишних записей и циклов
  useEffect(() => {
    if (!ready || scope === '') return
    if (!dirty) {
      removeDraft(scope, storageKey)
      return
    }
    writeDraft(scope, storageKey, JSON.parse(currentSerialized) as unknown)
  }, [ready, scope, storageKey, dirty, currentSerialized])

  useEffect(() => {
    if (!dirty) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [dirty])

  return {
    value: model.value,
    set,
    dirty,
    saving,
    setSaving,
    markSaved,
    discard,
  }
}

/** Есть ли черновик формы с таким ключом (для баннера «Есть незаконченный …») */
export function useDraftExists(formKey: string, draftKey = 'new'): boolean {
  const scope = useDraftScope()
  const keys = useDraftKeys(scope)
  return scope !== '' && keys.includes(`${formKey}:${draftKey}`)
}

/** Отбросить черновик формы в текущей библиотеке (явное «Отбросить» в списке) */
export function useDiscardDraft(): (
  formKey: string,
  draftKey?: string,
) => void {
  const scope = useDraftScope()
  return useCallback(
    (formKey: string, draftKey = 'new') => {
      if (scope !== '') removeDraft(scope, `${formKey}:${draftKey}`)
    },
    [scope],
  )
}
