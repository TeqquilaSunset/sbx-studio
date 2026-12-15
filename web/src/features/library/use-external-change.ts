// Обнаружение внешнего изменения файла при открытой форме (FR-LIB-06,
// 10.7.5): событие library.changed перечитывает документ запросом; свежий
// хеш сравнивается с хешем версии, из которой загружена форма. Чистая форма
// обновляется тихо; с несохранёнными правками правки не трогаются — форма
// показывает баннер с различиями и перезагрузкой.

import { useEffect, useRef, useState } from 'react'

import type { SourceFile } from '@/shared/api/contracts'

/** Свежая версия файла, полученная при перечитывании */
export interface ExternalVersion<TDocument> {
  hash: string
  document: TDocument
  /** Исходник свежей версии; null — прочитать не удалось или хеш разошёлся */
  source: SourceFile | null
}

export interface UseExternalChangeOptions<TDocument> {
  /** Новый документ: файла ещё нет, внешнее изменение не применяется */
  isNew: boolean
  /** Хеш и документ из перечитывания запроса (меняются при library.changed) */
  currentHash: string | undefined
  currentDocument: TDocument | undefined
  /** Исходник, прочитанный вместе с документом */
  currentSource: SourceFile | null | undefined
  /** Есть ли несохранённые правки формы */
  dirty: boolean
  /** Тихо загрузить версию в форму (чистая форма, перезагрузка) */
  onLoadVersion: (version: ExternalVersion<TDocument>) => void
}

export interface UseExternalChangeResult<TDocument> {
  /** Внешнее изменение при несохранённых правках — показать баннер */
  external: ExternalVersion<TDocument> | null
  /** «Оставить мои правки»: баннер закрывается, версия не загружается */
  keepMine: () => void
  /** «Перезагрузить»: отказаться от правок, загрузить версию из файла */
  reload: () => void
  /** Форма сама загрузила версию (сохранение): синхронизировать хеш */
  markLoaded: (hash: string) => void
}

export function useExternalChange<TDocument>(
  options: UseExternalChangeOptions<TDocument>,
): UseExternalChangeResult<TDocument> {
  const [external, setExternal] = useState<ExternalVersion<TDocument> | null>(
    null,
  )
  const { currentHash, dirty } = options
  // Хеш версии, с которой форма уже работает (загружена или сохранена)
  const loadedHash = useRef(currentHash)
  // Свежие опции для обработчиков; перезапись эффекта — не во время рендера
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    if (latest.current.isNew || currentHash === undefined) {
      return
    }
    if (currentHash === loadedHash.current) {
      return
    }
    const { currentDocument, currentSource, onLoadVersion } = latest.current
    if (currentDocument === undefined) {
      return
    }
    // Исходник годится, только если это та же версия, что и документ
    const source =
      currentSource && currentSource.hash === currentHash ? currentSource : null
    if (dirty) {
      // Правки не трогаем: баннер с различиями и перезагрузкой
      setExternal({ hash: currentHash, document: currentDocument, source })
      return
    }
    // Чистая форма: тихо подгрузить свежую версию
    loadedHash.current = currentHash
    setExternal(null)
    onLoadVersion({ hash: currentHash, document: currentDocument, source })
  }, [currentHash, dirty])

  const keepMine = () => {
    if (!external) return
    loadedHash.current = external.hash
    setExternal(null)
  }

  const reload = () => {
    if (!external) return
    const version = external
    loadedHash.current = version.hash
    setExternal(null)
    latest.current.onLoadVersion(version)
  }

  const markLoaded = (hash: string) => {
    loadedHash.current = hash
    setExternal(null)
  }

  return { external, keepMine, reload, markLoaded }
}
