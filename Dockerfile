FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js audit.js audit-verify.js ntfy.js session-store.js email-guard.js coverage.js lockdown.js ui.js ./
RUN mkdir -p /audit /sessions && chown node:node /audit /sessions && chmod 700 /audit /sessions
USER node
EXPOSE 3000
CMD ["node", "server.js"]
