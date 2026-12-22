# Stage 1: Build frontend static bundle (dist/ + public/audio/)
# Use Debian slim (glibc) for TypeScript 7 / Rolldown / LightningCSS native bindings
FROM node:22-bookworm-slim AS frontend
WORKDIR /src

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts ./
COPY data ./data
COPY public ./public
COPY src ./src
RUN npm run build

# Stage 2: Build pure-Go backend binary (zero CGO)
FROM golang:1.26-alpine AS backend
ARG GOPROXY=https://goproxy.cn,https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}
WORKDIR /src/server

COPY server/go.mod server/go.sum ./
RUN go mod download

COPY server/cmd ./cmd
COPY server/internal ./internal
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/owland-server ./cmd/server

# Stage 3: Minimal runtime image
FROM alpine:3.21
RUN apk add --no-cache tzdata ca-certificates wget

ENV TZ=Asia/Shanghai \
    OWLAND_ADDR=:18947 \
    OWLAND_DB_PATH=/app/runtime/owland.db \
    OWLAND_DATA_DIR=/app/data \
    OWLAND_WEB_DIR=/app/dist \
    OWLAND_COOKIE_SECURE=false

WORKDIR /app
COPY --from=backend /out/owland-server /app/owland-server
COPY --from=frontend /src/dist /app/dist
COPY data /app/data
RUN mkdir -p /app/runtime

EXPOSE 18947

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:18947/api/health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/app/owland-server"]
