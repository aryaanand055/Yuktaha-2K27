FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.html' \) -exec gzip -9k {} +

FROM node:26-alpine AS pages
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/dist-server ./
COPY --from=build /app/dist/index.html ./
COPY --from=build /app/dist/assets/*.css assets/
USER node
CMD ["node", "server.js"]

FROM nginx:1.29-alpine AS web
COPY nginx.conf /etc/nginx/nginx.conf
COPY templates /etc/nginx/templates
ENV TRUSTED_PROXY=127.0.0.1
COPY --from=build /app/dist /usr/share/nginx/html
