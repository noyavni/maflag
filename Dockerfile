FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV HOST=0.0.0.0 PORT=3000 DB_FILE=/data/maflag.db TRUST_PROXY=1
EXPOSE 3000
CMD ["npm", "start"]
