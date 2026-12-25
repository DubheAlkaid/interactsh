FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.js ./
USER node
ENV MCP_HOST=0.0.0.0
EXPOSE 8080
CMD ["node", "server.js"]
