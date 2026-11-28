# App (Bun executa TypeScript direto; sem etapa de build).
FROM oven/bun:1.4.5-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts

USER bun
EXPOSE 3000
CMD ["bun", "src/main.ts"]
