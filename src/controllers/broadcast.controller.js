const mongoose = require("mongoose");
const Masjid = require("../models/Masjid");
const BroadcastLog = require("../models/BroadcastLog");
const asyncHandler = require("../utils/async-handler");
const { sendTopicNotification } = require("../config/firebase");
const { buildMasjidHlsUrl } = require("../utils/stream-url");
const hlsStreamService = require("../services/hls-stream.service");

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

async function startBroadcastCore({ req, res, masjidId }) {
  if (masjidId && !mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const { masjid, error } = await ensureMasjidOwnership({
    masjidId,
    userId: req.user._id,
  });

  if (error) {
    return res.status(error.code).json({ message: error.message });
  }

  const masjidIdString = masjid._id.toString();
  console.log(
    `[Broadcast] start request received. userId=${req.user._id.toString()} masjidId=${masjidIdString}`,
  );
  const hasActiveSession = hlsStreamService.isSessionActive(masjidIdString);
  const hasHealthySession = hlsStreamService.isSessionHealthy(masjidIdString);

  if (masjid.isLive) {
    if (!hasHealthySession) {
      // Self-heal stale DB state when FFmpeg/session already ended unexpectedly.
      masjid.isLive = false;
      masjid.lastBroadcastStoppedAt = new Date();
      await masjid.save();
      if (hasActiveSession) {
        hlsStreamService.stopSession(masjidIdString, { immediate: true });
      }

      await BroadcastLog.findOneAndUpdate(
        { masjidId: masjid._id, status: "active" },
        {
          $set: {
            status: "stopped",
            stoppedAt: masjid.lastBroadcastStoppedAt,
          },
        },
        { sort: { createdAt: -1 } },
      );
    } else {
      const topic = `masjid_${masjidIdString}`;
      const streamUrl = buildMasjidHlsUrl(masjidIdString);
      const fcmResult = await sendTopicNotification({
        topic,
        android: {
          priority: "high",
        },
        data: {
          title: "Azaan Started",
          body: `${masjid.name} is already live. Tap to listen.`,
          eventType: "AZAAN_STARTED",
          masjidId: masjidIdString,
          masjidName: masjid.name,
          streamUrl,
          streamProtocol: "LL-HLS",
          sentAt: String(Date.now()),
        },
      });
      return res.status(200).json({
        message: "Broadcast already active for this masjid",
        masjidId: masjid._id,
        topic,
        streamUrl,
        isLive: true,
        alreadyActive: true,
        fcm: fcmResult,
      });
    }
  }

  if (!masjid.isLive && hasActiveSession && !hasHealthySession) {
    hlsStreamService.stopSession(masjidIdString, { immediate: true });
  }

  masjid.streamUrl = buildMasjidHlsUrl(masjidIdString);
  masjid.isLive = true;
  masjid.lastBroadcastStartedAt = new Date();
  await masjid.save();

  const log = await BroadcastLog.create({
    masjidId: masjid._id,
    startedBy: req.user._id,
    startedAt: masjid.lastBroadcastStartedAt,
    status: "active",
  });

  const topic = `masjid_${masjidIdString}`;
  const fcmResult = await sendTopicNotification({
    topic,
    android: {
      priority: "high",
    },
    data: {
      title: "Azaan Started",
      body: `${masjid.name} has started live Azaan. Tap to listen.`,
      eventType: "AZAAN_STARTED",
      masjidId: masjidIdString,
      masjidName: masjid.name,
      streamUrl: masjid.streamUrl,
      streamProtocol: "LL-HLS",
      sentAt: String(Date.now()),
    },
  });

  if (!fcmResult?.sent) {
    console.warn(
      `[FCM] start notification not sent for masjid ${masjidIdString}. reason=${fcmResult?.reason || "unknown"}`,
    );
  }

  return res.status(200).json({
    message: "Broadcast started",
    masjidId: masjid._id,
    topic,
    streamUrl: masjid.streamUrl,
    isLive: masjid.isLive,
    broadcastLogId: log._id,
    fcm: fcmResult,
  });
}

async function stopBroadcastCore({ req, res, masjidId }) {
  if (masjidId && !mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const { masjid, error } = await ensureMasjidOwnership({
    masjidId,
    userId: req.user._id,
  });

  if (error) {
    return res.status(error.code).json({ message: error.message });
  }

  console.log(
    `[Broadcast] stop request received. userId=${req.user._id.toString()} masjidId=${masjid._id.toString()}`,
  );

  if (!masjid.isLive) {
    hlsStreamService.stopSession(masjid._id.toString(), { immediate: true });
    return res.status(200).json({
      message: "Broadcast already stopped for this masjid",
      masjidId: masjid._id,
      topic: `masjid_${masjid._id.toString()}`,
      streamUrl: buildMasjidHlsUrl(masjid._id.toString()),
      isLive: false,
      alreadyStopped: true,
    });
  }

  hlsStreamService.stopSession(masjid._id.toString(), { immediate: true });
  masjid.isLive = false;
  masjid.lastBroadcastStoppedAt = new Date();
  await masjid.save();

  await BroadcastLog.findOneAndUpdate(
    { masjidId: masjid._id, status: "active" },
    {
      $set: {
        status: "stopped",
        stoppedAt: masjid.lastBroadcastStoppedAt,
      },
    },
    { sort: { createdAt: -1 } },
  );

  const topic = `masjid_${masjid._id.toString()}`;
  const fcmResult = await sendTopicNotification({
    topic,
    android: {
      priority: "normal",
    },
    data: {
      title: "Azaan Ended",
      body: `${masjid.name} live stream has ended.`,
      eventType: "AZAAN_STOPPED",
      masjidId: masjid._id.toString(),
      masjidName: masjid.name,
      streamUrl: masjid.streamUrl,
      streamProtocol: "LL-HLS",
      sentAt: String(Date.now()),
    },
  });

  if (!fcmResult?.sent) {
    console.warn(
      `[FCM] stop notification not sent for masjid ${masjid._id.toString()}. reason=${fcmResult?.reason || "unknown"}`,
    );
  }

  return res.status(200).json({
    message: "Broadcast stopped",
    masjidId: masjid._id,
    topic,
    streamUrl: masjid.streamUrl,
    isLive: masjid.isLive,
    fcm: fcmResult,
  });
}

const startBroadcast = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;
  return startBroadcastCore({ req, res, masjidId });
});

const stopBroadcast = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;
  return stopBroadcastCore({ req, res, masjidId });
});

const startMyBroadcast = asyncHandler(async (req, res) => {
  return startBroadcastCore({ req, res, masjidId: null });
});

const stopMyBroadcast = asyncHandler(async (req, res) => {
  return stopBroadcastCore({ req, res, masjidId: null });
});

module.exports = {
  startBroadcast,
  stopBroadcast,
  startMyBroadcast,
  stopMyBroadcast,
};
