// Реестр команд палитры (Ctrl+K): переходы, действия, настройки.
// Источники команд регистрируются по имени; палитра собирает список
// на каждое открытие, поэтому команды всегда актуальны.

import { createContext, useContext } from 'react'

export interface CommandItem {
  id: string
  /** Ключ словаря для заголовка группы */
  groupKey: string
  label: string
  run: () => void
}

export type CommandSource = () => CommandItem[]

export class CommandRegistry {
  private sources = new Map<string, CommandSource>()

  register(id: string, source: CommandSource): () => void {
    this.sources.set(id, source)
    return () => {
      this.sources.delete(id)
    }
  }

  list(): CommandItem[] {
    const items: CommandItem[] = []
    for (const source of this.sources.values()) {
      items.push(...source())
    }
    return items
  }
}

export const commandRegistry = new CommandRegistry()

const RegistryContext = createContext<CommandRegistry>(commandRegistry)

export const CommandRegistryProvider = RegistryContext.Provider

export function useCommandRegistry(): CommandRegistry {
  return useContext(RegistryContext)
}
