# ── build stage ──────────────────────────────────────────────────────────────
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ── runtime stage ─────────────────────────────────────────────────────────────
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json* ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace server --include-workspace-root --no-audit --no-fund
COPY server/ server/
COPY --from=build /app/client/dist client/dist

ENV PORT=8080 \
    DATA_DIR=/data
VOLUME /data
EXPOSE 8080
CMD ["node", "server/src/index.js"]
