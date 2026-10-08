# Inicia o relay lendo a chave de relay/.env (arquivo ignorado pelo Git, com a linha RELAY_KEY=...).
# Uso (PowerShell):  .\relay\iniciar.ps1
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $dir ".env"
if (-not (Test-Path $envFile)) { Write-Error "Falta $envFile com a linha RELAY_KEY=... (mínimo 16 caracteres)"; exit 1 }

Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*([A-Z_][A-Z0-9_]*)=(.*)$') { Set-Item -Path "env:$($Matches[1])" -Value $Matches[2].Trim() }
}
if (-not $env:PORT) { $env:PORT = "8787" }

node (Join-Path $dir "relay.js")
