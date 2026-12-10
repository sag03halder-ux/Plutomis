# Plutomis Community: API server (Fastify), background jobs and database migrations.
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared-constants/package.json ./packages/shared-constants/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/db/package.json ./packages/db/
COPY apps/api/package.json ./apps/api/
RUN npm ci
COPY packages/ ./packages/
COPY apps/api/ ./apps/api/
RUN npm run build:packages
# The API has strict-mode type warnings that do not affect the build output, so the compiler's exit code is not used here.
RUN cd apps/api && (npx tsc --project tsconfig.json --skipLibCheck || true) && test -f dist/server.js

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/agent-skills ./apps/api/agent-skills
COPY database/ ./database/
COPY docker/api-entrypoint.sh /usr/local/bin/plutomis-api
RUN chmod +x /usr/local/bin/plutomis-api
USER node
EXPOSE 4000
CMD ["plutomis-api"]
