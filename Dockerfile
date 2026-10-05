FROM node:20-alpine

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .

# Porta padrão 7860 (convenção do Hugging Face Spaces).
# No Render/Cloud Run a variável PORT é injetada e sobrepõe esta.
# No docker-compose local o PORT=3000 do compose sobrepõe (fica em :3000).
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
