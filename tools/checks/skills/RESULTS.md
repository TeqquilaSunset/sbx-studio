# Навыки агентов: команды `sbx skills` на настоящем sbx (CH-29, 17.12.2026)

Проба на машине разработки, `sbx` 0.57.0, без входа в Docker: хранилище навыков лежит на хосте, демон не нужен. Записи — `fixtures/sbx/skills-ls.json` (один навык) и `fixtures/sbx/skills-ls-empty.json`; текстовые выводы — в `captures/` (пути хоста заменены заглушками). Тестовый навык `pdf` после пробы удалён, хранилище пусто.

## Результаты

| Команда | Результат |
|---|---|
| `sbx skills ls --format json` | объект `{"store": "<хранилище>", "skills": ["<имя>", …]}` — только имена, без источника и описаний; пустое хранилище — `"skills": []` |
| `sbx skills ls` | таблица `SKILL  STORE` |
| `sbx skills add anthropics/skills --skill pdf` | `Added skill pdf`, `Added 1 skill into <хранилище>`, подсказка о линковке; код выхода 0 |
| `sbx skills add … --skill <нет такого>` | ошибка, код 1: `skill "<имя>" not found in repository; available skills: …` — перечень доступных навыков репозитория |
| `sbx skills add` существующего навыка без терминала | ошибка, код 1: `stdin is not a terminal; run this command in a terminal to answer the prompt` — для замены нужен `--force` |
| `sbx skills update pdf` | `Skill "pdf" is already up to date`, код 0 |
| `sbx skills update <импортированный с компьютера>` | ошибка, код 1: `was not installed from a repository; install it from a repository` |
| `sbx skills import --dry-run` | `Skills directory found at <папка>:` и по строке `Would import skill "<имя>"` на навык; для отсутствующих папок — `No skills directory found at <папка>; nothing to import`; итог — `Dry run: N skills would be imported into <хранилище>` |
| `sbx skills rm pdf --no-input` | ошибка, код 1: `prompts are disabled by --no-input; … use --force to skip confirmation` |
| `sbx skills rm pdf --force` | `Removed skill pdf`, код 0 |

Папки импорта проверяются по порядку: `~/.agents/skills`, `~/.claude/skills`, `~/.config/opencode/skills`, `~/.copilot/skills`, `~/.cursor/skills`, `~/.factory/skills`; берётся первая копия каждого навыка.

## Наблюдения

- Все команды работают без входа в Docker и без песочниц: список, добавление, импорт, обновление и удаление (FR-SKL-01…05) не требуют работающей песочницы.
- Список даёт только имена. Признака «добавлен из репозитория» нет — узнать можно только попыткой обновления.
- Стандартный ввод процессов ядра никогда не терминал, поэтому приложение подтверждает замену и удаление своим диалогом и передаёт `--force`.
- Режим доступа песочницы к навыкам задаётся при создании (`--skills=off|readonly|readwrite`, по умолчанию `readonly`); профиль запуска хранит его в поле `sandbox.skills`.
- Не проверялось: как навыки видит агент opencode внутри песочницы — нужен вход в Docker.
