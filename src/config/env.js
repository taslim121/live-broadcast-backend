const path = require("path");

const requiredKeys = ["MONGO_URI", "JWT_SECRET"];

function getEnv() {
  const missing = requiredKeys.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  const port = Number(process.env.PORT || 5000);
  const publicBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${port}`;

  return {
    nodeEnv: process.env.NODE_ENV || "development",
    port,
    publicBaseUrl,
    mongoUri: process.env.MONGO_URI,
    jwtSecret: process.env.JWT_SECRET,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
    allowedOrigin: process.env.ALLOWED_ORIGIN || "*",
    firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || "",
    hlsBaseUrl: process.env.HLS_BASE_URL || `${publicBaseUrl}/hls`,
    hlsOutputDir: path.resolve(process.env.HLS_OUTPUT_DIR || "hls"),
    serveHlsFromExpress:
      (process.env.HLS_SERVE_FROM_EXPRESS || "true").toLowerCase() === "true",
    hlsSegmentDuration: Number(process.env.HLS_SEGMENT_DURATION || 1),
    hlsListSize: Number(process.env.HLS_LIST_SIZE || 6),
    hlsSegmentType: process.env.HLS_SEGMENT_TYPE || "fmp4",
    hlsDeleteThreshold: Number(process.env.HLS_DELETE_THRESHOLD || 2),
    hlsFlags:
      process.env.HLS_FLAGS ||
      "delete_segments+independent_segments+append_list+program_date_time",
    hlsSessionCleanupDelayMs: Number(
      process.env.HLS_SESSION_CLEANUP_DELAY_MS || 120000,
    ),
    ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
    audioBitrate: process.env.AUDIO_BITRATE || "64k",
    audioSampleRate: Number(process.env.AUDIO_SAMPLE_RATE || 16000),
    audioChannels: Number(process.env.AUDIO_CHANNELS || 1),
    audioFilterChain:
      process.env.AUDIO_FILTER_CHAIN ||
      "highpass=f=90,lowpass=f=3800",
    socketReconnectGraceMs: Number(process.env.SOCKET_RECONNECT_GRACE_MS || 25000),
    socketHealthCheckIntervalMs: Number(process.env.SOCKET_HEALTH_CHECK_INTERVAL_MS || 12000),
    defaultMasjidTimezone: process.env.DEFAULT_MASJID_TIMEZONE || "Asia/Kolkata",
    azaanOpenWindowMinutes: Number(process.env.AZAAN_OPEN_WINDOW_MINUTES || 10),
  };
}

const env = getEnv();

module.exports = { env };
