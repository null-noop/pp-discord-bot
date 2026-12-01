FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY app.js ./
COPY fleet-tracking.js ./
COPY scripts ./scripts
COPY data ./data
RUN mkdir -p /app/state && chown node:node /app/state

ENV NODE_ENV=production
USER node

CMD ["node", "app.js"]
