# Builds the ccall.datanauten.de fork inside the Astra cluster (binary build).
FROM docker.io/library/node:24-alpine AS builder
RUN apk add --no-cache git && corepack enable
WORKDIR /src
COPY . .
ENV CI=true
RUN pnpm install --frozen-lockfile
# Type check and run the tests covering this fork's changes
RUN pnpm exec tsc && pnpm exec vitest run --project unit \
    src/grid/FreedomLayout.test.ts src/state/layoutMedia.test.ts \
    src/state/LayoutSwitchViewModel.test.ts
RUN NODE_OPTIONS=--max-old-space-size=8192 pnpm exec vite build
WORKDIR /src/dist
RUN find . -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.wasm' -o -name '*.map' \) -exec gzip -k {} \;

FROM docker.io/nginxinc/nginx-unprivileged:alpine-slim
COPY --from=builder /src/dist /app
COPY config/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/astra/config.json /app/config.json
