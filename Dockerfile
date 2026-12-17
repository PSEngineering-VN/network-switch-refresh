FROM node:22-alpine AS gitinfo
WORKDIR /src
RUN apk add --no-cache git
COPY .git ./.git
RUN git rev-parse --short HEAD > /COMMIT 2>/dev/null || echo unknown > /COMMIT
RUN date -u +%Y-%m-%dT%H:%M:%SZ > /BUILT_AT

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY src ./src
COPY public ./public
COPY samples ./samples
COPY --from=gitinfo /COMMIT /BUILT_AT ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.js"]
