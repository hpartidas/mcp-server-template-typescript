# Build stage
FROM node:24-alpine AS builder

WORKDIR /app

# Prisma files must be present before `npm ci` so the postinstall hook
# (`prisma generate`) can find the schema and generate the client.
COPY package*.json ./
COPY prisma ./prisma/
COPY prisma.config.ts ./
RUN npm ci

# Copy source and build (the generated Prisma client is required to type-check)
COPY tsconfig*.json nest-cli.json ./
COPY src ./src/

RUN npm run build

# Production stage
FROM node:24-alpine AS production

WORKDIR /app

# tini as PID 1 so SIGTERM reaches Node and graceful shutdown hooks fire
RUN apk add --no-cache tini

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

# Install production dependencies only. --ignore-scripts skips the postinstall
# `prisma generate` (the prisma CLI is a devDependency and absent here); the
# generated client is copied from the builder stage below instead.
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Copy the generated Prisma client over the freshly installed @prisma/client
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client

# Copy built application
COPY --from=builder /app/dist ./dist

# Set ownership
RUN chown -R nodejs:nodejs /app

USER nodejs

ENV NODE_ENV=production
ENV PORT=3000
# The app binds to 127.0.0.1 by default; inside a container it must listen
# on every interface so the published port reaches it.
ENV HOST=0.0.0.0

EXPOSE 3000

# Liveness probe — uses the dependency-free /health endpoint
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||3000)+'/health',(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
