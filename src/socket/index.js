const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const { env } = require("../config/env");
const User = require("../models/User");
const Masjid = require("../models/Masjid");
const hlsStreamService = require("../services/hls-stream.service");
const { buildMasjidHlsUrl } = require("../utils/stream-url");

async function resolveMasjidForUser(userId) {
  return Masjid.findOne({ createdBy: userId });
}

function emitAck(ack, payload) {
  if (typeof ack === "function") {
    ack(payload);
  }
}

function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: env.allowedOrigin,
      credentials: false,
    },
  });

  io.use(async (socket, next) => {
    try {
      const rawToken = socket.handshake?.auth?.token || "";
      const token = rawToken.startsWith("Bearer ") ? rawToken.slice(7) : rawToken;
      if (!token) {
        return next(new Error("Unauthorized: token missing"));
      }

      const decoded = jwt.verify(token, env.jwtSecret);
      const user = await User.findById(decoded.userId).select("-password");
      if (!user) {
        return next(new Error("Unauthorized: user not found"));
      }

      socket.data.user = user;
      return next();
    } catch (error) {
      console.warn(`[Socket] auth failed: ${error.message}`);
      return next(new Error("Unauthorized: invalid token"));
    }
  });

  io.on("connection", (socket) => {
    console.log("[Socket] client connected");
    let activeMasjidId = null;
    let chunkCount = 0;
    let lastChunkLogAt = 0;

    socket.on("masjid:mic:start", async (_, ack) => {
      try {
        const user = socket.data.user;
        if (!user || user.role !== "masjid") {
          return emitAck(ack, { ok: false, message: "Only masjid accounts can start mic" });
        }

        const masjid = await resolveMasjidForUser(user._id);
        if (!masjid) {
          return emitAck(ack, { ok: false, message: "No masjid profile found for this user" });
        }

        hlsStreamService.startSession(masjid._id.toString());
        activeMasjidId = masjid._id.toString();
        chunkCount = 0;
        lastChunkLogAt = Date.now();
        console.log(`[Socket] mic started for masjid ${activeMasjidId}`);

        return emitAck(ack, {
          ok: true,
          masjidId: masjid._id.toString(),
          streamUrl: buildMasjidHlsUrl(masjid._id.toString()),
        });
      } catch (error) {
        console.error("Socket start mic error:", error);
        return emitAck(ack, { ok: false, message: error.message || "Unable to start mic stream" });
      }
    });

    socket.on("masjid:audio", (payload, ack) => {
      try {
        if (!activeMasjidId) {
          return emitAck(ack, { ok: false, message: "Mic stream is not active" });
        }

        const chunk = payload?.chunk ?? payload;
        hlsStreamService.pushChunk(activeMasjidId, chunk);
        chunkCount += 1;
        if (Date.now() - lastChunkLogAt >= 5000) {
          console.log(`[Socket] masjid ${activeMasjidId} audio chunks received: ${chunkCount}`);
          lastChunkLogAt = Date.now();
        }
        return emitAck(ack, { ok: true });
      } catch (error) {
        return emitAck(ack, { ok: false, message: error.message || "Unable to push audio chunk" });
      }
    });

    socket.on("masjid:mic:stop", (_, ack) => {
      try {
        if (activeMasjidId) {
          hlsStreamService.stopSession(activeMasjidId);
          console.log(`[Socket] mic stopped for masjid ${activeMasjidId}`);
          activeMasjidId = null;
        }

        return emitAck(ack, { ok: true });
      } catch (error) {
        return emitAck(ack, { ok: false, message: error.message || "Unable to stop mic stream" });
      }
    });

    socket.on("disconnect", () => {
      console.log("[Socket] client disconnected");
      if (activeMasjidId) {
        hlsStreamService.stopSession(activeMasjidId);
        console.log(`[Socket] disconnected and mic stopped for masjid ${activeMasjidId}`);
        activeMasjidId = null;
      }
    });
  });

  return io;
}

module.exports = {
  initSocketServer,
};
