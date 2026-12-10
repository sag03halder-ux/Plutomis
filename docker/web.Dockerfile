# Plutomis Community: web app (React, built with Vite) and the small server that serves it and forwards /api to the API.
FROM node:20-alpine AS builder
# The address of your installation. The browser extension is built for it, so set it at build time.
ARG APP_URL=http://localhost:3000
ARG VITE_GOOGLE_CLIENT_ID=""
ENV VITE_API_URL=""
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
WORKDIR /app
# Shared packages (constants and types) used by the web app
COPY package.json package-lock.json ./
COPY packages/shared-constants/package.json ./packages/shared-constants/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/db/package.json ./packages/db/
COPY apps/api/package.json ./apps/api/
RUN npm ci --ignore-scripts
COPY packages/ ./packages/
RUN npm run build --workspace=@plutomis/shared-constants && npm run build --workspace=@plutomis/shared-types
# Web app dependencies
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/
RUN cd apps/web && npm ci --legacy-peer-deps
RUN mkdir -p apps/web/node_modules/@plutomis && \
    ln -sfn /app/packages/shared-constants apps/web/node_modules/@plutomis/shared-constants && \
    ln -sfn /app/packages/shared-types apps/web/node_modules/@plutomis/shared-types
COPY apps/web/ ./apps/web/
# The meeting-notes browser extension, offered for download inside the app
COPY extension/meeting-notes ./extension/meeting-notes
RUN cd extension/meeting-notes && PLUTOMIS_API_URL=$APP_URL PLUTOMIS_APP_URL=$APP_URL node scripts/build.mjs --copy-to /app/apps/web/public/downloads
RUN cd apps/web && rm -rf dist dist-server && npx vite build && npx tsc --project tsconfig.server.json

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV API_TARGET=http://api:4000
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --omit=dev --legacy-peer-deps --ignore-scripts
COPY --from=builder /app/apps/web/dist-server ./
COPY --from=builder /app/apps/web/dist ./public
USER node
EXPOSE 3000
CMD ["node", "server/server.js"]
