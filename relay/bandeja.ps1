# MangáLê Relay na bandeja do Windows.
# Liga em segundo plano o relay (IP do Brasil) e o túnel do Cloudflare, e fica como um ícone ao lado
# do relógio. Botão direito no ícone: copiar a URL do túnel, registrar no Render, reiniciar, sair.
#
# A URL do túnel rápido muda a cada início; por isso, a cada minuto este programa AVISA o app no Render
# da URL atual (POST /api/relay-url, protegido pela chave). Não precisa copiar nada para o painel do Render.
#
#   .\bandeja.ps1            inicia (use o atalho da área de trabalho)
#   .\bandeja.ps1 -Parar     desliga tudo que esta instância iniciou
#   -Porta 8788              usa outra porta (para testes)
#   -RenderUrl https://...   endereço do app (senão lê RENDER_URL de relay\.env)
#
# Configuração em relay\.env (o Git ignora):  RELAY_KEY=<senha 16+>   RENDER_URL=https://seu-app.onrender.com
# Estado e logs: %LOCALAPPDATA%\MangaleRelay   (bandeja-<porta>.log registra erros)
param([int]$Porta = 8787, [switch]$Parar, [string]$RenderUrl = "")

$dir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$dados   = Join-Path $env:LOCALAPPDATA "MangaleRelay"
$estado  = Join-Path $dados "estado-$Porta.json"
$logTun  = Join-Path $dados "tunel-$Porta.log"
$logRel  = Join-Path $dados "relay-$Porta.log"
$logApp  = Join-Path $dados "bandeja-$Porta.log"
$cacheDir = Join-Path $dados "cache"     # onde o relay guarda as páginas já convertidas
# no uso normal (porta 8787) os valores ficam em relay\valores-render.txt; em testes com outra porta, fora do projeto
if ($Porta -eq 8787) { $valores = Join-Path $dir "valores-render.txt" } else { $valores = Join-Path $dados "valores-render-$Porta.txt" }
New-Item -ItemType Directory -Force $dados | Out-Null

function Log($m) { try { Add-Content -Path $logApp -Value ("{0}  {1}" -f (Get-Date -Format "dd/MM HH:mm:ss"), $m) -Encoding UTF8 } catch { } }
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
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ---- uma instância só por porta
$mutex = New-Object System.Threading.Mutex($false, "Global\MangaleRelayBandeja$Porta")
if (-not $mutex.WaitOne(0)) {
  [void][System.Windows.Forms.MessageBox]::Show("O MangáLê Relay já está rodando. Procure o ícone ao lado do relógio (pode estar na seta ^ de ícones ocultos).", "MangáLê Relay")
  exit 0
}

function Erro($msg) { Log "ERRO: $msg"; [void][System.Windows.Forms.MessageBox]::Show($msg, "MangáLê Relay", "OK", "Error"); exit 1 }

# ---- configuração: chave e endereço do app
$envFile = Join-Path $dir ".env"
if (-not (Test-Path $envFile)) { Erro "Falta o arquivo relay\.env com a linha RELAY_KEY=... (mínimo 16 caracteres)." }
$chave = ""; $renderEnv = ""
Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*RELAY_KEY=(.*)$') { $chave = $Matches[1].Trim() }
  if ($_ -match '^\s*RENDER_URL=(.*)$') { $renderEnv = $Matches[1].Trim() }
}
if ($chave.Length -lt 16) { Erro "RELAY_KEY em relay\.env precisa ter pelo menos 16 caracteres." }
$renderUrl = if ($RenderUrl) { $RenderUrl } else { $renderEnv }
$renderUrl = $renderUrl.TrimEnd("/")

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
$script:regTask   = $null      # chamada em andamento para o Render
$script:regUrl    = ""         # URL que essa chamada está enviando
$script:regOkUrl  = ""         # última URL que o Render confirmou
$script:regOkAt   = $null
$script:regErro   = ""
$script:regEnviouEm = [datetime]::MinValue
$script:cacheTick = 0
$http = New-Object System.Net.Http.HttpClient
$http.Timeout = [TimeSpan]::FromSeconds(120)   # o plano grátis do Render pode levar ~1 min para acordar

