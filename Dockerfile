FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && mkdir -p /app/data && chown -R node:node /app/data /app/.next
USER node
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm","start"]

