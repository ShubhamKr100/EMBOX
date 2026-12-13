FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY apps apps
RUN npm ci
COPY shared shared
COPY scripts scripts
COPY migrations migrations
RUN npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.json ./
COPY --from=build /app/apps apps
RUN npm ci --omit=dev
COPY --from=build /app/shared shared
COPY --from=build /app/scripts scripts
COPY --from=build /app/migrations migrations
USER node

