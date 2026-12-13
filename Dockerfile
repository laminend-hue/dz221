FROM node:24-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    DB_PATH=/data/dripzone221.sqlite \
    UPLOADS_DIR=/data/uploads

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public
COPY outputs ./outputs

RUN mkdir -p /data /data/uploads \
    && chown -R node:node /app /data

USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.mjs"]
