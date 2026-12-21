# TradingForge v4 — Standalone Node 24 + SQLite WAL (Zero Native Compilation!)
FROM node:24-alpine AS builder
WORKDIR /app

COPY apps/api/package.json apps/api/package-lock.json* ./apps/api/
RUN cd apps/api && npm install --no-audit --no-fund

COPY apps/api ./apps/api
RUN cd apps/api && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8000
ENV HOST=0.0.0.0
ENV DB_PATH=/app/data/trading-forge.sqlite

COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY apps/web ./apps/web
COPY ea ./ea

RUN mkdir -p /app/data

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/api/v1/health >/dev/null 2>&1 || exit 1

CMD ["node", "apps/api/dist/server.js"]
