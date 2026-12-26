# =========================
# STAGE 1 - BUILD
# =========================
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

ARG NEXT_PUBLIC_BACKEND_URL=/api
ENV NEXT_PUBLIC_BACKEND_URL=$NEXT_PUBLIC_BACKEND_URL

COPY . .

RUN npm run build

# =========================
# STAGE 2 - PRODUCTION
# =========================
FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public

RUN chown -R node:node /app
USER node

EXPOSE 3000

CMD ["npx", "next", "start", "-p", "3000"]
