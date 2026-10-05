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

## Arquitetura

```
público (browser) ──▶ backend Node/Express ──▶ api.mangadex.org
                             └─ /api/image faz proxy das capas e páginas
```

Endpoints do backend:
| Rota | O que faz |
|------|-----------|
| `GET /api/search?q=` | Busca títulos com tradução pt-br (sem `q` = populares) |
| `GET /api/manga/:id` | Detalhes + lista de capítulos em pt-br (deduplicados) |
| `GET /api/chapter/:id` | Páginas do capítulo (URLs já via proxy) |
| `GET /api/image?url=` | Proxy de imagem (só domínios do MangaDex) |

Favoritos e progresso ficam em `localStorage` (por navegador). Para torná-los
multi-dispositivo, bastaria trocar por um banco + autenticação no backend.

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
