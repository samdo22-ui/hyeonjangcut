FROM node:26-slim
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
COPY package.json server.js views.js ./
COPY public ./public
CMD ["node", "server.js"]
