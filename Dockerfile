# SHARIK-LAYLA in a container: one image for the control process, the workers, the migration and
# the web app. The role is the first argument of scripts/docker-entrypoint.sh (see docker-compose.yml,
# profile "night").

# The web app (web/): built here, so the final image carries only its build and runtime packages.
FROM node:22-bookworm-slim AS web-build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /web
COPY web/package.json web/package-lock.json web/tsconfig.base.json ./
COPY web/shared/package.json shared/
COPY web/server/package.json server/
COPY web/client/package.json client/
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# git, curl and the usual tools, then the GitHub CLI from its official apt repository.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates curl bash procps \
    && mkdir -p -m 755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# The folders the compose file puts named volumes on. They are created here, owned by `node`, so a
# new volume starts writable for the unprivileged user.
RUN mkdir -p /app/runs /data/target /data/web /home/node/tirion-home \
    && chown -R node:node /app /data /home/node

USER node
ENV HOME=/home/node
ENV PATH="/home/node/.local/bin:/home/node/.tirion/bin:${PATH}"

# The tirion CLI, installed as `node` and put on PATH. The build stops here when it is not found.
RUN curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh -s -- --no-app \
    && command -v tirion

# The shared secrets volume (keys generated on the first start, scripts/docker-entrypoint.sh).
RUN mkdir -p -m 700 /data/secrets

WORKDIR /app

COPY --chown=node:node package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev

COPY --chown=node:node src ./src
COPY --chown=node:node config ./config
COPY --chown=node:node prompts ./prompts
COPY --chown=node:node db ./db
COPY --chown=node:node scripts ./scripts
COPY --from=web-build --chown=node:node /web /app/web

# A checkout on Windows may have CRLF line ends, which bash cannot run.
RUN sed -i 's/\r$//' scripts/*.sh

ENTRYPOINT ["bash", "/app/scripts/docker-entrypoint.sh"]
CMD ["worker"]
