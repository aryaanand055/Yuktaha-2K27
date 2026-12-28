FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.html' \) -exec gzip -9k {} +

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/nginx.conf
COPY templates /etc/nginx/templates
ENV TRUSTED_PROXY=127.0.0.1
COPY --from=build /app/dist /usr/share/nginx/html
