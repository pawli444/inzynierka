import { app } from './app.js';
import { config } from './config/env.js';

const startServer = () => {
  app.listen(config.port, () => {
    console.log(`users-service listening on port ${config.port}`);
  });
};

startServer();
