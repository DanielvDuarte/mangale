# MangáLê Relay na bandeja do Windows.
# Liga em segundo plano o relay (IP do Brasil) e o túnel do Cloudflare, e fica como um ícone ao lado
# do relógio. Botão direito no ícone: copiar a URL do túnel, abrir os valores do Render, reiniciar, sair.
#
#   .\bandeja.ps1            inicia (use o atalho da área de trabalho)
#   .\bandeja.ps1 -Parar     desliga tudo que esta instância iniciou
#   -Porta 8788              usa outra porta (para testes)
#
# A chave vem de relay\.env (RELAY_KEY=...). Estado e logs ficam em %LOCALAPPDATA%\MangaleRelay.
param([int]$Porta = 8787, [switch]$Parar)

$dir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$dados   = Join-Path $env:LOCALAPPDATA "MangaleRelay"
$estado  = Join-Path $dados "estado-$Porta.json"
$logTun  = Join-Path $dados "tunel-$Porta.log"
$logRel  = Join-Path $dados "relay-$Porta.log"
# no uso normal (porta 8787) os valores ficam em relay\valores-render.txt; em testes com outra porta, fora do projeto
if ($Porta -eq 8787) { $valores = Join-Path $dir "valores-render.txt" } else { $valores = Join-Path $dados "valores-render-$Porta.txt" }
New-Item -ItemType Directory -Force $dados | Out-Null

function Matar([int]$id) { if ($id -gt 0) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }

# ---- -Parar: desliga o que está registrado no arquivo de estado
if ($Parar) {
  if (Test-Path $estado) {
    $s = Get-Content $estado -Raw | ConvertFrom-Json
    Matar $s.tunel; Matar $s.relay; Matar $s.bandeja
    Remove-Item $estado -ErrorAction SilentlyContinue
    "Desligado."
  } else { "Nada registrado para desligar na porta $Porta." }
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ---- uma instância só por porta
$mutex = New-Object System.Threading.Mutex($false, "Global\MangaleRelayBandeja$Porta")
if (-not $mutex.WaitOne(0)) {
  [void][System.Windows.Forms.MessageBox]::Show("O MangáLê Relay já está rodando. Procure o ícone ao lado do relógio (pode estar na seta ^ de ícones ocultos).", "MangáLê Relay")
  exit 0
}

function Erro($msg) { [void][System.Windows.Forms.MessageBox]::Show($msg, "MangáLê Relay", "OK", "Error"); exit 1 }

# ---- pré-requisitos: chave, Node, cloudflared, porta livre
$envFile = Join-Path $dir ".env"
if (-not (Test-Path $envFile)) { Erro "Falta o arquivo relay\.env com a linha RELAY_KEY=... (mínimo 16 caracteres)." }
$chave = ""
Get-Content $envFile | ForEach-Object { if ($_ -match '^\s*RELAY_KEY=(.*)$') { $chave = $Matches[1].Trim() } }
if ($chave.Length -lt 16) { Erro "RELAY_KEY em relay\.env precisa ter pelo menos 16 caracteres." }

$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) { Erro "Node.js não encontrado. Instale o Node 18 ou mais novo." }
$node = $node.Source

$cf = (Get-Command cloudflared -ErrorAction SilentlyContinue)
if ($cf) { $cf = $cf.Source } else {
  foreach ($p in "C:\Program Files (x86)\cloudflared\cloudflared.exe", "C:\Program Files\cloudflared\cloudflared.exe") { if (Test-Path $p) { $cf = $p; break } }
}
if (-not $cf) { Erro "cloudflared não encontrado. Instale com:  winget install Cloudflare.cloudflared" }

if (Get-NetTCPConnection -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue) {
  Erro "A porta $Porta já está em uso (talvez outro relay aberto). Feche-o e tente de novo."
}

# ---- processos
$script:relayProc = $null
$script:tunelProc = $null
$script:url       = ""
$script:avisouUrl = $false

function Salvar-Estado {
  @{ bandeja = $PID; relay = $(if ($script:relayProc) { $script:relayProc.Id } else { 0 }); tunel = $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 }) } |
    ConvertTo-Json | Set-Content $estado
}

function Iniciar-Relay {
  $env:RELAY_KEY = $chave; $env:PORT = "$Porta"
  $script:relayProc = Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $dir 'relay.js')`"" `
    -WindowStyle Hidden -RedirectStandardError $logRel -PassThru
  Salvar-Estado
}

