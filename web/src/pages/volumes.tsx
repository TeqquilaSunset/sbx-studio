// Экран «Тома» (SC-29, FR-VOL-01…03): маршрут /integrations/volumes;
// старый /environment/volumes перенаправляет (T-3.13.106).

import { VolumesSection } from '@/features/volumes/VolumesSection'

export function VolumesPage() {
  return <VolumesSection />
}
