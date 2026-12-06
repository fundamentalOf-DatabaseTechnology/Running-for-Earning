# syntax=docker/dockerfile:1
# React SPA built by Vite, served by nginx. Build context: repository root.

# ---- 1. build: vite build -> dist/client
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json postcss.config.js tailwind.config.ts ./
COPY src/client ./src/client
# Empty = same origin: the browser calls /api on nginx, which proxies it to the server.
ARG VITE_API_BASE=
ENV VITE_API_BASE=${VITE_API_BASE}
RUN npm run build:client

# ---- 2. runtime: static files + /api reverse proxy
FROM nginx:1.27-alpine AS runtime
# Rendered to /etc/nginx/conf.d/default.conf by the image's entrypoint (envsubst) at container start.
COPY docker/nginx.conf /etc/nginx/templates/default.conf.template
# API_UPSTREAM: host:port of the Express server. The default matches docker-compose; Render overrides it.
# NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 makes the entrypoint export NGINX_LOCAL_RESOLVERS from /etc/resolv.conf.
ENV API_UPSTREAM=server:4000 \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY --from=build /app/dist/client /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
