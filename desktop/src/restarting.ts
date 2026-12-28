// Страница состояния ядра: текст и язык приходят из главного процесса мостом
// страницы (preload, только file://). Без моста (страница открыта отдельно)
// язык берётся из navigator.language, вид — из фрагмента адреса.
import { resolveShellLanguage } from './i18n';
import { buildShellPageState, parseShellPageKind } from './shell-page';
import type { ShellPageState } from './types';

const message = document.getElementById('message');

function render(state: ShellPageState): void {
  document.documentElement.lang = state.lang;
  if (message !== null) {
    message.textContent = state.message;
  }
}

const bridge = window.sbxShellPage;
if (bridge !== undefined) {
  bridge.onState(render);
  void bridge
    .getState()
    .then(render)
    .catch(() => {
      render(
        buildShellPageState(
          resolveShellLanguage('auto', navigator.language),
          'starting',
        ),
      );
    });
} else {
  const fromHash = parseShellPageKind(window.location.hash.replace(/^#/, ''));
  render(
    buildShellPageState(
      resolveShellLanguage('auto', navigator.language),
      fromHash ?? 'starting',
    ),
  );
}
