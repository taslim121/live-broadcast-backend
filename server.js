require("dotenv").config();
const http = require("http");

const app = require("./src/app");
const connectDatabase = require("./src/config/db");
const { env } = require("./src/config/env");
const { initFirebase } = require("./src/config/firebase");
const { initSocketServer } = require("./src/socket");

async function bootstrap() {
  await connectDatabase();
  initFirebase();
  const server = http.createServer(app);
  initSocketServer(server);

  server.listen(env.port, () => {
    console.log(`Live Azaan backend listening on port ${env.port}`);
    console.log(`LL-HLS public base: ${env.hlsBaseUrl}`);
    console.log(`HLS static source: ${env.serveHlsFromExpress ? "express" : "nginx"}`);
    console.log(`HLS output dir: ${env.hlsOutputDir}`);
  });
}

bootstrap().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
