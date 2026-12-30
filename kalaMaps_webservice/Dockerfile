# ===========================================
# Build Stage
# ===========================================
FROM node:26-alpine AS builder
WORKDIR /app

# 1. Install system dependencies
RUN apk add --no-cache \
    python3 \
    make \
    g++

# 2. Copy package files first for better caching
COPY package.json package-lock.json* ./

# 3. Install npm dependencies (exactly the lockfile, as the runtime stage does)
RUN npm ci

# 4. Copy the rest of the files
COPY . .

# 5. Build the application
RUN npm run build

# ===========================================
# Production Stage
# ===========================================
FROM node:26-alpine
WORKDIR /app

# 1. Copy package files
COPY package.json package-lock.json* ./

# 2. Install production dependencies
RUN npm ci --omit=dev

# 3. Copy built files from builder with correct ownership
COPY --from=builder /app/build ./build
# The day of the demo data's taxis (lib/server/demoTaxi.ts).
COPY --from=demo people/taxi.csv.gz ./demo/

# 4. Set environment variables
ENV NODE_ENV=production \
    PORT=3000 \
    NODE_OPTIONS=--max_old_space_size=4096

# 5. Create non-root user and set permissions for runtime files
RUN addgroup -S appuser && \
    adduser -S -G appuser appuser && \
    chown -R appuser:appuser /app/build

USER root
RUN apk add --no-cache wget
USER appuser

# 6. Health check - using wget with a timeout and fail fast
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD wget -T 5 -q -O /dev/null http://localhost:${PORT}/api/health || exit 1

EXPOSE ${PORT}
CMD ["node", "build/server.js"]
