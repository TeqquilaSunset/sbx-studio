// Прежние имена общих помощников тела ошибки (T-3.13.120): реализации
// переехали в shared/api, здесь только реэкспорт.

export {
  toErrorBody as storesErrorBody,
  unknownOperationError as unknownStoreOperationError,
} from '@/shared/api'
