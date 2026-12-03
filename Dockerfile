FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json build.cjs server.mjs passport-service.mjs qr.mjs event-content.cjs official-scenes.cjs ./
COPY cloud ./cloud
COPY dist ./dist
COPY public ./public
RUN node build.cjs && mkdir /data && chown node:node /data
USER node
ENV PORT=8787 HOST=0.0.0.0 DATA_DIR=/data
EXPOSE 8787
CMD ["node","server.mjs"]
