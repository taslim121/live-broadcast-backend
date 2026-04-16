const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const { env } = require("../config/env");
const User = require("../models/User");
const Masjid = require("../models/Masjid");
const BroadcastLog = require("../models/BroadcastLog");
const { sendTopicNotification } = require("../config/firebase");
const hlsStreamService = require("../services/hls-stream.service");
const { buildMasjidStreamUrl } = require("../utils/stream-url");
const { getAzaanWindowState } = require("../utils/salah-timing");

const CHANNEL_META = {
  azaan: {
    channel: "azaan",
    liveField: "isLive",
    streamField: "streamUrl",
    activeBroadcastField: "activeBroadcastId",
    stoppedAtField: "lastBroadcastStoppedAt",
    stopEventType: "AZAAN_STOPPED",
    stopTitle: "Azaan Ended",
    stopBody: (masjidName) => `${masjidName} live stream disconnected.`,
    enforceWindow: true,
  },
  juma: {
    channel: "juma",
    liveField: "isJumaLive",
    streamField: "jumaStreamUrl",
    activeBroadcastField: "activeJumaBroadcastId",
    stoppedAtField: "lastJumaStoppedAt",
    stopEventType: "JUMA_STOPPED",
    stopTitle: "Juma Live Ended",
    stopBody: (masjidName) => `${masjidName} juma live stream disconnected.`,
    enforceWindow: false,
  },
};

const pendingStopTimers = new Map();
let healthCheckTimer = null;
let healthCheckRunning = false;
const reconnectGraceMs = Math.max(5000, Number(env.socketReconnectGraceMs || 25000));
const healthCheckIntervalMs = Math.max(
  5000,
  Number(env.socketHealthCheckIntervalMs || 12000),
);

function resolveChannel(channel) {
  return channel === "juma" ? "juma" : "azaan";
}

function resolveChannelMeta(channel) {
  return channel === "juma" ? CHANNEL_META.juma : CHANNEL_META.azaan;
}

function getTopic(masjidId) {
  return `masjid_${masjidId}`;
}

function getSessionKey(masjidId, channel) {
  return hlsStreamService.getSessionKey(masjidId, channel);
}

async function resolveMasjidForUser(userId) {
  return Masjid.findOne({ createdBy: userId });
}

function cancelPendingStop(sessionKey) {
  const timer = pendingStopTimers.get(sessionKey);
  if (!timer) {
    return;
  }
  clearTimeout(timer);
  pendingStopTimers.delete(sessionKey);
}

function getWindowRejectionMessage(windowState) {
  if (!windowState?.nearestSalah) {
    return "Azaan timings are not configured. Please set salah timings first.";
  }
  const salahName = windowState.nearestSalah.salah.toUpperCase();
  const salahTime = windowState.nearestSalah.time;
  return `Azaan mic can be opened only ${env.azaanOpenWindowMinutes} min before/after salah time. Nearest: ${salahName} at ${salahTime}.`;
}

