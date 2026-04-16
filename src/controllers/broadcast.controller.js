const mongoose = require("mongoose");
const { env } = require("../config/env");
const Masjid = require("../models/Masjid");
const BroadcastLog = require("../models/BroadcastLog");
const asyncHandler = require("../utils/async-handler");
const { sendTopicNotification } = require("../config/firebase");
const { buildMasjidStreamUrl } = require("../utils/stream-url");
const { getAzaanWindowState } = require("../utils/salah-timing");
const hlsStreamService = require("../services/hls-stream.service");

const CHANNEL_META = {
  azaan: {
    channel: "azaan",
    streamField: "streamUrl",
    liveField: "isLive",
    activeBroadcastField: "activeBroadcastId",
    startedAtField: "lastBroadcastStartedAt",
    stoppedAtField: "lastBroadcastStoppedAt",
    startEventType: "AZAAN_STARTED",
    stopEventType: "AZAAN_STOPPED",
    startTitle: "Azaan Started",
    stopTitle: "Azaan Ended",
    startBody: (masjidName) => `${masjidName} has started live Azaan. Tap to listen.`,
    stopBody: (masjidName) => `${masjidName} live stream has ended.`,
    enforceWindow: true,
  },
  juma: {
    channel: "juma",
    streamField: "jumaStreamUrl",
    liveField: "isJumaLive",
    activeBroadcastField: "activeJumaBroadcastId",
    startedAtField: "lastJumaStartedAt",
    stoppedAtField: "lastJumaStoppedAt",
    startEventType: "JUMA_STARTED",
    stopEventType: "JUMA_STOPPED",
    startTitle: "Juma Live Started",
    stopTitle: "Juma Live Ended",
    startBody: (masjidName) => `${masjidName} has started live bayan/juma stream. Tap to listen.`,
    stopBody: (masjidName) => `${masjidName} juma live stream has ended.`,
    enforceWindow: false,
  },
};

function resolveChannelMeta(channel = "azaan") {
  return channel === "juma" ? CHANNEL_META.juma : CHANNEL_META.azaan;
}

function getTopic(masjidId) {
  return `masjid_${masjidId}`;
}

function getMasjidChannelState(masjid, meta) {
  return {
    isLive: Boolean(masjid[meta.liveField]),
    broadcastId: masjid[meta.activeBroadcastField] || null,
    streamUrl: masjid[meta.streamField] || "",
  };
}

function setMasjidLiveState(masjid, meta, { isLive, streamUrl, broadcastId, at }) {
  masjid[meta.liveField] = isLive;
  masjid[meta.streamField] = streamUrl;
  masjid[meta.activeBroadcastField] = isLive ? broadcastId : null;
  masjid[isLive ? meta.startedAtField : meta.stoppedAtField] = at;
}

async function ensureMasjidOwnership({ masjidId, userId }) {
  const masjid = masjidId
    ? await Masjid.findById(masjidId)
    : await Masjid.findOne({ createdBy: userId });

  if (!masjid) {
    return { error: { code: 404, message: "Masjid not found" } };
  }

  if (masjid.createdBy.toString() !== userId.toString()) {
    return { error: { code: 403, message: "Only owner can manage broadcast" } };
  }

  return { masjid };
}

async function sendStartNotification({ meta, masjid, streamUrl, broadcastId, alreadyActive = false }) {
  const masjidIdString = masjid._id.toString();
  const topic = getTopic(masjidIdString);
  const body = alreadyActive
    ? `${masjid.name} is already live. Tap to listen.`
    : meta.startBody(masjid.name);
  return sendTopicNotification({
    topic,
    android: {
      priority: "high",
    },
    data: {
      title: meta.startTitle,
      body,
      eventType: meta.startEventType,
      channel: meta.channel,
      masjidId: masjidIdString,
      masjidName: masjid.name,
      streamUrl,
      streamProtocol: "LL-HLS",
      broadcastId: broadcastId ? String(broadcastId) : "",
      sentAt: String(Date.now()),
    },
  });
}

