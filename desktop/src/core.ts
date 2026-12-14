// Заглушка ядра: запуск и перезапуск ядра появятся в WP-1.9.1.
// Нигде не вызывается — ядра на этапе 1 нет.
export function startCore(): never {
  throw new Error("not implemented: WP-1.9.1");
}
