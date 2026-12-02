# syntax=docker/dockerfile:1.7
# Production dependencies are pure JS today, so install on BUILDPLATFORM to
# avoid running pnpm under QEMU during arm64 release builds.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS builder
WORKDIR /app
RUN corepack enable
COPY patches ./patches
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
COPY . .
RUN pnpm build
RUN CI=true pnpm prune --prod

FROM node:24-bookworm-slim AS runtime
LABEL io.modelcontextprotocol.server.name="io.github.enthouan/trello-mcp"
WORKDIR /app
ENV NODE_ENV=production \
    TRANSPORT=http \
    PORT=3000
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
# Stdio health is process liveness; its client performs protocol checks. HTTP
# deployments probe their configured host and port. Neither path contacts Trello.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/index.js"]