function Salvar-Estado {
  try {
    @{ bandeja = $PID; relay = $(if ($script:relayProc) { $script:relayProc.Id } else { 0 }); tunel = $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 }) } |
      ConvertTo-Json | Set-Content $estado -ErrorAction Stop
  } catch { Log "Salvar-Estado: $($_.Exception.Message)" }
}

function Iniciar-Relay {
  $env:RELAY_KEY = $chave; $env:PORT = "$Porta"
  $script:relayProc = Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $dir 'relay.js')`"" `
    -WindowStyle Hidden -RedirectStandardError $logRel -PassThru
  Log "relay iniciado (PID $($script:relayProc.Id))"
  Salvar-Estado
}

function Iniciar-Tunel {
  Remove-Item $logTun -ErrorAction SilentlyContinue
  $script:url = ""
  $script:tunelProc = Start-Process -FilePath $cf -ArgumentList 'tunnel','--url',"http://localhost:$Porta",'--no-autoupdate' `
    -WindowStyle Hidden -RedirectStandardError $logTun -PassThru
  Log "túnel iniciado (PID $($script:tunelProc.Id))"
  Salvar-Estado
}

function Gravar-Valores($u) {
  $t = "Estas sao as variaveis do app no Render (servico mangale -> Environment).`r`n" +
       "Com RENDER_URL em relay\.env, a URL e enviada AUTOMATICAMENTE ao Render a cada minuto;`r`n" +
       "so a BR_RELAY_KEY precisa existir la (uma vez). BR_RELAY_URL e opcional.`r`n" +
       "(NAO compartilhe este arquivo: a chave e uma senha. Ele fica fora do Git.)`r`n`r`n" +
       "BR_RELAY_URL`r`n$u`r`n`r`nBR_RELAY_KEY`r`n$chave`r`n"
  Set-Content -Path $valores -Value $t -ErrorAction Stop
}

function Relay-Ok {
  try { $r = Invoke-WebRequest "http://localhost:$Porta/health" -UseBasicParsing -TimeoutSec 2; return ($r.Content -eq "ok") } catch { return $false }
}

# ---- avisa o Render da URL atual (assíncrono: não trava o ícone)
function Registrar {
  if (-not $renderUrl -or -not $script:url) { return }
  if ($script:regTask -and -not $script:regTask.IsCompleted) { return }
  try {
    $req = New-Object System.Net.Http.HttpRequestMessage -ArgumentList ([System.Net.Http.HttpMethod]::Post), "$renderUrl/api/relay-url"
    $req.Headers.Add("X-Relay-Key", $chave)
    $json = (@{ url = $script:url } | ConvertTo-Json -Compress)
    $req.Content = New-Object System.Net.Http.StringContent -ArgumentList $json, ([Text.Encoding]::UTF8), "application/json"
    $script:regUrl = $script:url
    $script:regEnviouEm = Get-Date
    $script:regTask = $http.SendAsync($req)
    Log "registrando no Render: $($script:url)"
  } catch { $script:regErro = $_.Exception.Message; Log "Registrar: $($script:regErro)" }
}

function Verificar-Registro {
  if (-not $script:regTask -or -not $script:regTask.IsCompleted) { return }
  $t = $script:regTask; $script:regTask = $null
  try {
    if ($t.IsFaulted -or $t.IsCanceled) {
      $msg = if ($t.Exception) { $t.Exception.GetBaseException().Message } else { "cancelado" }
      $script:regErro = $msg; Log "Render: falha - $msg"; return
    }
    $resp = $t.Result
    if ($resp.IsSuccessStatusCode) {
      $primeira = ($script:regOkUrl -ne $script:regUrl)
      $script:regOkUrl = $script:regUrl; $script:regOkAt = Get-Date; $script:regErro = ""
      Log "Render confirmou a URL."
      if ($primeira) { Aviso "Pronto" "O Render já está usando o túnel novo. Nada a fazer." }
    } else {
      $code = [int]$resp.StatusCode
      $script:regErro = switch ($code) {
        404 { "o app no Render ainda não tem a atualização (faça o deploy)" }
        401 { "chave diferente da BR_RELAY_KEY do Render" }
        default { "HTTP $code" }
      }
      Log "Render: HTTP $code"
    }
  } catch { $script:regErro = $_.Exception.Message; Log "Verificar-Registro: $($script:regErro)" }
}

# ---- ícone da bandeja
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = New-Object System.Drawing.Icon (Join-Path $dir "mangale.ico")
$notify.Text = "MangáLê Relay - iniciando..."
$notify.Visible = $true

function Aviso($titulo, $texto) { $notify.ShowBalloonTip(6000, $titulo, $texto, [System.Windows.Forms.ToolTipIcon]::Info) }

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itStatus = $menu.Items.Add("Iniciando..."); $itStatus.Enabled = $false
$itReg    = $menu.Items.Add("Render: aguardando o túnel..."); $itReg.Enabled = $false
$itCache  = $menu.Items.Add("Cache: ..."); $itCache.Enabled = $false
[void]$menu.Items.Add("-")
$itCopiar    = $menu.Items.Add("Copiar URL do túnel")
$itRegAgora  = $menu.Items.Add("Avisar o Render agora")
$itBaixar    = $menu.Items.Add("Baixar capítulos novos agora")
$itPasta     = $menu.Items.Add("Abrir pasta do cache")
$itValores   = $menu.Items.Add("Abrir valores para o Render")
$itRender    = $menu.Items.Add("Abrir painel do Render")
$itReiniciar = $menu.Items.Add("Reiniciar relay e túnel")
[void]$menu.Items.Add("-")
$itSair      = $menu.Items.Add("Sair (desliga relay e túnel)")
$notify.ContextMenuStrip = $menu

$itCopiar.add_Click({ if ($script:url) { [System.Windows.Forms.Clipboard]::SetText($script:url); Aviso "URL copiada" $script:url } else { Aviso "Aguarde" "O túnel ainda está abrindo." } })
$itRegAgora.add_Click({ if (-not $renderUrl) { Aviso "Sem RENDER_URL" "Coloque RENDER_URL=https://... em relay\.env." } else { $script:regEnviouEm = [datetime]::MinValue; Registrar; Aviso "Avisando o Render" "Enviando a URL atual..." } })
$itValores.add_Click({ if (Test-Path $valores) { Start-Process notepad.exe $valores } })
$itPasta.add_Click({ New-Item -ItemType Directory -Force $cacheDir | Out-Null; Start-Process explorer.exe $cacheDir })
$itBaixar.add_Click({
  try {
    Invoke-WebRequest "http://localhost:$Porta/cache/run" -Headers @{ "X-Relay-Key" = $chave } -UseBasicParsing -TimeoutSec 5 | Out-Null
    Aviso "Cache" "Baixando os capítulos novos das obras que você lê. Pode levar alguns minutos."
  } catch { Aviso "Cache" "Não consegui falar com o relay: $($_.Exception.Message)" }
})
$itRender.add_Click({ Start-Process "https://dashboard.render.com" })
$notify.add_DoubleClick({ if ($script:url) { [System.Windows.Forms.Clipboard]::SetText($script:url); Aviso "URL do túnel copiada" $script:url } })

function Encerrar {
  $timer.Stop()
  Matar $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 })
  Matar $(if ($script:relayProc) { $script:relayProc.Id } else { 0 })
  Remove-Item $estado -ErrorAction SilentlyContinue
  $notify.Visible = $false; $notify.Dispose()
  try { $mutex.ReleaseMutex() } catch { }
  Log "encerrado pelo usuário"
  [System.Windows.Forms.Application]::Exit()
}
$itSair.add_Click({ Encerrar })
$itReiniciar.add_Click({
  Matar $(if ($script:tunelProc) { $script:tunelProc.Id } else { 0 })
  Matar $(if ($script:relayProc) { $script:relayProc.Id } else { 0 })
  Start-Sleep -Milliseconds 800
  Iniciar-Relay; Iniciar-Tunel
  Aviso "Reiniciando" "Relay e túnel foram reiniciados."
})

# ---- verificação a cada 4 s: reabre o que cair, pega a URL, avisa o Render, atualiza o status
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 4000
$timer.add_Tick({
  try {
    if ($script:relayProc -and $script:relayProc.HasExited) { Log "relay caiu; reiniciando"; Iniciar-Relay }
    if ($script:tunelProc -and $script:tunelProc.HasExited) { Log "túnel caiu; reiniciando"; Iniciar-Tunel }

    if (-not $script:url -and (Test-Path $logTun)) {
      $m = Select-String -Path $logTun -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($m) {
        $script:url = $m.Matches[0].Value
        Log "URL do túnel: $($script:url)"
        try { Gravar-Valores $script:url } catch { Log "Gravar-Valores: $($_.Exception.Message)" }
        if ($renderUrl) { Aviso "Túnel no ar" "Avisando o Render sobre a URL nova..."; $script:regEnviouEm = [datetime]::MinValue }
        else { Aviso "Túnel no ar - falta RENDER_URL" "Sem RENDER_URL em relay\.env, a URL precisa ser copiada para o Render (botão direito > Abrir valores para o Render)." }
      }
    }

    # envia a URL ao Render: assim que aparece e depois a cada 60 s (o Render esquece ao reiniciar/dormir)
    if ($renderUrl -and $script:url -and ((Get-Date) - $script:regEnviouEm).TotalSeconds -ge 60) { Registrar }
    Verificar-Registro

    $ok = Relay-Ok
    if ($ok -and $script:url) { $txt = "tudo certo"; $st = "Relay e túnel funcionando" }
    elseif ($ok) { $txt = "abrindo túnel..."; $st = "Relay ok - abrindo o túnel..." }
    else { $txt = "relay parado"; $st = "Relay não responde (reiniciando)" }

    if (-not $renderUrl) { $rg = "Render: manual (sem RENDER_URL no .env)" }
    elseif ($script:regErro) { $rg = "Render: erro - $($script:regErro)"; if ($txt -eq "tudo certo") { $txt = "falha ao avisar o Render" } }
    elseif ($script:regOkAt -and $script:regOkUrl -eq $script:url) { $rg = "Render: atualizado às " + $script:regOkAt.ToString("HH:mm:ss") }
    elseif ($script:url) { $rg = "Render: avisando..." }
    else { $rg = "Render: aguardando o túnel..." }

    # resumo do cache em disco (a cada ~60 s; é uma consulta local ao relay)
    $script:cacheTick++
    if ($ok -and ($script:cacheTick % 15 -eq 1)) {
      try {
        $c = Invoke-RestMethod "http://localhost:$Porta/cache/status" -Headers @{ "X-Relay-Key" = $chave } -TimeoutSec 4
        $gb = [math]::Round($c.mb / 1024, 1)
        $dr = ""
        if ($c.drive -and $c.drive.ativo) { $dr = " · Drive: $($c.drive.noIndice) cap." + $(if ($c.drive.fila -gt 0) { " (enviando $($c.drive.fila))" } else { "" }) }
        $itCache.Text = "Cache: $gb GB · $($c.capitulos) capítulos · $($c.seguindo.obras) obras" + $(if ($c.seguindo.rodando) { " · baixando..." } else { "" }) + $dr
      } catch { }
    }

    $t = "MangáLê Relay - $txt"; if ($t.Length -gt 63) { $t = $t.Substring(0, 63) }
    $notify.Text = $t
    $itStatus.Text = $st
    $itReg.Text = $rg
  } catch { Log "tick: $($_.Exception.Message)" }
})

Log "bandeja iniciada (porta $Porta, Render: $(if ($renderUrl) { $renderUrl } else { 'não configurado' }))"
Iniciar-Relay
Iniciar-Tunel
$timer.Start()

[System.Windows.Forms.Application]::Run()
