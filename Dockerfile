# syntax=docker/dockerfile:1
# The ronin image (#235, stage 5): the server, the planner and the local
# runner, with every tool its agents and workers call. compose.yml runs it
# next to Postgres, the Tailscale sidecar and its own Docker (DinD).
#   docker compose build
# What it needs at run time:
#   node and pnpm   ronin itself, and the product repos' scripts an agent runs
#   git and gh      worktrees, pushes and the GitHub CLI the agents use
#   claude, codex   not the agents' programs themselves: ronin installs from npm
#                   the ones each installation uses, in /agents (#1381, agents.json)
#   docker          the CLI and its compose and buildx plugins, talking to the
#                   DinD service over TLS: previews, prototypes, reproductions
#   tailscale       only the CLI, for `tailscale serve` through the sidecar's
#                   socket (the dashboard and the previews' public ports)
#   Chromium        Debian's, for the browser MCP and the screenshots

ARG NODE_IMAGE=node:26-bookworm-slim
ARG PNPM_VERSION=10.33.0

FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION} && npm cache clean --force
WORKDIR /app

# The build: TypeScript into dist/, and the two web apps with Vite.
FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts/dist-aliases.ts ./scripts/
RUN pnpm build

# Only the production dependencies, for the final image: what the pages use
# (React, mermaid, shiki) is already in their bundle, so it's a devDependency.
FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

# The same version as the sidecar's image in compose.yml: its CLI talks to
# that daemon.
FROM tailscale/tailscale:v1.94.1 AS tailscale
FROM docker:29-cli AS docker-cli

FROM base

# What comes from Debian and from gh's repository doesn't change with ronin's
# code: publish.yml takes it from the version before, so an update doesn't
# download it again. This is what makes it new, with its security fixes: the
# week it's published in.
ARG SYSTEM_WEEK=""

# libatomic1: Node 25 and later need it. Node's image brings it since then;
# it's asked for here too, for an agent on a product that downloads another
# Node, whatever NODE_IMAGE is.
# git talks to GitHub over HTTPS with gh's credentials: no ssh. The key of
# gh's repository comes already binary: no gnupg.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git jq libatomic1 procps \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

# --link: these stay the same layers whatever changes above them.
COPY --link --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --link --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --link --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
COPY --link --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscale

# Each version of ronin fixes the ones of Claude Code and Codex: they don't
# update themselves (Codex, by each run's config.toml).
ENV DISABLE_AUTOUPDATER=1

