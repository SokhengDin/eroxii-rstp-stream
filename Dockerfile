ARG BUN_VERSION=1.4

FROM oven/bun:${BUN_VERSION}-alpine AS frontend-builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY index.html vite.config.js postcss.config.js tailwind.config.js ./
COPY public ./public
COPY src ./src
RUN bun --bun run build

FROM oven/bun:${BUN_VERSION}-alpine
RUN apk add --no-cache ffmpeg tini su-exec libcap \
 && setcap cap_net_bind_service=+ep "$(readlink -f "$(command -v bun)")"
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/app/data
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production && rm -rf /root/.bun/install/cache
COPY serve.js ./
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --from=frontend-builder /app/dist ./dist
RUN mkdir -p /app/data

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-80}/api/health" >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["bun", "serve.js"]
