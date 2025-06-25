# ===========================================
# Build Stage
# ===========================================
FROM node:20-alpine AS builder
WORKDIR /app

# 1. Install system dependencies
RUN apk add --no-cache \
    python3 \
    make \
    g++

# 2. Copy package files first for better caching
COPY package.json package-lock.json* ./

# 3. Install pnpm and all dependencies
RUN npm install

# 4. Copy the rest of the files
COPY . .

# 5. Build the application
RUN npm run build

# ===========================================
# Production Stage
# ===========================================
FROM node:20-alpine
WORKDIR /app

# 1. Copy package files
COPY package.json package-lock.json* ./

# 2. Install production dependencies only
RUN npm ci --omit=dev

# 3. Copy built files from builder
COPY --from=builder /app/build ./build

# 4. Set environment variables
ENV NODE_ENV=production \
    PORT=3000 \
    NODE_OPTIONS=--max_old_space_size=4096

# 5. Create non-root user
RUN addgroup -S appuser && \
    adduser -S -G appuser appuser && \
    chown -R appuser:appuser /app

USER appuser

# 6. Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:${PORT}/api/health || exit 1

EXPOSE ${PORT}
CMD ["node", "build/server.js"]