async function finalizeStaleBroadcast(masjidId, channel, reason) {
  const meta = resolveChannelMeta(channel);
  try {
    const masjid = await Masjid.findById(masjidId);
    hlsStreamService.stopSession(masjidId, { immediate: true, channel: meta.channel });

    if (!masjid || !masjid[meta.liveField]) {
      return;
    }

    const broadcastId = masjid[meta.activeBroadcastField] || null;
    masjid[meta.liveField] = false;
    masjid[meta.activeBroadcastField] = null;
    masjid[meta.stoppedAtField] = new Date();
    await masjid.save();

    const logQuery = { masjidId: masjid._id, status: "active", channel: meta.channel };
    if (broadcastId) {
      logQuery.broadcastId = broadcastId;
    }

    await BroadcastLog.findOneAndUpdate(
      logQuery,
      {
        $set: {
          status: "stopped",
          stoppedAt: masjid[meta.stoppedAtField],
        },
      },
      { sort: { createdAt: -1 } },
    );

    const masjidIdString = masjid._id.toString();
    const streamUrl =
      masjid[meta.streamField] ||
      buildMasjidStreamUrl(masjidIdString, broadcastId || "", meta.channel);
    const fcmResult = await sendTopicNotification({
      topic: getTopic(masjidIdString),
      android: {
        priority: "normal",
      },
      data: {
        title: meta.stopTitle,
        body: meta.stopBody(masjid.name),
        eventType: meta.stopEventType,
        channel: meta.channel,
        masjidId: masjidIdString,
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
        `[FCM] stale stop notification not sent for masjid ${masjidIdString} channel=${meta.channel}. reason=${fcmResult?.reason || "unknown"}`,
      );
    }

    console.warn(
      `[Socket] stale stream recovered for masjid ${masjidIdString} channel=${meta.channel}. reason=${reason}`,
    );
  } catch (error) {
    console.error(
      `[Socket] stale stream recovery failed for masjid ${masjidId} channel=${meta.channel}: ${error.message}`,
    );
  }
}

function scheduleDisconnectRecovery(masjidId, channel) {
  const sessionKey = getSessionKey(masjidId, channel);
  cancelPendingStop(sessionKey);
  const timer = setTimeout(async () => {
    pendingStopTimers.delete(sessionKey);
    if (hlsStreamService.isSessionHealthy(masjidId, { channel })) {
      return;
    }
    await finalizeStaleBroadcast(masjidId, channel, "disconnect_timeout");
  }, reconnectGraceMs);
  pendingStopTimers.set(sessionKey, timer);
}

async function runStreamHealthCheck() {
  if (healthCheckRunning) {
    return;
  }
  healthCheckRunning = true;
  try {
    const sessions = hlsStreamService.getActiveSessions();
    for (const session of sessions) {
      if (pendingStopTimers.has(session.sessionKey)) {
        continue;
      }
      if (hlsStreamService.isSessionHealthy(session.masjidId, { channel: session.channel })) {
        continue;
      }
      await finalizeStaleBroadcast(session.masjidId, session.channel, "health_check_unhealthy");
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
    let activeMicSession = null;
    let chunkCount = 0;
    let lastChunkLogAt = 0;

    socket.on("masjid:mic:start", async (payload, ack) => {
      try {
        const user = socket.data.user;
        if (!user || user.role !== "masjid") {
          return emitAck(ack, { ok: false, message: "Only masjid accounts can start mic" });
        }

        const masjid = await resolveMasjidForUser(user._id);
        if (!masjid) {
          return emitAck(ack, { ok: false, message: "No masjid profile found for this user" });
        }

        const channel = resolveChannel(payload?.channel);
        const meta = resolveChannelMeta(channel);
        const masjidId = masjid._id.toString();

        if (meta.enforceWindow) {
          const windowState = getAzaanWindowState({
            timings: masjid.salahTimings || {},
            timezone: masjid.timezone || env.defaultMasjidTimezone,
            windowMinutes: env.azaanOpenWindowMinutes,
          });
          if (!windowState.allowed) {
            return emitAck(ack, {
              ok: false,
              message: getWindowRejectionMessage(windowState),
            });
          }
        }

        if (
          activeMicSession &&
          (activeMicSession.masjidId !== masjidId || activeMicSession.channel !== channel)
        ) {
          hlsStreamService.stopSession(activeMicSession.masjidId, {
            immediate: true,
            channel: activeMicSession.channel,
          });
          cancelPendingStop(getSessionKey(activeMicSession.masjidId, activeMicSession.channel));
        }

        cancelPendingStop(getSessionKey(masjidId, channel));
        const session = hlsStreamService.startSession(masjidId, { channel });
        activeMicSession = { masjidId, channel };
        chunkCount = 0;
        lastChunkLogAt = Date.now();
        console.log(`[Socket] mic started for masjid ${masjidId} channel=${channel}`);

        return emitAck(ack, {
          ok: true,
          masjidId,
          channel,
          broadcastId: session.broadcastId,
          streamUrl: session.streamUrl || buildMasjidStreamUrl(masjidId, session.broadcastId, channel),
        });
      } catch (error) {
        console.error("Socket start mic error:", error);
        return emitAck(ack, { ok: false, message: error.message || "Unable to start mic stream" });
      }
    });

    socket.on("masjid:audio", (payload, ack) => {
      try {
        if (!activeMicSession) {
          return emitAck(ack, { ok: false, message: "Mic stream is not active" });
        }

        const chunk = payload?.chunk ?? payload;
        hlsStreamService.pushChunk(activeMicSession.masjidId, chunk, {
          channel: activeMicSession.channel,
        });
        chunkCount += 1;
        if (Date.now() - lastChunkLogAt >= 5000) {
          console.log(
            `[Socket] masjid ${activeMicSession.masjidId} channel=${activeMicSession.channel} audio chunks received: ${chunkCount}`,
          );
          lastChunkLogAt = Date.now();
        }
        return emitAck(ack, { ok: true });
      } catch (error) {
        return emitAck(ack, { ok: false, message: error.message || "Unable to push audio chunk" });
      }
    });

    socket.on("masjid:mic:stop", (_, ack) => {
      try {
        if (activeMicSession) {
          cancelPendingStop(getSessionKey(activeMicSession.masjidId, activeMicSession.channel));
          hlsStreamService.stopSession(activeMicSession.masjidId, {
            immediate: true,
            channel: activeMicSession.channel,
          });
          console.log(
            `[Socket] mic stopped for masjid ${activeMicSession.masjidId} channel=${activeMicSession.channel}`,
          );
          activeMicSession = null;
        }

        return emitAck(ack, { ok: true });
      } catch (error) {
        return emitAck(ack, { ok: false, message: error.message || "Unable to stop mic stream" });
      }
    });

    socket.on("disconnect", () => {
      console.log("[Socket] client disconnected");
      if (activeMicSession) {
        scheduleDisconnectRecovery(activeMicSession.masjidId, activeMicSession.channel);
        console.log(
          `[Socket] disconnected for masjid ${activeMicSession.masjidId} channel=${activeMicSession.channel}. waiting ${reconnectGraceMs}ms for reconnect`,
        );
        activeMicSession = null;
      }
    });
  });

  return io;
}

module.exports = {
  initSocketServer,
};
