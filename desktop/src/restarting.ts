// Страница состояния ядра: вариант текста выбирается по фрагменту адреса.
// Тексты живут в restarting.html; скрипт только переключает видимость.
const restarting = document.getElementById('restarting');
const stopped = document.getElementById('stopped');

if (window.location.hash === '#stopped') {
  restarting?.setAttribute('hidden', '');
  stopped?.removeAttribute('hidden');
}
