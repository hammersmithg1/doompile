FROM node:22.18.0-bookworm-slim AS codex
WORKDIR /opt/agent
COPY infra/agent/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && node node_modules/@anthropic-ai/claude-code/install.cjs \
    && ./node_modules/.bin/codex --version && ./node_modules/.bin/claude --version \
    && rm -rf node_modules/@anthropic-ai/claude-code-linux-*-musl

FROM node:22.18.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS builder
COPY . .
ARG DOOMPILE_BUILD_COMMIT=development
ENV DOOMPILE_BUILD_COMMIT=$DOOMPILE_BUILD_COMMIT
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
RUN node scripts/build-ops.mjs

FROM node:22.18.0-bookworm-slim AS runtime
ARG DOOMPILE_BUILD_COMMIT=development
ENV DOOMPILE_BUILD_COMMIT=$DOOMPILE_BUILD_COMMIT
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 DOOMPILE_DATA_DIR=/data
WORKDIR /app
COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=node:node /app/.ops-build/ ./infra/
COPY --from=codex /opt/agent /opt/agent
COPY infra/agent/bridge.mjs infra/agent/codex.mjs infra/agent/repair.mjs infra/agent/project.mjs infra/agent/claude.mjs infra/agent/limits.mjs infra/agent/mcp-session.mjs /opt/agent/
# The slim image omits a system CA bundle. Use the same public roots as
# the pinned Node runtime for native HTTPS clients in the Codex container.
RUN mkdir -p /etc/ssl/certs && node -e "require('fs').writeFileSync('/etc/ssl/certs/ca-certificates.crt',require('tls').rootCertificates.join('\n')+'\n')"
RUN mkdir -p /data /run/doompile && chown node:node /data /run/doompile
USER node
WORKDIR /app/apps/web
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
