'use strict';
const db = require('./db');
db.open();
const { createApp } = require('./app');
const port = Number(process.env.PORT) || 3000;
createApp().listen(port, () => console.log(`Kelasi démarré sur http://localhost:${port}`));
