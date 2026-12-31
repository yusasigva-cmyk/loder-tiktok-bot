FROM node:22-bookworm-slim

# Install FFmpeg (includes ffprobe) and CA certificates for HTTPS upstream streams
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy npm manifests first for deterministic layer caching
COPY package.json package-lock.json ./

# Clean, reproducible install including tsx/vite/typescript (needed to build and run server.ts on Node 22)
RUN npm ci --include=dev --no-audit --no-fund

# Copy source files (data/, .env*, node_modules/ excluded via .dockerignore)
COPY . .

# Build frontend dist/ so server.ts can serve static fallback if accessed directly
RUN npm run build

# Ensure persistent volume mount directory exists
RUN mkdir -p /data/recordings/files /data/recordings/segments /data/recordings/thumbs /data/recordings/chats

ENV NODE_ENV=production
ENV PORT=3000
ENV RECORDINGS_DATA_DIR=/data/recordings

EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
