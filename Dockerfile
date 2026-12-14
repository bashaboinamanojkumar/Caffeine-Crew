# syntax=docker/dockerfile:1.7
#
# Personal Agents Hackathon boilerplate — one image, three build stages.
#
#   runner  the web app (small: Next.js standalone output). Default target: `./run.sh`.
#   test    source + dependencies only, for `./eval.sh` (offline evals and unit tests, no network)
#   cli     full dependencies, so `npm run chore|eval|connect|doctor` work in the container
#           (`docker compose --profile cli run --rm cli npm run chore -- pay-electric-bill`).
#
# The image holds no secrets. Every key is read from the environment at run time, so the
# same image serves a mocked demo and a live run.
#
# Everything here is airgapped by default: telemetry is off, and no build step phones home.

# `NODE_IMAGE` can be overridden to dodge a Docker Hub rate limit:
#   NODE_IMAGE=public.ecr.aws/docker/library/node:24-alpine ./run.sh
ARG NODE_IMAGE=node:24-alpine
FROM ${NODE_IMAGE} AS base
# Next.js telemetry off in the image, for every stage.
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN apk add --no-cache libc6-compat

# --- Dependencies -------------------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# --- Tests and offline evals (./eval.sh) -------------------------------------------------
# Source + full dependencies, no Next.js build, no secrets. Run it with --network none.
FROM base AS test
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV DATA_DIR=/tmp/data
CMD ["./node_modules/.bin/vitest", "run"]

# --- Build --------------------------------------------------------------------------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# No secrets are needed to build; every key is read at run time.
RUN npm run build

# --- Web app (default) --------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATA_DIR=/data
RUN addgroup -S nodejs -g 1001 && adduser -S nextjs -u 1001
# Next.js standalone output: the server plus only the traced runtime dependencies.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
# The JSON store (lib/store.ts) lives here; mount a volume so runs survive a restart.
RUN mkdir -p /data && chown nextjs:nodejs /data
USER nextjs
EXPOSE 3000
# Standalone entrypoint. Do not run `next start` here: it refuses standalone output.
CMD ["node", "server.js"]

# --- CLI (chores from the terminal) -------------------------------------------------
FROM builder AS cli
ENV NODE_ENV=production \
    DATA_DIR=/data
RUN mkdir -p /data
WORKDIR /app
CMD ["npm", "run", "doctor"]
