FROM node:18-alpine AS base

# Install openssl for Prisma
RUN apk add --no-cache openssl

WORKDIR /app

# Copy dependency files
COPY package.json package-lock.json* ./

# Install dependencies
RUN npm ci

# Copy the rest of the application code
COPY . .

# Generate Prisma Client (uncomment if Prisma schema is present)
# RUN npx prisma generate

# Build the Remix application
RUN npm run build

# Production Stage
FROM node:18-alpine AS runner

RUN apk add --no-cache openssl

WORKDIR /app

ENV NODE_ENV=production

# Copy built files and dependencies from the base stage
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/build ./build
COPY --from=base /app/package.json ./package.json
COPY --from=base /app/public ./public

# (Optional) Copy Prisma schema and generated client if needed in production
# COPY --from=base /app/prisma ./prisma

EXPOSE 3000

CMD ["npm", "run", "start"]
