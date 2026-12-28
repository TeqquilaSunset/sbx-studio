// Страница состояния ядра: текст, причина останова и кнопки приходят из
// главного процесса мостом страницы (preload, только file://). Без моста
// (страница открыта отдельно) язык берётся из navigator.language, вид — из
// фрагмента адреса.
import { resolveShellLanguage } from './i18n';
import { buildShellPageState, parseShellPageKind } from './shell-page';
import type { ShellPageButton, ShellPageState } from './types';

const message = document.getElementById('message');
const reasonBlock = document.getElementById('reason-block');
const reasonLabel = document.getElementById('reason-label');
const reason = document.getElementById('reason');
const actions = document.getElementById('actions');

function renderButtons(buttons: ShellPageButton[]): void {
  if (actions === null) {
    return;
  }
  actions.replaceChildren();
  for (const button of buttons) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = button.label;
    element.className = button.primary ? 'action action-primary' : 'action';
    element.addEventListener('click', () => {
      window.sbxShellPage?.perform(button.action);
    });
    actions.append(element);
  }
  actions.hidden = buttons.length === 0;
}

function render(state: ShellPageState): void {
  document.documentElement.lang = state.lang;
  if (message !== null) {
    message.textContent = state.message;
  }
  const hasReason = state.reason !== null && state.reason !== '';
  if (reasonBlock !== null && reasonLabel !== null && reason !== null) {
    reasonLabel.textContent = state.reasonLabel ?? '';
    reason.textContent = state.reason ?? '';
    reasonBlock.hidden = !hasReason;
  }
  renderButtons(state.buttons);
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
