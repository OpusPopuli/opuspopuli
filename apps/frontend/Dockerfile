FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

# Install dependencies only when needed
FROM base AS deps
# Check https://github.com/nodejs/docker-node/tree/b4117f9333da4138b03a546ec926ef50a31506c3#nodealpine to understand why libc6-compat might be needed.
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Install from the workspace lockfile, as CI does, so the image builds with
# the same versions every day. Installing without it re-resolved every range
# to whatever was newest at build time and ignored the root pnpm.overrides,
# so a new prettier or react-hooks release broke the image's lint with no
# change to this repo. The frontend has no workspace: dependencies, so only
# the root manifests and its own are needed, and .npmrc (GitHub Packages, for
# the backend's @opuspopuli/regions) is not.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/frontend/package.json ./apps/frontend/

RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile --filter frontend...

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app
COPY --from=deps /app ./
COPY apps/frontend/ ./apps/frontend/
# The one file the frontend imports from outside itself (lib/commitments.ts):
# the commitments version, shared with the backend.
COPY packages/common/src/commitments-version.json ./packages/common/src/

# Resolve asset symlinks: replace dangling symlinks with actual directories
# (public/logos, public/icons, public/favicons symlink to ../../../assets/ which is outside Docker context)
WORKDIR /app/apps/frontend
RUN rm -f public/logos public/icons public/favicons public/social
COPY assets/logos/ ./public/logos/
COPY assets/icons/ ./public/icons/
COPY assets/favicons/ ./public/favicons/
COPY assets/social/ ./public/social/

# Next.js collects completely anonymous telemetry data about general usage.
# Learn more here: https://nextjs.org/telemetry
ENV NEXT_TELEMETRY_DISABLED=1
# Enable standalone output for Docker (Cloudflare Pages builds without this)
ENV NEXT_OUTPUT=standalone

# Next.js bakes NEXT_PUBLIC_* vars at build time — accept them as build args
ARG NEXT_PUBLIC_GRAPHQL_URL=http://localhost:3200/api
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3200
ARG NEXT_PUBLIC_HMAC_CLIENT_ID=frontend
ARG NEXT_PUBLIC_HMAC_SECRET=dev-frontend-secret-key-change-in-production
# The landing county (#1561); empty opens on the region's first county.
ARG NEXT_PUBLIC_DEFAULT_COUNTY_FIPS=
ENV NEXT_PUBLIC_GRAPHQL_URL=$NEXT_PUBLIC_GRAPHQL_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_HMAC_CLIENT_ID=$NEXT_PUBLIC_HMAC_CLIENT_ID
ENV NEXT_PUBLIC_HMAC_SECRET=$NEXT_PUBLIC_HMAC_SECRET
ENV NEXT_PUBLIC_DEFAULT_COUNTY_FIPS=$NEXT_PUBLIC_DEFAULT_COUNTY_FIPS

RUN pnpm build

# Production image, copy all the files and run next
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
# Uncomment the following line in case you want to disable telemetry during runtime.
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# In a workspace, standalone output mirrors the monorepo layout: the server
# is at apps/frontend/server.js, beside a root node_modules it traced.
# https://nextjs.org/docs/app/api-reference/config/next-config-js/output
COPY --from=builder --chown=nextjs:nodejs /app/apps/frontend/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/frontend/.next/static ./apps/frontend/.next/static
COPY --from=builder /app/apps/frontend/public ./apps/frontend/public

USER nextjs

EXPOSE 3000

ENV PORT=3000

# server.js is created by next build from the standalone output
ENV HOSTNAME="0.0.0.0"

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "apps/frontend/server.js"]