function Iniciar-Tunel {
  Remove-Item $logTun -ErrorAction SilentlyContinue
  $script:url = ""
  $script:tunelProc = Start-Process -FilePath $cf -ArgumentList 'tunnel','--url',"http://localhost:$Porta",'--no-autoupdate' `
    -WindowStyle Hidden -RedirectStandardError $logTun -PassThru
  Salvar-Estado
}

function Gravar-Valores($u) {
  $t = "Cole estas duas variaveis no Render (servico mangale -> Environment). Depois reinicie o servico.`r`n" +
       "(NAO compartilhe este arquivo: a chave e uma senha. Ele fica fora do Git.)`r`n`r`n" +
       "BR_RELAY_URL`r`n$u`r`n`r`nBR_RELAY_KEY`r`n$chave`r`n"
  Set-Content -Path $valores -Value $t
}

function Relay-Ok {
  try { $r = Invoke-WebRequest "http://localhost:$Porta/health" -UseBasicParsing -TimeoutSec 2; return ($r.Content -eq "ok") } catch { return $false }
}

# ---- ícone da bandeja
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = New-Object System.Drawing.Icon (Join-Path $dir "mangale.ico")
$notify.Text = "MangáLê Relay - iniciando..."
$notify.Visible = $true

function Aviso($titulo, $texto) { $notify.ShowBalloonTip(6000, $titulo, $texto, [System.Windows.Forms.ToolTipIcon]::Info) }

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itStatus = $menu.Items.Add("Iniciando..."); $itStatus.Enabled = $false
[void]$menu.Items.Add("-")
$itCopiar   = $menu.Items.Add("Copiar URL do túnel")
$itValores  = $menu.Items.Add("Abrir valores para o Render")
$itRender   = $menu.Items.Add("Abrir painel do Render")
$itReiniciar = $menu.Items.Add("Reiniciar relay e túnel")
[void]$menu.Items.Add("-")
$itSair     = $menu.Items.Add("Sair (desliga relay e túnel)")
$notify.ContextMenuStrip = $menu

$itCopiar.add_Click({ if ($script:url) { [System.Windows.Forms.Clipboard]::SetText($script:url); Aviso "URL copiada" $script:url } else { Aviso "Aguarde" "O túnel ainda está abrindo." } })
$itValores.add_Click({ if (Test-Path $valores) { Start-Process notepad.exe $valores } })
$itRender.add_Click({ Start-Process "https://dashboard.render.com" })
$notify.add_DoubleClick({ if ($script:url) { [System.Windows.Forms.Clipboard]::SetText($script:url); Aviso "URL do túnel copiada" $script:url } })

function Encerrar {
  $timer.Stop()
  Matar $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 })
  Matar $(if ($script:relayProc) { $script:relayProc.Id } else { 0 })
  Remove-Item $estado -ErrorAction SilentlyContinue
  $notify.Visible = $false; $notify.Dispose()
  try { $mutex.ReleaseMutex() } catch { }
  [System.Windows.Forms.Application]::Exit()
}
$itSair.add_Click({ Encerrar })
$itReiniciar.add_Click({
  Matar $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 })
  Matar $(if ($script:relayProc) { $script:relayProc.Id } else { 0 })
  Start-Sleep -Milliseconds 800
  Iniciar-Relay; Iniciar-Tunel
  Aviso "Reiniciando" "Relay e túnel foram reiniciados. A URL pode mudar."
})

# ---- verificação a cada 4 s: reabre o que cair, pega a URL, atualiza o status
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 4000
$timer.add_Tick({
  try {
    if ($script:relayProc -and $script:relayProc.HasExited) { Iniciar-Relay }
    if ($script:tunelProc -and $script:tunelProc.HasExited) { Iniciar-Tunel }

    if (-not $script:url -and (Test-Path $logTun)) {
      $m = Select-String -Path $logTun -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($m) {
        $script:url = $m.Matches[0].Value
        $anterior = Join-Path $dados "ultima-url-$Porta.txt"
        $mudou = (-not (Test-Path $anterior)) -or ((Get-Content $anterior -Raw).Trim() -ne $script:url)
        Set-Content $anterior $script:url
        Gravar-Valores $script:url
        if ($mudou) { Aviso "Túnel no ar - atualize o Render" "A URL mudou. Clique com o botão direito > Abrir valores para o Render, e atualize BR_RELAY_URL." }
        else { Aviso "Relay no ar" "Túnel funcionando." }
      }
    }

    $ok = Relay-Ok
    if ($ok -and $script:url) { $txt = "tudo certo"; $st = "Relay e túnel funcionando" }
    elseif ($ok) { $txt = "abrindo túnel..."; $st = "Relay ok - abrindo o túnel..." }
    else { $txt = "relay parado"; $st = "Relay não responde (reiniciando)" }
    $notify.Text = "MangáLê Relay - $txt"
    $itStatus.Text = $st
  } catch { }
})

Iniciar-Relay
Iniciar-Tunel
$timer.Start()

[System.Windows.Forms.Application]::Run()
