// Страница состояния ядра: вариант текста выбирается по фрагменту адреса.
// Тексты живут в restarting.html; скрипт только переключает видимость.
const restarting = document.getElementById('restarting');
const stopped = document.getElementById('stopped');
const blocked = document.getElementById('blocked');

const states = new Map<string, HTMLElement | null>([
  ['#stopped', stopped],
  ['#blocked', blocked],
]);

const target = states.get(window.location.hash);
if (target !== undefined) {
  restarting?.setAttribute('hidden', '');
  target?.removeAttribute('hidden');
}
