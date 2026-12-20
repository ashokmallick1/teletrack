FROM node:22.14-alpine AS builder

WORKDIR /app

COPY package*.json ./
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/api-client/package*.json ./packages/api-client/
COPY services/api/package*.json ./services/api/

RUN npm ci

COPY packages/shared-types ./packages/shared-types
COPY packages/api-client ./packages/api-client
COPY services/api ./services/api

RUN npm run build --workspace=@teletrack/shared-types \
  && npm run build --workspace=@teletrack/api-client \
  && npm run build --workspace=@teletrack/api

FROM node:22.14-alpine AS runtime

RUN addgroup -S teletrack && adduser -S -G teletrack teletrack
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

COPY package*.json ./
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/api-client/package*.json ./packages/api-client/
COPY services/api/package*.json ./services/api/

RUN npm ci --omit=dev --workspace=@teletrack/shared-types --workspace=@teletrack/api-client --workspace=@teletrack/api

COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/api-client/dist ./packages/api-client/dist
COPY --from=builder /app/services/api/dist ./services/api/dist

RUN mkdir -p /app/services/api/data /app/services/api/uploads \
  && chown -R teletrack:teletrack /app

WORKDIR /app/services/api
USER teletrack

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
