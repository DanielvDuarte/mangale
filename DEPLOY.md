# Deploy — acessar o MangáLê pelo celular

O app é **stateless** (sem banco; favoritos ficam no navegador), então qualquer
host de container serve. Abaixo, os dois caminhos mais simples e grátis.

> ⚠️ Os planos grátis e detalhes destes serviços mudam com frequência — confirme
> os termos atuais de cada um antes de publicar. No grátis o **primeiro acesso é
> lento** (o container "acorda", ~30s). E lembre: link público fica acessível a
> quem tiver a URL — mantenha discreta.

---

## Opção 1 — Render (mais fácil; pede cadastro, sem cartão no Free)

1. Suba este repositório no GitHub.
2. Em [render.com](https://render.com): **New → Blueprint** e aponte pro repo
   (ele lê o `render.yaml`). Ou **New → Web Service** → conecta o repo → ele
   detecta o `Dockerfile` → escolha a instância **Free**.
3. Publica e te dá uma URL `https://mangale.onrender.com`.
4. Abre no celular. ✅

A porta é automática: a Render injeta `PORT` e o `server.js` já lê de
`process.env.PORT`.

---

## Opção 2 — Hugging Face Spaces (⚠️ hoje exige plano pago)

> Em 2026 o Hugging Face passou a cobrar (plano PRO) pelos Spaces do tipo **Docker**; só o tipo
> **Static** é grátis, e ele não roda o servidor Node deste projeto. Use só se tiver o PRO.

1. [huggingface.co/new-space](https://huggingface.co/new-space) → **SDK: Docker**
   (template em branco).
2. Envie os arquivos deste projeto pro repo do Space (via web ou `git push`).
3. O `Dockerfile` já expõe a porta **7860** (padrão do HF), então roda direto.
4. No topo do `README.md` **do Space**, garanta a frontmatter abaixo (o HF usa
   pra rotear a porta):

   ```yaml
   ---
   title: MangaLe
   sdk: docker
   app_port: 7860
   ---
   ```

5. A URL fica `https://SEU_USUARIO-mangale.hf.space`. Abre no celular. ✅

---

## Opção 3 — Google Cloud Run (mais robusto; pede cartão)

```bash
gcloud run deploy mangale --source . --allow-unauthenticated --region=us-central1
```
Escala a zero (fica ~grátis pra uso pessoal). `PORT` é injetado pelo Cloud Run.

---

## Rodar local (continua em :3000)

```bash
docker compose up --build        # http://localhost:3000
```
O `docker-compose.yml` fixa `PORT=3000`, independente do padrão 7860 do Dockerfile.
