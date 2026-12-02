import { createApp } from './app.js';
import { config } from './config.js';

const app = createApp();
app.listen(config.port, () => console.log(`Technoforesight CMS listening on :${config.port} (data=${config.dataBackend}, storage=${config.storageBackend}, auth=${config.authMode})`));
