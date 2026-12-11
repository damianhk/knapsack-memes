FROM node:22-alpine
WORKDIR /app
COPY package.json config.json ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://localhost:${PORT}/health || exit 1
CMD ["node", "src/index.js"]
