# One image for the whole monorepo. The running container picks which service
# to start from ELOQUENT_SERVICE (see docker/entrypoint.sh). Each service is
# installed against its own lockfile rather than a shared workspace, so their
# differing dependency versions never collide.

FROM node:22

WORKDIR /app

# systemd-journal-remote is the slimmest set of binaries that bundles journalctl
# and libsystemd0 so the tail service (lib/tail) can read /var/log/journal/*
# mounted from the host. No service manager is started in the container.
RUN apt-get update \
  && apt-get install -y --no-install-recommends systemd-journal-remote \
  && rm -rf /var/lib/apt/lists/*

# Install per-service dependencies first for layer caching.
COPY lib/polls/package.json lib/polls/package-lock.json lib/polls/
RUN cd lib/polls && npm ci

COPY lib/complete/package.json lib/complete/package-lock.json lib/complete/
RUN cd lib/complete && npm ci

COPY lib/surfaces/package.json lib/surfaces/package-lock.json lib/surfaces/
RUN cd lib/surfaces && npm ci

COPY lib/account/package.json lib/account/package-lock.json lib/account/
RUN cd lib/account && npm ci

# agents depends on surfaces (file: link), so surfaces sources must be present
# before npm ci resolves the local dependency.
COPY lib/surfaces/ lib/surfaces/
COPY lib/agents/package.json lib/agents/package-lock.json lib/agents/
RUN cd lib/agents && npm ci

# models also consumes surfaces via file: link — surfaces sources are already
# present from the agents stage above.
COPY lib/models/package.json lib/models/package-lock.json lib/models/
RUN cd lib/models && npm ci

# tail also consumes surfaces via file: link.
COPY lib/tail/package.json lib/tail/package-lock.json lib/tail/
RUN cd lib/tail && npm ci

# lookup also consumes surfaces via file: link.
COPY lib/lookup/package.json lib/lookup/package-lock.json lib/lookup/
RUN cd lib/lookup && npm ci

# list also consumes surfaces via file: link.
COPY lib/list/package.json lib/list/package-lock.json lib/list/
RUN cd lib/list && npm ci

# Copy sources and build each service.
#
# Build order matters: polls, complete, account, and agents all import the
# compiled output of surfaces (eloquentsurfaces/dist/...). Surfaces must be
# tsc'd first so its dist/*.d.ts files exist by the time the consumers run.
COPY . .
RUN cd lib/surfaces && npm run build
RUN cd lib/polls && npm run build
RUN cd lib/complete && npm run build
RUN cd lib/account && npm run build
RUN cd lib/agents && npm run build
RUN cd lib/models && npm run build
RUN cd lib/tail && npm run build
RUN cd lib/lookup && npm run build
RUN cd lib/list && npm run build

ENV PORT=3000 NODE_ENV=production
EXPOSE 3000
ENTRYPOINT ["/app/docker/entrypoint.sh"]
