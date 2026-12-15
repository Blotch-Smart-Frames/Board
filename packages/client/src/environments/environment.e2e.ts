// The end-to-end stack's project (packages/e2e). A `demo-` project exists
// only in the emulators, so nothing this build does can reach a real one, and
// none of these values is a credential.
export const environment = {
  firebase: {
    apiKey: 'demo-api-key',
    authDomain: 'demo-board.firebaseapp.com',
    projectId: 'demo-board',
    storageBucket: 'demo-board.appspot.com',
    messagingSenderId: '0',
    appId: '1:0:web:0',
  },
  google: {
    clientId: '',
  },
};
