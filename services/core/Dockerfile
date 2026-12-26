# syntax=docker/dockerfile:1.7
# AgentRoom core: FastAPI control plane + agent runtime, and it serves the
# Next.js static export at /app from WEB_DIST.
#
# Build context = services/core. The web app comes in as a NAMED context
# called "web" (so this image can serve /app without a second container):
#   docker build -t agentroom-core:dev --build-context web=web services/core
# compose and CI pass it for you (additional_contexts / build-contexts).

ARG PYTHON_VERSION=3.12
ARG NODE_VERSION=22

# ---- 1. build the static web export (web/out) --------------------------------
FROM node:${NODE_VERSION}-alpine AS web-build
WORKDIR /web
# hadolint ignore=DL3022
COPY --from=web package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
# hadolint ignore=DL3022
COPY --from=web . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && test -d out

# ---- 2. install Python deps into a venv ---------------------------------------
FROM python:${PYTHON_VERSION}-slim AS py-build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
WORKDIR /src
COPY requirements.txt ./
RUN pip install -r requirements.txt
COPY . .
# install the agentroom package itself (deps already satisfied above)
RUN pip install --no-deps .

# ---- 3. runtime ---------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/venv/bin:$PATH \
    HOST=0.0.0.0 \
    PORT=8400 \
    WEB_DIST=/srv/web \
    WORKSPACE_ROOT=/data/workspaces
RUN groupadd --system --gid 10001 agentroom \
 && useradd --system --uid 10001 --gid agentroom --home-dir /home/agentroom --create-home agentroom \
 && mkdir -p /data/workspaces /srv/web \
 && chown -R agentroom:agentroom /data
COPY --from=py-build /opt/venv /opt/venv
COPY --from=web-build /web/out /srv/web
WORKDIR /home/agentroom
USER 10001:10001
EXPOSE 8400
VOLUME ["/data"]
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8400/healthz', timeout=3).status == 200 else 1)"]
CMD ["python", "-m", "agentroom", "serve"]
