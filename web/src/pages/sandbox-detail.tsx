// Экран карточки песочницы (SC-06, T-2.5.6): маршрут /sandboxes/$name.

import { useNavigate, useParams } from '@tanstack/react-router'

import { SandboxCard } from '@/features/sandboxes/SandboxCard'

export function SandboxDetailPage() {
  const { name } = useParams({ from: '/sandboxes/$name' })
  const navigate = useNavigate()
  return (
    <SandboxCard
      name={name}
      onRemoved={() => {
        void navigate({ to: '/sandboxes' })
      }}
    />
  )
}
