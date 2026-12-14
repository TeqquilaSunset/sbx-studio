// Заглушка этапа 1: выводит сведения о приложении из моста preload.
const api = window.sbxDesktop;

function setText(id: string, value: string): void {
  const element = document.getElementById(id);
  if (element) {
    element.textContent = value;
  }
}

setText('app-version', api?.version ?? 'n/a');
setText('app-platform', api?.platform ?? 'n/a');
setText('app-electron', api?.electronVersion ?? 'n/a');
