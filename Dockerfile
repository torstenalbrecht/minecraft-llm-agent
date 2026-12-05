FROM node:22-slim
WORKDIR /app
COPY package*.json ./
COPY scripts ./scripts
RUN npm ci --omit=dev && mkdir -p /data && chown node:node /data
COPY src ./src
COPY public ./public
ENV DATA_DIR=/data
USER node
CMD ["node", "src/index.js"]
