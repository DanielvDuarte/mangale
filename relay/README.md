# Relay com IP do Brasil

Alguns sites (MangaDash, Taiyō) só respondem a IP brasileiro. Este relay roda numa máquina no
Brasil e o app (no Render) manda essas requisições por ele. Não guarda nada, só repassa, e só
aceita os sites `mangadash.net` e `taiyo.moe`.

## Atalho no Windows (bandeja) — o jeito mais fácil

`relay\bandeja.ps1` liga o relay **e** o túnel do Cloudflare em segundo plano e fica como um
ícone ao lado do relógio (botão direito: copiar a URL do túnel, abrir os valores do Render,
reiniciar, sair). Se um dos dois cair, ele reabre sozinho.

1. Crie `relay\.env` com uma linha `RELAY_KEY=<senha de 16+ caracteres>` (o Git ignora este arquivo).
2. Instale o túnel uma vez: `winget install Cloudflare.cloudflared`.
3. Crie o atalho na área de trabalho (ajuste o caminho do projeto):

```powershell
$p = "C:\caminho\do\projeto\mangale"
$l = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Desktop'))\MangaLe Relay.lnk")
$l.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$l.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$p\relay\bandeja.ps1`""
$l.WorkingDirectory = "$p\relay"; $l.IconLocation = "$p\relay\mangale.ico"; $l.WindowStyle = 7; $l.Save()
```

4. A cada início o túnel ganha uma **URL nova** (modo rápido). O programa grava a URL e a chave em
   `relay\valores-render.txt` (fora do Git) e avisa quando a URL mudou: aí atualize `BR_RELAY_URL` no Render.
   Para uma URL fixa, use um túnel nomeado do Cloudflare ou o Tailscale Funnel.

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