# The browser is Debian's Chromium (#1381), not the one Playwright downloads:
# that one is Google Chrome for Testing with Widevine, which can't be
# published in an image. One Chromium (#311): ronin's Playwright and the
# browser MCP (the override in package.json) both open it by RONIN_CHROMIUM,
# full and headless.
# Its packages are unpacked, not installed, with what they depend on except
# GTK, which would bring Mesa and LLVM (300 MB) for windows nobody opens; nor
# the Vulkan validation layer, for debugging. The fonts, those of a Latin
# page with emoji, go first: without one, fontconfig brings DejaVu.
ENV RONIN_CHROMIUM=/usr/lib/chromium/chromium
RUN set -e; apt-get update; mkdir /tmp/chromium; cd /tmp/chromium; \
  apt-get download chromium chromium-common; \
  deps="$(dpkg-deb -f chromium_*.deb Depends | sed -E 's/, (libgtk-3-0|chromium-common) [^,]*//g')"; \
  apt-get install -y --no-install-recommends fonts-liberation fonts-noto-color-emoji; \
  apt-get satisfy -y --no-install-recommends "$deps"; \
  for deb in *.deb; do dpkg-deb -x "$deb" files; done; \
  rm files/usr/lib/chromium/libVkLayer_khronos_validation.so; \
  cp -r files/usr/lib/chromium /usr/lib/; cp -r files/usr/share/doc/chromium* /usr/share/doc/; \
  cd /; rm -rf /tmp/chromium /var/lib/apt/lists/*
COPY --link --from=deps /app/node_modules ./node_modules
# --chmod: COPY keeps the checkout's modes, and one made with a umask of 077
# left package.json for root alone: node reads it to run anything in /app, so
# no agent could use ronin-act.
COPY --chmod=a+rX package.json pnpm-lock.yaml LICENSE ./
# Debian updates Chromium on its own, apart from Playwright: the build fails
# if this pair can't open a page and take its picture.
RUN node -e "require('playwright').chromium.launch({ channel: 'chromium', executablePath: process.env.RONIN_CHROMIUM }).then(async (b) => { const p = await b.newPage(); await p.setContent('<h1>ronin</h1>'); await p.screenshot(); console.log('Chromium ' + b.version()); await b.close(); }).catch((e) => { console.error(e); process.exit(1); })"

COPY --from=build /app/dist ./dist
COPY --chmod=a+rX prompts ./prompts
# ronin's skills and the agent's client for its actions (#257).
COPY --chmod=a+rX plugin ./plugin
COPY --chmod=755 bin ./bin
# Codex runs each command in a login shell (`bash -lc`), and Debian's
# /etc/profile sets PATH again: what a run puts before it (its tools' bin,
# withToolsPath; /app/bin) was lost (#1124). /etc/profile keeps a PATH it's
# given, and sets its own only without one; the build fails if its line
# `export PATH` isn't there to do it. The agent's commands also go where
# Debian's PATH finds them (#1123).
RUN grep -qx 'export PATH' /etc/profile \
  && sed -i -e '1i _ronin_path="${PATH:-}"' \
    -e '0,/^export PATH$/s//if [ -n "$_ronin_path" ]; then PATH="$_ronin_path"; fi\nexport PATH\nunset _ronin_path/' /etc/profile \
  && ln -s /app/bin/ronin-act /usr/local/bin/ronin-act && ln -s /app/bin/ronin-git /usr/local/bin/ronin-git
# An agent's user can run them: without a run they only say so (exit 2).
RUN out="$(setpriv --reuid 1501 --regid 1501 --clear-groups ronin-act 2>&1 || true)"; \
  case "$out" in *'no tiene acciones'*) ;; *) echo "$out" >&2; exit 1 ;; esac
COPY --chmod=a+rX templates ./templates
# The agents' programs (#1381): which version, the command that runs it, and
# the volume they're installed in. An image of one's own, for a machine that
# doesn't reach npm, brings them: docker compose build --build-arg AGENTS="claude codex"
COPY --chmod=a+r agents.json ./
COPY --chmod=755 docker/agent-program.sh /usr/local/bin/claude
RUN ln -s claude /usr/local/bin/codex
ENV RONIN_AGENTS_DIR=/agents
ARG AGENTS=""
RUN for kind in $AGENTS; do RONIN_AGENTS_DIR=/usr/local/lib/ronin-agents node dist/apps/cli/agent-program.js "$kind" || exit 1; done
COPY --chmod=a+rX .env.example ./
# What an installation without a copy of the repository is run with: its
# compose files and its scripts, always those of its version (scripts/install.sh).
COPY --chmod=a+rX compose.yml compose.local.yml compose.runner.yml LICENSE ./install/
COPY --chmod=755 scripts/image.sh scripts/env-check.sh scripts/init.sh scripts/local.sh scripts/deploy.sh scripts/runner.sh scripts/backup.sh \
  scripts/restore.sh scripts/init-webhooks.sh scripts/repos-list.sh scripts/updates.sh scripts/uninstall.sh ./install/scripts/
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/ronin-entrypoint
# The demo (#1018, compose.demo.yml): its entrypoint, its seed and the
# scripted claude's lines (bin/scripted-claude is in bin/ above).
COPY --chmod=755 docker/demo-entrypoint.sh ./docker/demo-entrypoint.sh
COPY --chmod=a+rX demo ./demo

# What ronin writes next to itself (process.cwd()) goes to the data volume:
# the workers' logs and the slot files of an installation without Postgres.
RUN ln -s /data/logs /app/logs && ln -s /data/.ronin-slots /app/.ronin-slots

# The users agents run as (#257, src/platform/agents/agent-user.ts): not
# root, so ronin's environment, its data and Docker stay out of reach. One
# per run, leased with a uid above this one and wiped when it ends.
ENV RONIN_AGENT_UID_BASE=1500

# RONIN_DOCKER: `ronin init` also asks for the Tailscale sidecar's values.
# IS_SANDBOX: the container runs as root, and Claude Code refuses
# bypassPermissions as root unless told it's in a sandbox — which a
# container with no host socket and its own Docker is.
ENV NODE_ENV=production \
    RONIN_DOCKER=1 \
    IS_SANDBOX=1

ENTRYPOINT ["ronin-entrypoint"]
CMD ["server"]
