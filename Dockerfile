# Cloud Run image of the consumer: a single bundled file on a distroless base
# (no shell, no package manager, runs as non-root).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/functions/package.json packages/functions/
COPY packages/consumer/package.json packages/consumer/
RUN npm ci --ignore-scripts
COPY packages ./packages
RUN npm run build:consumer

FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=build /app/packages/consumer/dist/server.mjs ./server.mjs
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["server.mjs"]
