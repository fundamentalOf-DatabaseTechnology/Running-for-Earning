# syntax=docker/dockerfile:1
# Express API (Node 22). Build context: repository root.

# ---- 1. build: compile TypeScript -> dist/server (also copies schema.sql + dw-schema.sql)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.server.json ./
COPY src/server ./src/server
RUN npm run build:server

# ---- 2. deps: production dependencies only
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- 3. runtime
FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist/server ./dist/server
# The ETL CLI (scripts/etl.ts) runs through tsx (a production dependency) and imports src/server.
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node src/server ./src/server
USER node
EXPOSE 4000
# Any HTTP response (even the API's JSON 404) means the process is up and listening.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/').then(()=>process.exit(0),()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
