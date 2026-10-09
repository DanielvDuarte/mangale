# Relay com IP do Brasil

Alguns sites (MangaDash, Taiyō) só respondem a IP brasileiro. Este relay roda numa máquina no
Brasil e o app (no Render) manda essas requisições por ele. Não guarda nada, só repassa, e só
aceita os sites `mangadash.net` e `taiyo.moe`.

## Atalho no Windows (bandeja) — o jeito mais fácil

`relay\bandeja.ps1` liga o relay **e** o túnel do Cloudflare em segundo plano e fica como um
ícone ao lado do relógio (botão direito: copiar a URL do túnel, abrir os valores do Render,
reiniciar, sair). Se um dos dois cair, ele reabre sozinho.

1. Crie `relay\.env` (o Git ignora este arquivo) com duas linhas:

```
RELAY_KEY=<senha de 16+ caracteres>
RENDER_URL=https://seu-app.onrender.com
```
2. Instale o túnel uma vez: `winget install Cloudflare.cloudflared`.
3. Crie o atalho na área de trabalho (ajuste o caminho do projeto):

```powershell
$p = "C:\caminho\do\projeto\mangale"
$l = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Desktop'))\MangaLe Relay.lnk")
$l.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$l.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$p\relay\bandeja.ps1`""
$l.WorkingDirectory = "$p\relay"; $l.IconLocation = "$p\relay\mangale.ico"; $l.WindowStyle = 7; $l.Save()
```

4. **A URL do túnel é avisada ao Render sozinha.** A cada início o túnel rápido ganha uma URL nova, e o
   programa a envia ao app (`POST /api/relay-url`, protegido pela `BR_RELAY_KEY`) assim que ela aparece e
   depois a cada minuto (o Render esquece ao reiniciar ou dormir). No painel do Render basta existir a
   `BR_RELAY_KEY` (uma vez); `BR_RELAY_URL` passa a ser opcional. O app só aceita URLs `https` de
   `trycloudflare.com`/`ts.net` (ou o que estiver em `BR_RELAY_HOSTS`) e só se o relay responder `ok`.
   O menu do ícone mostra "Render: atualizado às HH:MM:SS" (ou o erro). Se não houver `RENDER_URL`, o
   modo é manual: a URL e a chave ficam em `relay\valores-render.txt` (fora do Git).
   Se o relay/PC ficar fora do ar, o app volta ao acesso direto (o Taiyō continua funcionando).
   Erros da bandeja ficam em `%LOCALAPPDATA%\MangaleRelay\bandeja-8787.log`.

Para desligar pelo terminal: `powershell -ExecutionPolicy Bypass -File relay\bandeja.ps1 -Parar`.

## 1. Rodar o relay à mão (máquina no Brasil, Node 18+)

```
git clone https://github.com/DanielvDuarte/mangale && cd mangale/relay
RELAY_KEY="uma-senha-longa-e-aleatoria" PORT=8787 node relay.js
```

Para deixar sempre ligado: `pm2 start relay.js --name mangale-relay` (com as variáveis) ou um serviço systemd.

## 2. Deixar acessível pela internet

- **PC/Raspberry em casa:** use um Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:8787`)
  ou Tailscale Funnel. Dá uma URL https pública sem abrir portas no roteador.
- **VPS no Brasil:** abra a porta (ou ponha atrás de Caddy/nginx com https).

Teste: `curl https://SEU-RELAY/health` deve responder `ok`.

## 3. Ligar o app

No Render → Environment, adicione:

- `BR_RELAY_URL` = a URL do relay (ex.: `https://meu-relay.exemplo.com`)
- `BR_RELAY_KEY` = a mesma senha do `RELAY_KEY`

Sem essas variáveis o app continua acessando direto, como antes. Os logs do Render mostram
`[http] 403 em mangadash.net (direto)` quando há bloqueio e `(via relay BR)` quando o relay está em uso.
