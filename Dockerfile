FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY *.js ./
COPY public ./public
# i dati (utenti, timer, programmi, log) stanno in /app/data, montata da fuori
RUN mkdir -p data && chown node:node data
USER node
EXPOSE 8080
CMD ["node", "server.js"]
