# syntax=docker/dockerfile:1

# ---- Stage 1: Build all workspaces (shared, backend, frontend) ----
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/backend/package.json apps/backend/tsconfig.json ./apps/backend/
COPY apps/frontend/package.json apps/frontend/tsconfig.json ./apps/frontend/

RUN npm ci

COPY packages/shared ./packages/shared
COPY apps/backend ./apps/backend
COPY apps/frontend ./apps/frontend

# Keep VITE_API_BASE_URL empty so the compiled SPA uses same-origin requests.
ENV VITE_API_BASE_URL=
RUN npm run build

# ---- Stage 2: Minimal production runtime (no devDependencies, no secrets) ----
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=10000
ENV DATASET_DIR=/app/data
ENV FRONTEND_DIST_DIR=/app/apps/frontend/dist
ENV SERVE_FRONTEND=true

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/

RUN npm ci --omit=dev && npm cache clean --force

# Compiled artifacts + migrations + verbatim dataset
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/backend/dist ./apps/backend/dist
COPY --from=builder /app/apps/frontend/dist ./apps/frontend/dist
COPY apps/backend/drizzle ./apps/backend/drizzle
COPY data ./data

USER node
EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Applies pending Drizzle migrations and runs idempotent catalogue seed (120 restaurants, 3,000 dishes)
# before starting the HTTP server. Neither step destroys existing user/order data.
CMD ["sh", "-c", "node apps/backend/dist/db/migrate.js && node apps/backend/dist/db/seed.js && node apps/backend/dist/server.js"]
