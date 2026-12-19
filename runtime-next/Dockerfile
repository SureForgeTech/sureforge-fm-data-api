# Build from the root of a copied portal release.
FROM node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /portal/runtime-next
RUN chown node:node /portal/runtime-next \
    && install -d -m 0700 -o node -g node /portal/.fmweb-intake-state
COPY --chown=node:node runtime-next/package.json runtime-next/package-lock.json ./
COPY --chown=node:node runtime-next/shared/package.json ./shared/
USER node
RUN npm ci --ignore-scripts --no-audit --no-fund --include=optional
COPY --chown=node:node runtime-next/next.config.ts runtime-next/next-env.d.ts runtime-next/proxy.ts runtime-next/tsconfig.json ./
COPY --chown=node:node runtime-next/app/ ./app/
COPY --chown=node:node runtime-next/lib/ ./lib/
COPY --chown=node:node runtime-next/shared/src/ ./shared/src/
COPY --chown=node:node portal.meta.json /portal/
COPY --chown=node:node workspaces.json /portal/
COPY --chown=node:node intake-embeddings.json /portal/
COPY --chown=node:node intakes/ /portal/intakes/
COPY --chown=node:node intake-layouts/ /portal/intake-layouts/
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund
ENV NODE_ENV=production
EXPOSE 3000
CMD ["./node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
