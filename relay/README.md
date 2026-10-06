# Relay com IP do Brasil

Alguns sites (MangaDash, Taiyō) só respondem a IP brasileiro. Este relay roda numa máquina no
Brasil e o app (no Render) manda essas requisições por ele. Não guarda nada, só repassa, e só
aceita os sites `mangadash.net` e `taiyo.moe`.

## 1. Rodar o relay (máquina no Brasil, Node 18+)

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
