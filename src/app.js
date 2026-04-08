const express = require("express");
const path = require("path");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");

const { env } = require("./config/env");
const apiRoutes = require("./routes");
const { notFoundHandler, errorHandler } = require("./middlewares/error.middleware");

const app = express();

app.use(helmet());
app.use(
  cors({
    origin: env.allowedOrigin,
    credentials: true,
  }),
);
app.use(express.json());
app.use(morgan("dev"));

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    service: "live-azaan-backend",
    timestamp: new Date().toISOString(),
  });
});

if (env.serveHlsFromExpress) {
  app.use(
    "/hls",
    express.static(path.resolve(env.hlsOutputDir), {
      etag: false,
      maxAge: 0,
      setHeaders: (res, filePath) => {
        const lower = filePath.toLowerCase();
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (lower.endsWith(".m3u8")) {
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          return;
        }
        if (lower.endsWith(".m4s") || lower.endsWith(".ts")) {
          res.setHeader("Cache-Control", "public, max-age=60, immutable");
          return;
        }
        res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );
} else {
  app.use("/hls", (req, res) => {
    res.status(404).json({
      message:
        "HLS static serving is disabled in Express. Serve /hls from Nginx (or set HLS_SERVE_FROM_EXPRESS=true).",
    });
  });
}

app.use("/api", apiRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
