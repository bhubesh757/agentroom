# syntax=docker/dockerfile:1.7
# Standalone web option: the Next.js static export (basePath /app) on unprivileged nginx.
# Normally core serves /app itself; use this image only to run the web tier apart.
#   docker build -t agentroom-web:dev web
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /web
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && test -d out
# nginx config for the static export (basePath /app, trailingSlash)
# hadolint ignore=SC2016
RUN printf '%s\n' \
  'server {' \
  '    listen 3000;' \
  '    server_name _;' \
  '    root /usr/share/nginx/html;' \
  '    server_tokens off;' \
  '    add_header X-Content-Type-Options nosniff always;' \
  '    add_header X-Frame-Options DENY always;' \
  '    add_header Referrer-Policy same-origin always;' \
  '    location = /healthz { access_log off; default_type application/json; return 200 "{\"ok\":true}"; }' \
  '    location = / { return 302 /app/; }' \
  '    location /app/ { try_files $uri $uri.html $uri/index.html /app/index.html; }' \
  '    location /app/_next/static/ { expires 1y; add_header Cache-Control "public, immutable"; }' \
  '}' > /nginx.conf

FROM nginxinc/nginx-unprivileged:1.27-alpine
# basePath is /app, so the export lives under /app on disk too.
COPY --from=build /web/out /usr/share/nginx/html/app
COPY --from=build /nginx.conf /etc/nginx/conf.d/default.conf
USER 101
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
