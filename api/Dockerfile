FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src src
COPY scripts scripts
COPY seed seed
USER node
CMD ["node", "src/server.js"]
