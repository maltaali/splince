# syntax=docker/dockerfile:1

# Everything the image needs is platform-independent JavaScript, so both build
# stages run natively and multi-arch builds need no emulation.
FROM --platform=$BUILDPLATFORM node:26-alpine AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY desktop/package.json desktop/

FROM manifests AS web
RUN npm ci --workspace web --include-workspace-root --no-audit --no-fund
COPY . .
RUN npm run build

FROM manifests AS server
RUN npm ci --workspace server --omit=dev --no-audit --no-fund && mkdir /data

FROM node:26-alpine
LABEL org.opencontainers.image.source="https://github.com/maltaali/splince" \
      org.opencontainers.image.description="Splince, an end-to-end encrypted messenger" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
WORKDIR /app
COPY --from=server /app ./
COPY server server
COPY shared shared
COPY --from=web /app/web/dist web/dist
COPY --from=server --chown=node:node /data /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/src/main.ts"]
