import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import i18next from 'eslint-plugin-i18next'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'dist',
      'coverage',
      'playwright-report',
      'test-results',
      'blob-report',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-refresh/only-export-components': [
        'warn',
        {
          allowConstantExport: true,
          allowExportNames: [
            'buttonVariants',
            'useTheme',
            'useAccent',
            'useLanguage',
            'useFieldAria',
          ],
        },
      ],
    },
  },
  reactHooks.configs.flat['recommended-latest'],
  // Пользовательские строки только из словаря локализации (NFR-L10N-02)
  i18next.configs['flat/recommended'],
  {
    // Тестам строки допустимы: там проверяются сами тексты словаря
    files: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', 'src/test/**'],
    rules: {
      'i18next/no-literal-string': 'off',
    },
  },
  {
    // Файлы соседних исполнителей до их перехода на словари (T-1.7.5):
    // features, api-клиент и домашняя страница исключены из правила точечно
    files: ['src/features/**', 'src/shared/api/**', 'src/pages/home.tsx'],
    rules: {
      'i18next/no-literal-string': 'off',
    },
  },
  {
    // Конфиги, скрипты и e2e-тесты выполняются в Node
    files: ['*.config.{js,mjs,ts}', 'scripts/**/*.mjs', 'e2e/**/*.ts'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  prettier,
)
