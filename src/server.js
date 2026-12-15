'use strict';
const db = require('./db');
db.open();
const { createApp } = require('./app');
const { bootstrap } = require('./lib/bootstrap');
const backup = require('./lib/backup');

const port = Number(process.env.PORT) || 3000;
bootstrap().then(() => {
  createApp().listen(port, () => console.log(`Kelasi démarré sur http://localhost:${port}`));
  backup.schedule();
}).catch((e) => { console.error(e); process.exit(1); });
