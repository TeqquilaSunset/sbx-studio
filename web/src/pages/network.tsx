// Экран «Сеть» (T-1.8.2): список сетевых групп и редактор группы.
// Маршрут /network; список и редактор — состояния одного экрана.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { GroupEditor } from '@/features/network/GroupEditor'
import { GroupList } from '@/features/network/GroupList'
import { NewGroupDialog } from '@/features/network/NewGroupDialog'

export function NetworkPage() {
  const { t } = useTranslation('network')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [creating, setCreating] = useState(false)

  if (selectedId !== null) {
    return (
      <section aria-label={t('title')}>
        <GroupEditor
          id={selectedId}
          isNew={isNew}
          onBack={() => {
            setSelectedId(null)
            setIsNew(false)
          }}
        />
      </section>
    )
  }

  return (
    <section aria-label={t('title')}>
      <div className="mb-4 flex items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          {t('list.create')}
        </Button>
      </div>
      <p className="sbx-muted mt-0 mb-4 max-w-[65ch] text-md">
        {t('subtitle')}
      </p>
      <GroupList
        onOpen={(id) => setSelectedId(id)}
        onCreate={() => setCreating(true)}
      />
      <NewGroupDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false)
          setSelectedId(id)
          setIsNew(true)
        }}
      />
    </section>
  )
}
