FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production EMBED_CACHE_DIR=/app/models
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Bake the local embedding model (about 130 MB) into the image, so the first upload does not
# wait for a download and the container needs no internet access for embeddings.
RUN node dist/warmup.js && mkdir -p /data/uploads && chown -R node:node /data /app/models
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
