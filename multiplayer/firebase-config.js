// Configurazione web del progetto Firebase "pewplay-multiplayer".
// NON è un segreto: finisce comunque nel browser di chi gioca. A proteggere i dati
// sono le regole (database.rules.json) e l'accesso anonimo obbligatorio.
// Le credenziali vere (service account, token) NON vanno mai nei repo dei giochi.
window.PEWPLAY_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAtksQmYigs3WdUpPHiAU6wG9gv5_UXlMs',
  authDomain: 'pewplay-multiplayer.firebaseapp.com',
  databaseURL: 'https://pewplay-multiplayer-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'pewplay-multiplayer',
  storageBucket: 'pewplay-multiplayer.firebasestorage.app',
  messagingSenderId: '800183468258',
  appId: '1:800183468258:web:2c6b05d9d4cf475fc51ebb',
};
