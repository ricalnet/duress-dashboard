FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY bridge/server.js ./server.js
COPY audit.js audit-verify.js ntfy.js ./
RUN mkdir -p /data
EXPOSE 8080
CMD ["node", "server.js"]
