const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const { env } = require("../config/env");
const User = require("../models/User");
const Masjid = require("../models/Masjid");
const BroadcastLog = require("../models/BroadcastLog");
const { sendTopicNotification } = require("../config/firebase");
const hlsStreamService = require("../services/hls-stream.service");
const { buildMasjidHlsUrl } = require("../utils/stream-url");

const pendingStopTimers = new Map();
let healthCheckTimer = null;
let healthCheckRunning = false;
const reconnectGraceMs = Math.max(5000, Number(env.socketReconnectGraceMs || 25000));
const healthCheckIntervalMs = Math.max(
  5000,
  Number(env.socketHealthCheckIntervalMs || 12000),
);

async function resolveMasjidForUser(userId) {
  return Masjid.findOne({ createdBy: userId });
}

function cancelPendingStop(masjidId) {
  const timer = pendingStopTimers.get(masjidId);
  if (!timer) {
    return;
  }
  clearTimeout(timer);
  pendingStopTimers.delete(masjidId);
}

async function finalizeStaleBroadcast(masjidId, reason) {
  try {
    const masjid = await Masjid.findById(masjidId);
    hlsStreamService.stopSession(masjidId, { immediate: true });

    if (!masjid || !masjid.isLive) {
      return;
    }

    const broadcastId = masjid.activeBroadcastId;
    masjid.isLive = false;
    masjid.lastBroadcastStoppedAt = new Date();
    masjid.activeBroadcastId = null;
    await masjid.save();

    const logQuery = { masjidId: masjid._id, status: "active" };
    if (broadcastId) {
      logQuery.broadcastId = broadcastId;
    }

    await BroadcastLog.findOneAndUpdate(
      logQuery,
      {
        $set: {
          status: "stopped",
          stoppedAt: masjid.lastBroadcastStoppedAt,
        },
      },
      { sort: { createdAt: -1 } },
    );

    const topic = `masjid_${masjidId}`;
    const streamUrl =
      masjid.streamUrl || buildMasjidHlsUrl(masjidId, broadcastId || "");
    const fcmResult = await sendTopicNotification({
      topic,
      android: {
        priority: "normal",
      },
      data: {
        title: "Azaan Ended",
        body: `${masjid.name} live stream disconnected.`,
        eventType: "AZAAN_STOPPED",
        masjidId,
        masjidName: masjid.name,
        streamUrl,
        streamProtocol: "LL-HLS",
        broadcastId: broadcastId ? String(broadcastId) : "",
        reason,
        sentAt: String(Date.now()),
      },
    });

    if (!fcmResult?.sent) {
      console.warn(
        `[FCM] stale stop notification not sent for masjid ${masjidId}. reason=${fcmResult?.reason || "unknown"}`,
      );
    }

    console.warn(`[Socket] stale stream recovered for masjid ${masjidId}. reason=${reason}`);
  } catch (error) {
    console.error(
      `[Socket] stale stream recovery failed for masjid ${masjidId}: ${error.message}`,
    );
  }
}

function scheduleDisconnectRecovery(masjidId) {
  cancelPendingStop(masjidId);
  const timer = setTimeout(async () => {
    pendingStopTimers.delete(masjidId);
    if (hlsStreamService.isSessionHealthy(masjidId)) {
      return;
    }
    await finalizeStaleBroadcast(masjidId, "disconnect_timeout");
  }, reconnectGraceMs);
  pendingStopTimers.set(masjidId, timer);
}

async function runStreamHealthCheck() {
  if (healthCheckRunning) {
    return;
  }
  healthCheckRunning = true;
  try {
    const activeSessionIds = hlsStreamService.getActiveSessionIds();
    for (const masjidId of activeSessionIds) {
      if (pendingStopTimers.has(masjidId)) {
        continue;
      }
      if (hlsStreamService.isSessionHealthy(masjidId)) {
        continue;
      }
      await finalizeStaleBroadcast(masjidId, "health_check_unhealthy");
    }
  } finally {
    healthCheckRunning = false;
  }
}

function ensureHealthCheckLoop() {
  if (healthCheckTimer) {
    return;
  }
  healthCheckTimer = setInterval(() => {
    runStreamHealthCheck().catch((error) => {
      console.error(`[Socket] health check error: ${error.message}`);
    });
  }, healthCheckIntervalMs);
  if (typeof healthCheckTimer.unref === "function") {
    healthCheckTimer.unref();
  }
}

function emitAck(ack, payload) {
  if (typeof ack === "function") {
    ack(payload);
  }
}

function initSocketServer(httpServer) {
  ensureHealthCheckLoop();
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

        activeMasjidId = masjid._id.toString();
        cancelPendingStop(activeMasjidId);
        const session = hlsStreamService.startSession(activeMasjidId);
        chunkCount = 0;
        lastChunkLogAt = Date.now();
        console.log(`[Socket] mic started for masjid ${activeMasjidId}`);

        return emitAck(ack, {
          ok: true,
          masjidId: activeMasjidId,
          broadcastId: session.broadcastId,
          streamUrl:
            session.streamUrl || buildMasjidHlsUrl(activeMasjidId, session.broadcastId),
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
          cancelPendingStop(activeMasjidId);
          hlsStreamService.stopSession(activeMasjidId, { immediate: true });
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
        scheduleDisconnectRecovery(activeMasjidId);
        console.log(
          `[Socket] disconnected for masjid ${activeMasjidId}. waiting ${reconnectGraceMs}ms for reconnect`,
        );
        activeMasjidId = null;
      }
    });
  });

  return io;
}

module.exports = {
  initSocketServer,
};
