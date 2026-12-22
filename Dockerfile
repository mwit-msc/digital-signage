# Chromium renders on the server; panels only decode an image.
FROM oven/bun:1.4-debian AS base
WORKDIR /app

# eMudhra intermediate CA compromise (advisory 2026-10-20): take the patched
# Mozilla bundle from a pinned, already-fixed Alpine image. It also bootstraps
# HTTPS for apt, which the base image cannot do without a CA bundle.
COPY --from=alpine:3.23@sha256:21f3e19bafab57a9ff7aa9dd571dac72f868370472c10f450cc0416cc1aca553 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt update \
    && apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt install -y --no-install-recommends \
    chromium ca-certificates curl fonts-liberation fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
# Installing ca-certificates regenerates the bundle, so put the patched one back.
COPY --from=alpine:3.23@sha256:21f3e19bafab57a9ff7aa9dd571dac72f868370472c10f450cc0416cc1aca553 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

# Install production dependencies first (cached unless deps change)
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Application source
COPY server.js ./
COPY lib ./lib
COPY displays.json ./
COPY static ./static

ENV NODE_ENV=production
ENV PORT=3000
ENV CHROMIUM_PATH=/usr/bin/chromium
EXPOSE 3000

# Drop root for runtime (the oven/bun image ships a non-root `bun` user)
USER bun

# Renderer freshness is also reported by /health for monitoring.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD curl -fsS http://localhost:3000/health > /dev/null || exit 1

CMD ["bun", "run", "server.js"]
