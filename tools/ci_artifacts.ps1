# Артефакты и контрольные суммы задания build (шаг "Артефакты и контрольные
# суммы" в .github/workflows/ci.yml; тот же перечень хеширует tools/ci_local.py).
#
# Требование к запуску: оболочка с $ErrorActionPreference = 'stop' (как в
# shell: pwsh на GitHub Actions). Хешируются только файлы пакета ядра
# (core/dist -File) и три архива; перечень совпадает со списком выгрузки
# артефакта. Итоговый SHA256SUMS.txt — с переводами строк LF.
#
# Вызывать можно из любого каталога: корень репозитория вычисляется из
# расположения файла (tools/..).

$ErrorActionPreference = 'stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $repoRoot

Compress-Archive -Path dist/core/sbx-studio-core -DestinationPath core-frozen.zip -Force
Compress-Archive -Path web/dist -DestinationPath web-dist.zip -Force
Compress-Archive -Path desktop/out -DestinationPath desktop-out.zip -Force

$lines = @()
# .gitignore в core/dist — служебный файл uv build, не артефакт.
$packageFiles = Get-ChildItem 'core/dist' -File | Where-Object { $_.Name -ne '.gitignore' }
foreach ($file in $packageFiles) {
  $hash = (Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLower()
  $lines += '{0}  {1}' -f $hash, $file.Name
}
foreach ($name in @('core-frozen.zip', 'web-dist.zip', 'desktop-out.zip')) {
  $hash = (Get-FileHash $name -Algorithm SHA256).Hash.ToLower()
  $lines += '{0}  {1}' -f $hash, $name
}

# WriteAllText с явным ASCII и LF: Set-Content пишет CRLF, а файл контрольных
# сумм должен читаться sha256sum -c как есть.
$text = ($lines -join "`n") + "`n"
[System.IO.File]::WriteAllText(
  (Join-Path $repoRoot 'SHA256SUMS.txt'),
  $text,
  [System.Text.Encoding]::ASCII
)
Get-Content SHA256SUMS.txt
