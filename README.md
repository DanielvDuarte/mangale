# MangáLê 📖

Leitor de **mangá** e **manhwa** em português. Busca títulos traduzidos para pt-br,
mostra **título original e traduzido** com capa, e lê direto no navegador — com
**favoritos** e **progresso de leitura** salvos localmente.

Consome a **API pública do MangaDex** (`api.mangadex.org`), sem chave de API. Um
pequeno backend em Node faz proxy da API e das imagens (resolvendo CORS/referer).

## Como rodar

### Com Docker (recomendado)
```bash
docker compose up --build
# abra http://localhost:3000
```

### Com Node (18+)
```bash
npm install
npm start
# abra http://localhost:3000
```

Variáveis opcionais:
- `PORT` — porta do servidor (padrão `3000`)
- `MD_USER_AGENT` — User-Agent enviado ao MangaDex (coloque um contato seu)
- `TAIYO_SEARCH_KEY` — chave de busca pública do Taiyō (só se a padrão deixar de funcionar)

## Arquitetura

```
público (browser) ──▶ backend Node/Express ──┬─▶ MangaDex  (catálogo, metadados e capítulos)
                             │                ├─▶ Taiyō     (capítulos extras)
                             │                └─▶ MangaDash (capítulos extras, em PDF)
                             ├─ /api/image    faz proxy das capas e páginas
                             └─ /api/pdfpage  converte páginas de PDF em imagem
```

### Fontes de capítulos
O catálogo (busca, capas, sinopse) é do MangaDex. Os **capítulos** são **combinados** de todas as
fontes (`sources/index.js`): ao abrir uma obra, o servidor consulta cada uma e cada capítulo vem da
fonte que o tem (empate: MangaDex, depois Taiyō, depois MangaDash). Assim ficam os capítulos antigos de
uma fonte e os novos de outra. A tela da obra mostra até onde cada fonte vai (⚠ se estiver atrás), compara
com o Nexus Toons (só metadados públicos, nada é lido de lá) e tem o botão **↻ Atualizar**. Dá para forçar
uma fonte só. Se uma fonte falha ou não acha a obra, é ignorada. Cada fonte é um módulo em `sources/`.

> O Taiyō usa a API **interna** do site e o MangaDash é lido por **scraping** do HTML (nenhum
> dos dois é oficial): podem mudar ou bloquear sem aviso — nesse caso a fonte é ignorada.

Os capítulos do MangaDash são **PDFs**. O servidor converte cada página em JPEG sob demanda
(`lib/pdf.js`, com `pdfjs-dist` + `@napi-rs/canvas`) e guarda em cache, então o leitor recebe
só imagens, como nas outras fontes. `GET /api/health` mostra `"pdf": true` quando o conversor
carregou; se vier `false`, o MangaDash fica desativado e o resto continua funcionando.

**Relay no Brasil (`relay/`):** o MangaDash bloqueia IPs de datacenter (como os do Render). Um relay rodando
num PC com IP brasileiro repassa essas requisições, **converte os PDFs lá** e guarda as páginas em disco
(só no PC), com atualização diária das obras que você lê. O app descobre a URL do relay sozinho (o relay a
informa em `POST /api/relay-url`, protegido por `BR_RELAY_KEY`) e, se o relay cair, volta ao acesso direto.
Veja `relay/README.md`. Opcionalmente (variáveis `GDRIVE_*`), os capítulos convertidos também são guardados no
**seu Google Drive** (`mangale/<categoria>/<obra>/<capítulo>/`) e o servidor lê de lá, sem depender do PC ligado.

### Cache e limites
- Cache em memória (busca 10 min, obra/capítulos 15 min, páginas 10 min, imagens até 80 MB);
  se uma fonte cai, serve o que já tinha.
- Rate-limit por IP: 120 req/min na API e 1500/min nas imagens (HTTP 429 ao exceder).

Endpoints do backend:
| Rota | O que faz |
|------|-----------|
| `GET /api/search?q=&offset=` | Busca títulos com tradução pt-br (sem `q` = populares) |
| `GET /api/manga/:id?source=` | Detalhes + capítulos (da fonte com mais; `source` força uma) |
| `GET /api/chapter/:id?refresh=1` | Páginas do capítulo (URLs já via proxy); `refresh` ignora o cache |
| `POST /api/relay-url` | O relay informa a URL atual do túnel (exige `X-Relay-Key`) |
| `GET /api/image?url=` | Proxy de imagem (só domínios das fontes conhecidas) |
| `GET /api/pdfpage?url=&p=` | Página `p` de um PDF de capítulo, convertida em JPEG |

Favoritos e progresso ficam em `localStorage` e, com login Google, sincronizam entre
aparelhos (veja `SYNC.md`).

## Modos de leitura
- **Mangá** (origem japonesa): página a página, **direita → esquerda**.
- **Manhwa / Manhua** (coreano/chinês): **rolagem vertical**.
- Botão no topo do leitor alterna o modo manualmente a qualquer momento.

## ⚠️ Observação sobre direitos autorais
O acervo do MangaDex é majoritariamente **scanlation** (traduções feitas por fãs),
o que é uma zona cinzenta de direitos autorais — títulos licenciados são removidos
mediante solicitação. Este projeto é para **uso pessoal/estudo**. Para uso oficial,
prefira fontes licenciadas (ex.: MangaPlus/Shueisha, que tem conteúdo gratuito em
PT-BR, porém sem API pública).

## Licença
MIT
