FROM node:24-bookworm-slim AS builder

WORKDIR /app

ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig.json tsconfig.main.json tsconfig.server.json tsconfig.renderer.json ./
COPY src ./src

RUN npm run typecheck && npm run build:server && npm run build:renderer

FROM node:24-bookworm-slim AS runtime

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-client ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data/pots-ui /mnt/host-ssh /.pots \
  && chmod 0700 /data/pots-ui

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/dist/renderer ./dist/renderer

ENV NODE_ENV=production \
    POTS_UI_HOST=0.0.0.0 \
    POTS_UI_PORT=18148 \
    POTS_UI_USER_DATA_DIR=/data/pots-ui \
    POTS_UI_SSH_DIR=/mnt/host-ssh

EXPOSE 18148

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.POTS_UI_PORT || '18148') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist-server/server/index.js"]
