FROM eclipse-temurin:21-jre AS java-source

# The Node version Board's functions run on in production, so the Functions emulator runs them on
# the same one.
FROM node:22-slim

COPY --from=java-source /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH="${JAVA_HOME}/bin:${PATH}"

# The release the Firestore rules tests start their emulator with, so both suites check the rules
# against the same emulator.
RUN npm install -g --no-audit --no-fund firebase-tools@15.32.1

# Downloaded here rather than at start, so a stack starts without reaching the internet.
RUN firebase setup:emulators:firestore && \
  firebase setup:emulators:storage && \
  firebase setup:emulators:pubsub && \
  firebase setup:emulators:ui

WORKDIR /app

# Board's own Firebase configuration, rules and indexes, at the paths it names them by. No
# `.firebaserc`: the stack runs as a demo project, which exists only in the emulators.
COPY firebase.json firestore.rules firestore.indexes.json storage.rules ./

COPY packages/functions/dist ./packages/functions/dist
RUN cd packages/functions/dist && npm install --omit=dev --no-audit --no-fund

# Loads the bundle once, so a build that cannot load fails here with the reason, rather than as an
# emulator that never reports its functions loaded.
RUN node -e " \
  try { require('./packages/functions/dist/index.js'); console.log('Functions bundle loaded OK'); } \
  catch (e) { console.error('Functions bundle failed to load:', e); process.exit(1); }"

# Stub secrets, so the functions start without Secret Manager. None reaches a real service: the
# door token secret and the token key only have to be stable for the life of the stack, the Google
# client secret is only ever sent to the Google stand-in, and nothing in the stack sends WhatsApp.
RUN printf '%s\n' \
  'DOOR_TOKEN_SECRET=e2e-door-token-secret' \
  'GOOGLE_OAUTH_CLIENT_SECRET=e2e-google-client-secret' \
  'ROOMS_TOKEN_KEY=ZTJlLXJvb21zLXRva2VuLWtleS0zMi1ieXRlcy0hISE=' \
  'TWILIO_ACCOUNT_SID=stub' \
  'TWILIO_AUTH_TOKEN=stub' \
  'TWILIO_WHATSAPP_FROM=stub' \
  > ./packages/functions/dist/.secret.local

# The params the build's `.env` sets for production, overridden for the stack: the web app is the
# Hosting emulator as the suite's browser reaches it, which is also the origin the MCP server and its
# OAuth endpoints name. Door displays still register push addresses on Blotch's own host, which the
# compose file points at the Blotch stand-in.
RUN printf '%s\n' \
  'APP_URL=http://127.0.0.1:5180' \
  'FRAME_HOOK_HOSTS=live.blotch.app' \
  'GOOGLE_OAUTH_CLIENT_ID=' \
  > ./packages/functions/dist/.env.local

# The compose healthcheck, which waits for the functions to load rather than for a port to open,
# and the start script, which trusts the Blotch stand-in before starting the emulators.
COPY packages/e2e/emulator-healthcheck ./emulator-healthcheck
COPY packages/e2e/start-emulators.sh ./

# Every emulator listens on all interfaces, so the ports docker publishes reach it, and on the port
# the suite and the e2e build of the client expect. The Hosting emulator serves that build, which
# the compose file mounts from the checkout.
RUN node -e " \
  const fs = require('fs'); \
  const cfg = JSON.parse(fs.readFileSync('firebase.json', 'utf8')); \
  const at = (port) => ({ host: '0.0.0.0', port }); \
  cfg.emulators = { \
    auth: at(9180), \
    firestore: at(8180), \
    storage: at(9181), \
    functions: at(5181), \
    hosting: at(5180), \
    tasks: at(9182), \
    pubsub: at(8186), \
    ui: { enabled: true, ...at(4180) }, \
    singleProjectMode: true, \
  }; \
  cfg.hosting.public = 'packages/client/dist/board-e2e/browser'; \
  fs.writeFileSync('firebase.json', JSON.stringify(cfg, null, 2)); \
  "

CMD ["sh", "start-emulators.sh"]
