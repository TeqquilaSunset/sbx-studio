// Прежние имена общих помощников тела ошибки (T-3.13.120): реализации
// переехали в shared/api, здесь только реэкспорт.

export {
  toErrorBody as profileErrorBody,
  unknownOperationError as unknownLaunchError,
} from '@/shared/api'
