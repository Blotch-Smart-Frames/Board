FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app

# A certificate for the one host the stand-in answers as, made when the image is built. It is
# handed to the emulator container at start, which trusts it for that host alone.
RUN mkdir -p /app/tls && openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
  -subj "/CN=live.blotch.app" -addext "subjectAltName=DNS:live.blotch.app" \
  -keyout /app/tls/key.pem -out /app/tls/cert.pem

COPY package.json server.ts ./

EXPOSE 443 8080

CMD ["node", "--experimental-strip-types", "server.ts"]
