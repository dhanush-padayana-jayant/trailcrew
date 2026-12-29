FROM node:22-slim
WORKDIR /app
COPY package.json server.js store.js ./
COPY public ./public
ENV NODE_ENV=production PORT=3000 UPLOAD_DIR=/data/uploads DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.js"]
