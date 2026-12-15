#!/bin/sh
# Starts the emulators, trusting the Blotch stand-in's certificate first.
#
# The functions call a door display's push address over HTTPS, on Blotch's host, which the compose
# file points at the stand-in. Node reads NODE_EXTRA_CA_CERTS as each process starts, and the
# Functions emulator starts a process for each function it runs, so the certificate is in place
# before any of them does.
set -e

node -e "
  fetch('http://blotch-live:8080/__test/ca.pem')
    .then((response) => {
      if (!response.ok) throw new Error('The Blotch stand-in answered ' + response.status);
      return response.text();
    })
    .then((pem) => require('fs').writeFileSync(process.env.NODE_EXTRA_CA_CERTS, pem));
"

exec firebase emulators:start --project demo-board \
  --only auth,firestore,storage,functions,hosting,tasks,pubsub
