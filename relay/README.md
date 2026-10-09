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

## Cache em disco e conversão de PDF (no seu PC)

Os capítulos do MangaDash são PDFs de ~12 MB. Em vez de o Render baixar o PDF inteiro por um caminho
instável, **o relay abre e converte o PDF aqui**, grava cada página em JPEG numa pasta do seu PC e
manda ao app só a página pedida (~0,5 MB). O que já estiver na pasta sai na hora. Para isso o relay usa
as bibliotecas do projeto (`npm install` na raiz, uma vez). Sem elas, ele continua só repassando e o
app converte no próprio servidor, como antes.

- **Onde:** `%LOCALAPPDATA%\MangaleRelay\cache` (fora do OneDrive; nada vai para a nuvem). Menu do ícone: *Abrir pasta do cache*.
- **Limite:** `CACHE_MAX_GB` (padrão 10). Passando disso, apaga os capítulos menos usados.
- **Atualização diária:** o relay anota as obras do MangaDash que você abre (`seguindo.json`, na pasta `MangaleRelay`)
  e, no máximo a cada ~20 h (e 2 min depois de ligar), baixa os próximos `CACHE_AHEAD` capítulos (padrão 5) depois do
  maior que você abriu, só de obras lidas nos últimos 60 dias. Menu do ícone: *Baixar capítulos novos agora*.
- **PC desligado:** as páginas guardadas só saem com o relay ligado; sem ele o MangaDash fica indisponível.
- O relay roda com prioridade baixa para não atrapalhar o PC.

## Google Drive (opcional): capítulos guardados na nuvem, sem depender do PC ligado

Com o Drive ligado, o relay envia cada capítulo convertido para o **seu** Google Drive e o servidor passa a
ler de lá. Capítulos já guardados abrem **mesmo com o PC desligado** (e sem o trecho instável Render ↔ casa).
Capítulos novos ainda precisam do PC uma vez, para baixar e converter. Se o Drive falhar, tudo volta a funcionar
como antes. Estrutura criada no Drive:

```
mangale/
  Manhwa/Overgeared/Capitulo_342/p001.jpg ...     (categoria = Mangá, Manhwa ou Manhua; "Outros" se não souber)
  _indice/<chave>.json                            (manifestos: nº de páginas e ids dos arquivos de cada capítulo)
  _indice/obra__<obra>.json                       (lista dos capítulos já guardados de cada obra, escrita pelo relay)
  _indice/catalogo.json                           (título -> obra do MangaDash, aprendido pelo servidor)
```

**Com o PC desligado ou o MangaDash fora do ar:** o servidor acha a obra pelo `catalogo.json` e lista os capítulos pelo
`obra__<obra>.json`, então você vê e lê tudo o que **já foi guardado**. Capítulos ainda não guardados não aparecem (não
dá para lê-los sem o PC) e voltam à lista quando o relay estiver ligado de novo (o botão ↻ Atualizar força a conferência).

**Privacidade e riscos.** O acesso pedido é só `drive.file`: o app enxerga apenas os arquivos que ele criou, nunca
o resto do seu Drive. Nunca compartilhe a pasta `mangale`. Guardar capítulos baixados em massa numa conta Google
contraria os termos do Google; o risco maior é com arquivos compartilhados, mas a conta pode ser limitada. Considere
uma conta Google só para isso se não quiser arriscar a principal.

**Configurar (uma vez):**
1. [console.cloud.google.com](https://console.cloud.google.com): crie um projeto e ative a **Google Drive API**.
2. **Tela de consentimento OAuth**: tipo *Externo* e clique em **Publicar app** (status "Em produção"). Em "Teste",
   o Google invalida a autorização a cada 7 dias.
3. **Credenciais → ID do cliente OAuth → App para computador.** Copie o ID e a chave secreta para `relay\.env`:

```
GDRIVE_CLIENT_ID=...apps.googleusercontent.com
GDRIVE_CLIENT_SECRET=...
```

4. Dê duplo clique em `relay\autorizar-drive.bat`: abre o navegador, você entra e permite. Ele grava
   `GDRIVE_REFRESH_TOKEN` em `relay\.env`. (A sua senha do Google nunca passa pelo programa.)
5. No **Render → Environment**, crie as mesmas 3 variáveis (`GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`,
   `GDRIVE_REFRESH_TOKEN`) para o servidor também ler do Drive. Reinicie a bandeja.

**Botão "Guardar tudo no Drive"** (na página de cada obra do MangaDash): manda **todos** os capítulos da obra
para o Drive, em segundo plano e devagar (uma obra grande leva horas; o relay converte um capítulo, deixa o envio
acompanhar e faz pausas). Mostra o progresso, dá para **parar**, e se a obra já está toda lá aparece
"Tudo guardado no Drive ✓ (sincronizado)"; "Conferir novos" traz só o que foi publicado depois. Só o **dono**
pode usar: o servidor confere o login Google do app e aceita apenas a conta dona do Drive (ou as de
`OWNER_EMAILS`, no Render, separadas por vírgula). O PC com o relay precisa estar ligado durante o envio.
Depois de tocar em "Guardar", **pode fechar a página**: o envio roda no relay, no PC. O pedido fica gravado em disco
(`obras-guardando.json`): se o relay reiniciar ou o PC desligar no meio, ao ligar de novo ele **retoma sozinho** do ponto onde
parou. Enquanto houver envio, o relay impede o Windows de suspender o PC (a tela pode apagar; ao terminar, volta ao normal).
O PC só precisa ficar ligado e na tomada, e o relay/túnel abertos.

Com o Drive ligado, a rotina diária baixa até **50 capítulos** à frente de cada obra (`CACHE_AHEAD`), em lotes de até
40 por rodada (`CACHE_MAX_POR_RODADA`), continuando na conferência seguinte (a cada 30 min) até acabar.
O menu do ícone mostra "Drive: N cap." e quantos estão na fila de envio.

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
