FROM node:22-alpine

WORKDIR /app

COPY package.json server.ts ./

EXPOSE 80

CMD ["node", "--experimental-strip-types", "server.ts"]
