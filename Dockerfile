FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
RUN npx playwright install --with-deps chromium
COPY src ./src
ENTRYPOINT ["node", "src/comparator-server.js"]
