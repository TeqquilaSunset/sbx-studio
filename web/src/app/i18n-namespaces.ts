// Регистрация пространств имён каркаса и операций в i18next.
// app/i18n.ts задаёт базовый словарь translation; здесь подключаются
// пространства shell и operations (ru и en) без правки инициализации.

import { i18n } from './i18n'

import enBuild from '@/locales/en/build.json'
import enCatalog from '@/locales/en/catalog.json'
import enCertificates from '@/locales/en/certificates.json'
import enCompany from '@/locales/en/company.json'
import enDiagnostics from '@/locales/en/diagnostics.json'
import enDistribution from '@/locales/en/distribution.json'
import enEnvironment from '@/locales/en/environment.json'
import enLogin from '@/locales/en/login.json'
import enMcp from '@/locales/en/mcp.json'
import enOperations from '@/locales/en/operations.json'
import enProviders from '@/locales/en/providers.json'
import enRuns from '@/locales/en/runs.json'
import enSandboxes from '@/locales/en/sandboxes.json'
import enShell from '@/locales/en/shell.json'
import enSkills from '@/locales/en/skills.json'
import enStores from '@/locales/en/stores.json'
import enVolumes from '@/locales/en/volumes.json'
import ruBuild from '@/locales/ru/build.json'
import ruCatalog from '@/locales/ru/catalog.json'
import ruCertificates from '@/locales/ru/certificates.json'
import ruCompany from '@/locales/ru/company.json'
import ruDiagnostics from '@/locales/ru/diagnostics.json'
import ruDistribution from '@/locales/ru/distribution.json'
import ruEnvironment from '@/locales/ru/environment.json'
import ruLogin from '@/locales/ru/login.json'
import ruMcp from '@/locales/ru/mcp.json'
import ruOperations from '@/locales/ru/operations.json'
import ruProviders from '@/locales/ru/providers.json'
import ruRuns from '@/locales/ru/runs.json'
import ruSandboxes from '@/locales/ru/sandboxes.json'
import ruShell from '@/locales/ru/shell.json'
import ruSkills from '@/locales/ru/skills.json'
import ruStores from '@/locales/ru/stores.json'
import ruVolumes from '@/locales/ru/volumes.json'

void i18n.addResourceBundle('ru', 'build', ruBuild, true, true)
void i18n.addResourceBundle('ru', 'catalog', ruCatalog, true, true)
void i18n.addResourceBundle('ru', 'shell', ruShell, true, true)
void i18n.addResourceBundle('ru', 'operations', ruOperations, true, true)
void i18n.addResourceBundle('ru', 'diagnostics', ruDiagnostics, true, true)
void i18n.addResourceBundle('ru', 'login', ruLogin, true, true)
void i18n.addResourceBundle('ru', 'distribution', ruDistribution, true, true)
void i18n.addResourceBundle('ru', 'sandboxes', ruSandboxes, true, true)
void i18n.addResourceBundle('ru', 'runs', ruRuns, true, true)
void i18n.addResourceBundle('ru', 'environment', ruEnvironment, true, true)
void i18n.addResourceBundle('ru', 'certificates', ruCertificates, true, true)
void i18n.addResourceBundle('ru', 'company', ruCompany, true, true)
void i18n.addResourceBundle('ru', 'providers', ruProviders, true, true)
void i18n.addResourceBundle('ru', 'skills', ruSkills, true, true)
void i18n.addResourceBundle('ru', 'mcp', ruMcp, true, true)
void i18n.addResourceBundle('ru', 'stores', ruStores, true, true)
void i18n.addResourceBundle('ru', 'volumes', ruVolumes, true, true)
void i18n.addResourceBundle('en', 'build', enBuild, true, true)
void i18n.addResourceBundle('en', 'catalog', enCatalog, true, true)
void i18n.addResourceBundle('en', 'shell', enShell, true, true)
void i18n.addResourceBundle('en', 'operations', enOperations, true, true)
void i18n.addResourceBundle('en', 'diagnostics', enDiagnostics, true, true)
void i18n.addResourceBundle('en', 'login', enLogin, true, true)
void i18n.addResourceBundle('en', 'distribution', enDistribution, true, true)
void i18n.addResourceBundle('en', 'sandboxes', enSandboxes, true, true)
void i18n.addResourceBundle('en', 'runs', enRuns, true, true)
void i18n.addResourceBundle('en', 'environment', enEnvironment, true, true)
void i18n.addResourceBundle('en', 'certificates', enCertificates, true, true)
void i18n.addResourceBundle('en', 'company', enCompany, true, true)
void i18n.addResourceBundle('en', 'providers', enProviders, true, true)
void i18n.addResourceBundle('en', 'skills', enSkills, true, true)
void i18n.addResourceBundle('en', 'mcp', enMcp, true, true)
void i18n.addResourceBundle('en', 'stores', enStores, true, true)
void i18n.addResourceBundle('en', 'volumes', enVolumes, true, true)

/** Обновляет атрибут языка у документа (12.12, пункт 5) */
export function applyDocumentLanguage(language: string) {
  document.documentElement.lang = language
}

void i18n.on('languageChanged', (language) => {
  applyDocumentLanguage(language)
})
