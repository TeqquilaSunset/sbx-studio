// Сквозные сценарии провайдеров на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка держит провайдеров в памяти, сохраняет документ с
// проверкой и проигрывает переключение провайдера песочницы шагами операции.
// Тесты идут без настоящего ядра.

import { expect, test, type Page } from '@playwright/test'

import { openNavGroup } from './nav-groups'
import { createSandboxViaProfile } from './sandbox-via-profile'

test.use({ locale: 'ru-RU' })

// Обязательные поля: к подписи добавлено слово для диктора, звёздочка скрыта
const NAME_LABEL = /^Имя провайдера\s*\*?\s*(?:обязательно)?$/
const TITLE_LABEL = /^Название\s*\*?\s*(?:обязательно)?$/
const ENDPOINT_LABEL = /^Адрес\s*\*?\s*(?:обязательно)?$/

function formActionBar(page: Page) {
  return page.getByRole('region', { name: 'Действия формы' })
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Провайдеры — заглушка', () => {
  test('список, предзаполнение ключа, создание и правка провайдера', async ({
    page,
  }) => {
    await page.goto('/environment/providers')
    await expect(
      page.getByRole('heading', { name: 'Провайдеры', level: 1 }),
    ).toBeVisible()

    const cloud = page.locator('[data-provider="demo-cloud"]')
    await expect(cloud).toBeVisible()
    await expect(cloud).toContainText('Демо-облако')
    await expect(cloud).toContainText('https://api.demo-cloud.test/v1')
    await expect(cloud).toContainText('ключ не записан: DEMO_CLOUD_API_KEY')
    await expect(cloud).toContainText('demo-fast')
    await expect(cloud).toContainText('моделей: 2')
    await expect(cloud).toContainText('demo-ca')
    await expect(
      cloud.getByRole('link', { name: 'Образ demo-provider-cert' }),
    ).toBeVisible()
    const localCard = page.locator('[data-provider="demo-local"]')
    await expect(localCard).toContainText('на этой машине')
    await expect(localCard).toContainText('ключ не требуется')

    // «Добавить ключ» ведёт на страницу ключей с host и env и заполняет форму
    await cloud.getByRole('link', { name: 'Добавить ключ' }).click()
    await expect(page).toHaveURL(
      /\/environment\/keys\?host=api\.demo-cloud\.test&env=DEMO_CLOUD_API_KEY/,
    )
    await expect(
      page.getByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeVisible()
    await expect(page.getByLabel('Хосты')).toHaveValue('api.demo-cloud.test')
    await expect(page.getByLabel('Имя переменной')).toHaveValue(
      'DEMO_CLOUD_API_KEY',
    )

    // Создание провайдера
    await page.goto('/environment/providers')
    await page.getByRole('link', { name: 'Создать провайдера' }).click()
    await expect(
      page.getByRole('heading', { name: 'Новый провайдер' }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Поля провайдера относятся к образу: изменения действуют после сохранения и пересборки образа, в котором провайдер указан.',
      ),
    ).toBeVisible()
    const levels = page.getByTestId('provider-levels')
    await expect(levels.locator('summary')).toHaveText(
      'Уровни применения: образ → песочница → сеанс',
    )
    await expect(levels).not.toHaveAttribute('open', '')
    await page.getByRole('textbox', { name: NAME_LABEL }).fill('e2e-provider')
    await page.getByRole('textbox', { name: TITLE_LABEL }).fill('E2E Провайдер')
    await page
      .getByRole('textbox', { name: ENDPOINT_LABEL })
      .fill('https://api.e2e.test/v1')
    await page.getByRole('checkbox', { name: /opencode/ }).check()
    await page.getByRole('button', { name: 'Добавить службу хоста' }).click()
    await page.getByLabel('Служба хоста, строка 1').fill('localhost:11434')
    await page.getByRole('checkbox', { name: 'demo-ca' }).check()
    await page.getByRole('button', { name: 'Добавить модель' }).click()
    await page.getByLabel('Идентификатор модели, строка 1').fill('e2e-model')
    await page.getByLabel('Название модели, строка 1').fill('E2E Model')
    await page.getByLabel('Контекст модели, строка 1').fill('8192')
    await page.getByLabel('Выход модели, строка 1').fill('2048')
    await page
      .getByLabel('Модель по умолчанию', { exact: true })
      .selectOption('e2e-model')
    await page.getByLabel('Название для агента').fill('E2E')
    await page.getByLabel('Пакет SDK (npm)').fill('@e2e/provider')
    await formActionBar(page).getByRole('button', { name: 'Сохранить' }).click()

    await expect(page).toHaveURL(/\/environment\/providers$/, {
      timeout: 10_000,
    })
    const created = page.locator('[data-provider="e2e-provider"]')
    await expect(created).toBeVisible()
    await expect(created).toContainText('E2E Провайдер')
    await expect(created).toContainText('https://api.e2e.test/v1')
    await expect(created).toContainText('e2e-model')
    await expect(created).toContainText('моделей: 1')
    await expect(created).toContainText('demo-ca')

    // Правка провайдера
    await created.getByRole('link', { name: 'Изменить' }).click()
    await expect(page).toHaveURL(/\/environment\/providers\/e2e-provider$/)
    await expect(
      page.getByRole('heading', { name: 'Провайдер: E2E Провайдер' }),
    ).toBeVisible()
    await page
      .getByRole('textbox', { name: TITLE_LABEL })
      .fill('E2E Провайдер 2')
    await formActionBar(page).getByRole('button', { name: 'Сохранить' }).click()
    await expect(page.getByText('Провайдер сохранён')).toBeVisible({
      timeout: 10_000,
    })
    await page.getByRole('link', { name: 'Назад' }).click()
    await expect(page).toHaveURL(/\/environment\/providers$/)
    await expect(page.locator('[data-provider="e2e-provider"]')).toContainText(
      'E2E Провайдер 2',
    )
  })

  test('вкладка песочницы: предупреждение о ключе, переключение и возврат', async ({
    page,
  }) => {
    // Провайдер без ключа, чтобы переключение на него прошло успешно
    await page.goto('/environment/providers/new')
    await page.getByRole('textbox', { name: NAME_LABEL }).fill('e2e-no-key')
    await page.getByRole('textbox', { name: TITLE_LABEL }).fill('E2E без ключа')
    await page
      .getByRole('textbox', { name: ENDPOINT_LABEL })
      .fill('https://api.nokey.test/v1')
    await page.getByRole('button', { name: 'Добавить модель' }).click()
    await page.getByLabel('Идентификатор модели, строка 1').fill('no-key-model')
    await page
      .getByLabel('Модель по умолчанию', { exact: true })
      .selectOption('no-key-model')
    await formActionBar(page).getByRole('button', { name: 'Сохранить' }).click()
    await expect(page.locator('[data-provider="e2e-no-key"]')).toBeVisible({
      timeout: 10_000,
    })

    // Работающая песочница с агентом opencode: профиль запуска создаёт её
    // запуском (мастер удалён, D-31); переход внутри приложения, чтобы
    // провайдеры в памяти заглушки сохранились
    await createSandboxViaProfile(page, 'e2e-provider-sandbox')

    // Строка списка открывает карточку запущенной песочницы
    await openNavGroup(page, 'Песочницы')
    await page.getByRole('link', { name: 'Созданные' }).click()
    const table = page.getByTestId('sandboxes-list')
    await expect(
      table.locator('[data-sandbox-name="e2e-provider-sandbox"]'),
    ).toBeVisible()
    await table
      .locator('[data-sandbox-name="e2e-provider-sandbox"]')
      .getByRole('link', { name: 'e2e-provider-sandbox', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'Песочница: e2e-provider-sandbox' }),
    ).toBeVisible()

    await page.getByRole('tab', { name: 'Провайдер' }).click()
    const panel = page.getByRole('tabpanel', { name: 'Провайдер' })
    await expect(
      panel.getByRole('heading', { name: 'Провайдер', level: 2 }),
    ).toBeVisible()
    const candidateSelect = panel.getByLabel('Провайдер', { exact: true })
    await expect(candidateSelect).toBeVisible()
    await expect(
      candidateSelect.locator('option', { hasText: 'e2e-no-key' }),
    ).toHaveCount(1)

    // Выбор провайдера с ключом показывает предупреждение
    await candidateSelect.selectOption('demo-cloud')
    await expect(
      panel.getByText(/Провайдер «demo-cloud» требует ключ в переменной/),
    ).toBeVisible()
    await candidateSelect.selectOption('e2e-no-key')
    await expect(
      panel.getByText(/Провайдер «demo-cloud» требует ключ/),
    ).toHaveCount(0)

    // Смена провайдера — второй класс опасности: сначала подтверждение
    await panel.getByRole('button', { name: 'Переключить' }).click()
    const confirmSwitch = page.getByRole('dialog', {
      name: 'Сменить провайдера песочницы e2e-provider-sandbox?',
    })
    await expect(
      confirmSwitch.getByText(
        'Активным станет провайдер «e2e-no-key»: агент при следующих запросах обратится к нему. Образ не пересобирается, сервер не перезапускается.',
      ),
    ).toBeVisible()
    await confirmSwitch.getByRole('button', { name: 'Переключить' }).click()
    await expect(
      panel.getByText(
        'Провайдер e2e-no-key активен в песочнице e2e-provider-sandbox — пересборка не потребовалась.',
      ),
    ).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('dl dd').first()).toHaveText('e2e-no-key')

    await page
      .getByRole('button', { name: 'Вернуть провайдера образа' })
      .click()
    const confirmRevert = page.getByRole('dialog', {
      name: 'Сменить провайдера песочницы e2e-provider-sandbox?',
    })
    // У образа этой песочницы провайдера нет — диалог говорит, что конфигурация будет снята
    await expect(
      confirmRevert.getByText(
        'У образа нет провайдера: файл конфигурации агента будет снят, агент при следующих запросах останется без провайдера.',
      ),
    ).toBeVisible()
    await confirmRevert
      .getByRole('button', { name: 'Вернуть провайдера образа' })
      .click()
    await expect(
      panel.getByText(
        'В песочнице e2e-provider-sandbox восстановлен провайдер образа.',
      ),
    ).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('dl dd').first()).toHaveText('нет')
  })
})