async function sendStopNotification({ meta, masjid, streamUrl, broadcastId, reason = "" }) {
  const masjidIdString = masjid._id.toString();
  const topic = getTopic(masjidIdString);
  return sendTopicNotification({
    topic,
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
}

function getWindowRejectionMessage(windowState) {
  if (!windowState?.nearestSalah) {
    return "Azaan timings are not configured. Please set salah timings first.";
  }
  const salahName = windowState.nearestSalah.salah.toUpperCase();
  const salahTime = windowState.nearestSalah.time;
  return `Azaan mic can be opened only ${env.azaanOpenWindowMinutes} min before/after salah time. Nearest: ${salahName} at ${salahTime}.`;
}

async function startBroadcastCore({ req, res, masjidId, channel = "azaan" }) {
  if (masjidId && !mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const meta = resolveChannelMeta(channel);
  const { masjid, error } = await ensureMasjidOwnership({
    masjidId,
    userId: req.user._id,
  });

  if (error) {
    return res.status(error.code).json({ message: error.message });
  }

  if (meta.enforceWindow) {
    const windowState = getAzaanWindowState({
      timings: masjid.salahTimings || {},
      timezone: masjid.timezone || env.defaultMasjidTimezone,
      windowMinutes: env.azaanOpenWindowMinutes,
    });
    if (!windowState.allowed) {
      return res.status(403).json({
        message: getWindowRejectionMessage(windowState),
        timezone: masjid.timezone || env.defaultMasjidTimezone,
        nearestSalah: windowState.nearestSalah,
      });
    }
  }

  const masjidIdString = masjid._id.toString();
  console.log(
    `[Broadcast] start request received. channel=${meta.channel} userId=${req.user._id.toString()} masjidId=${masjidIdString}`,
  );

  const currentState = getMasjidChannelState(masjid, meta);
  const hasActiveSession = hlsStreamService.isSessionActive(masjidIdString, { channel: meta.channel });
  const hasHealthySession = hlsStreamService.isSessionHealthy(masjidIdString, { channel: meta.channel });

  if (currentState.isLive) {
    if (!hasHealthySession) {
      setMasjidLiveState(masjid, meta, {
        isLive: false,
        streamUrl: currentState.streamUrl || buildMasjidStreamUrl(masjidIdString, "", meta.channel),
        broadcastId: null,
        at: new Date(),
      });
      await masjid.save();

      if (hasActiveSession) {
        hlsStreamService.stopSession(masjidIdString, { immediate: true, channel: meta.channel });
      }

      const staleLogQuery = {
        masjidId: masjid._id,
        status: "active",
        channel: meta.channel,
      };
      if (currentState.broadcastId) {
        staleLogQuery.broadcastId = currentState.broadcastId;
      }
      await BroadcastLog.findOneAndUpdate(
        staleLogQuery,
        {
          $set: {
            status: "stopped",
            stoppedAt: masjid[meta.stoppedAtField],
          },
        },
        { sort: { createdAt: -1 } },
      );
    } else {
      const sessionInfo = hlsStreamService.getSessionInfo(masjidIdString, { channel: meta.channel });
      const streamUrl =
        sessionInfo?.streamUrl ||
        currentState.streamUrl ||
        buildMasjidStreamUrl(masjidIdString, currentState.broadcastId || "", meta.channel);
      const broadcastId = sessionInfo?.broadcastId || currentState.broadcastId || null;

      if (sessionInfo?.broadcastId && currentState.broadcastId !== sessionInfo.broadcastId) {
        masjid[meta.activeBroadcastField] = sessionInfo.broadcastId;
        masjid[meta.streamField] = streamUrl;
        await masjid.save();
      }

      const fcmResult = await sendStartNotification({
        meta,
        masjid,
        streamUrl,
        broadcastId,
        alreadyActive: true,
      });

      return res.status(200).json({
        message: `${meta.channel} broadcast already active for this masjid`,
        channel: meta.channel,
        masjidId: masjid._id,
        topic: getTopic(masjidIdString),
        streamUrl,
        broadcastId,
        isLive: true,
        alreadyActive: true,
        fcm: fcmResult,
      });
    }
  }

  if (!currentState.isLive && hasActiveSession && !hasHealthySession) {
    hlsStreamService.stopSession(masjidIdString, { immediate: true, channel: meta.channel });
  }

  const session = hlsStreamService.startSession(masjidIdString, { channel: meta.channel });
  const streamUrl =
    session.streamUrl || buildMasjidStreamUrl(masjidIdString, session.broadcastId, meta.channel);

  setMasjidLiveState(masjid, meta, {
    isLive: true,
    streamUrl,
    broadcastId: session.broadcastId,
    at: new Date(),
  });
  await masjid.save();

  const log = await BroadcastLog.create({
    masjidId: masjid._id,
    startedBy: req.user._id,
    startedAt: masjid[meta.startedAtField],
    broadcastId: session.broadcastId,
    streamUrl,
    channel: meta.channel,
    status: "active",
  });

  const fcmResult = await sendStartNotification({
    meta,
    masjid,
    streamUrl,
    broadcastId: session.broadcastId,
    alreadyActive: false,
  });

  if (!fcmResult?.sent) {
    console.warn(
      `[FCM] start notification not sent for masjid ${masjidIdString} channel=${meta.channel}. reason=${fcmResult?.reason || "unknown"}`,
    );
  }

  return res.status(200).json({
    message: `${meta.channel} broadcast started`,
    channel: meta.channel,
    masjidId: masjid._id,
    topic: getTopic(masjidIdString),
    streamUrl,
    broadcastId: session.broadcastId,
    isLive: true,
    broadcastLogId: log._id,
    fcm: fcmResult,
  });
}

async function stopBroadcastCore({ req, res, masjidId, channel = "azaan" }) {
  if (masjidId && !mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const meta = resolveChannelMeta(channel);
  const { masjid, error } = await ensureMasjidOwnership({
    masjidId,
    userId: req.user._id,
  });

  if (error) {
    return res.status(error.code).json({ message: error.message });
  }

  const masjidIdString = masjid._id.toString();
  console.log(
    `[Broadcast] stop request received. channel=${meta.channel} userId=${req.user._id.toString()} masjidId=${masjidIdString}`,
  );

  const currentState = getMasjidChannelState(masjid, meta);
  if (!currentState.isLive) {
    hlsStreamService.stopSession(masjidIdString, { immediate: true, channel: meta.channel });
    const fallbackStreamUrl =
      currentState.streamUrl ||
      buildMasjidStreamUrl(masjidIdString, currentState.broadcastId || "", meta.channel);
    return res.status(200).json({
      message: `${meta.channel} broadcast already stopped for this masjid`,
      channel: meta.channel,
      masjidId: masjid._id,
      topic: getTopic(masjidIdString),
      streamUrl: fallbackStreamUrl,
      broadcastId: currentState.broadcastId,
      isLive: false,
      alreadyStopped: true,
    });
  }

  const sessionInfo = hlsStreamService.getSessionInfo(masjidIdString, { channel: meta.channel });
  const streamUrl =
    sessionInfo?.streamUrl ||
    currentState.streamUrl ||
    buildMasjidStreamUrl(masjidIdString, currentState.broadcastId || "", meta.channel);
  const broadcastId = sessionInfo?.broadcastId || currentState.broadcastId || null;

  hlsStreamService.stopSession(masjidIdString, { immediate: true, channel: meta.channel });
  setMasjidLiveState(masjid, meta, {
    isLive: false,
    streamUrl,
    broadcastId: null,
    at: new Date(),
  });
  await masjid.save();

  const logQuery = {
    masjidId: masjid._id,
    status: "active",
    channel: meta.channel,
  };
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

  const fcmResult = await sendStopNotification({
    meta,
    masjid,
    streamUrl,
    broadcastId,
  });

  if (!fcmResult?.sent) {
    console.warn(
      `[FCM] stop notification not sent for masjid ${masjidIdString} channel=${meta.channel}. reason=${fcmResult?.reason || "unknown"}`,
    );
  }

  return res.status(200).json({
    message: `${meta.channel} broadcast stopped`,
    channel: meta.channel,
    masjidId: masjid._id,
    topic: getTopic(masjidIdString),
    streamUrl,
    broadcastId,
    isLive: false,
    fcm: fcmResult,
  });
}

const startBroadcast = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;
  return startBroadcastCore({ req, res, masjidId, channel: "azaan" });
});

const stopBroadcast = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;
  return stopBroadcastCore({ req, res, masjidId, channel: "azaan" });
});

const startMyBroadcast = asyncHandler(async (req, res) => {
  return startBroadcastCore({ req, res, masjidId: null, channel: "azaan" });
});

const stopMyBroadcast = asyncHandler(async (req, res) => {
  return stopBroadcastCore({ req, res, masjidId: null, channel: "azaan" });
});

const startMyJumaBroadcast = asyncHandler(async (req, res) => {
  return startBroadcastCore({ req, res, masjidId: null, channel: "juma" });
});

const stopMyJumaBroadcast = asyncHandler(async (req, res) => {
  return stopBroadcastCore({ req, res, masjidId: null, channel: "juma" });
});

module.exports = {
  startBroadcast,
  stopBroadcast,
  startMyBroadcast,
  stopMyBroadcast,
  startMyJumaBroadcast,
  stopMyJumaBroadcast,
};
