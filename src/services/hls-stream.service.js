const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { env } = require("../config/env");
const { buildMasjidStreamUrl } = require("../utils/stream-url");

const activeSessions = new Map();
const cleanupTimers = new Map();
const CHUNK_STALE_MS = 15000;
const START_GRACE_MS = 20000;
const SESSION_CLEANUP_DELAY_MS = Math.max(
  0,
  Number(env.hlsSessionCleanupDelayMs || 120000),
);

function getMasjidDir(masjidId) {
  return path.join(env.hlsOutputDir, "live", masjidId);
}

function normalizeChannel(channel = "azaan") {
  return channel === "juma" ? "juma" : "azaan";
}

function getChannelDirName(channel = "azaan") {
  return normalizeChannel(channel) === "juma" ? "live-juma" : "live";
}

function getSessionKey(masjidId, channel = "azaan") {
  return `${normalizeChannel(channel)}:${masjidId}`;
}

function getMasjidChannelDir(masjidId, channel = "azaan") {
  return path.join(env.hlsOutputDir, getChannelDirName(channel), masjidId);
}

function clearAndPrepareDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
  fs.mkdirSync(dirPath, { recursive: true });
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function scheduleSessionCleanup(streamDir, masjidId, broadcastId) {
  if (!streamDir) {
    return;
  }

  const existingTimer = cleanupTimers.get(streamDir);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timer = setTimeout(() => {
    cleanupTimers.delete(streamDir);
    try {
      fs.rmSync(streamDir, { recursive: true, force: true });
      console.log(
        `[HLS] cleaned stream folder for masjid ${masjidId} broadcast ${broadcastId}`,
      );
    } catch (error) {
      console.warn(
        `[HLS] cleanup failed for masjid ${masjidId} broadcast ${broadcastId}: ${error.message}`,
      );
    }
  }, SESSION_CLEANUP_DELAY_MS);

  cleanupTimers.set(streamDir, timer);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
}

function generateBroadcastId() {
  const now = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${now}${rand}`;
}

function resolveSegmentPattern() {
  if (env.hlsSegmentType === "fmp4") {
    return "seg_%06d.m4s";
  }
  return "seg_%06d.ts";
}

function withOptionalAudioFilters(args) {
  const filterChain = (env.audioFilterChain || "").trim();
  if (!filterChain) {
    return [...args];
  }
  const updatedArgs = [...args];
  const outputTarget = updatedArgs.pop();
  updatedArgs.push("-af", filterChain);
  if (outputTarget) {
    updatedArgs.push(outputTarget);
  }
  return updatedArgs;
}

function startSession(masjidId, options = {}) {
  const channel = normalizeChannel(options.channel);
  const sessionKey = getSessionKey(masjidId, channel);
  const existing = activeSessions.get(sessionKey);
  if (existing && isSessionHealthy(masjidId, { channel })) {
    return existing;
  }
  if (existing) {
    stopSession(masjidId, { immediate: true, channel });
  }

  const broadcastId = options.broadcastId || generateBroadcastId();
  const masjidDir = getMasjidChannelDir(masjidId, channel);
  ensureDir(masjidDir);
  const streamDir = path.join(masjidDir, broadcastId);
  clearAndPrepareDir(streamDir);

  const outputPlaylist = "index.m3u8";
  const segmentPattern = resolveSegmentPattern();
  const baseFfmpegArgs = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "s16le",
    "-ar",
    String(env.audioSampleRate),
    "-ac",
    String(env.audioChannels),
    "-i",
    "pipe:0",
    "-fflags",
    "nobuffer",
    "-flags",
    "low_delay",
    "-c:a",
    "aac",
    "-b:a",
    String(env.audioBitrate),
    "-profile:a",
    "aac_low",
    "-f",
    "hls",
    "-hls_segment_type",
    env.hlsSegmentType,
    "-hls_time",
    String(env.hlsSegmentDuration),
    "-hls_list_size",
    String(env.hlsListSize),
    "-hls_delete_threshold",
    String(env.hlsDeleteThreshold),
    "-hls_flags",
    env.hlsFlags,
    "-hls_segment_filename",
    segmentPattern,
    "-flush_packets",
    "1",
    outputPlaylist,
  ];
  const ffmpegArgs = withOptionalAudioFilters(baseFfmpegArgs);

  if (env.hlsSegmentType === "fmp4") {
    ffmpegArgs.splice(ffmpegArgs.length - 1, 0, "-hls_fmp4_init_filename", "init.mp4");
  }

  const ffmpegProcess = spawn(env.ffmpegPath, ffmpegArgs, {
    cwd: streamDir,
    stdio: ["pipe", "ignore", "pipe"],
  });

  ffmpegProcess.stderr.on("data", (chunk) => {
    const message = chunk.toString().trim();
    if (message) {
      console.log(`[FFmpeg:${masjidId}] ${message}`);
    }
  });

  ffmpegProcess.on("error", (error) => {
    console.error(`[FFmpeg:${masjidId}] process error:`, error.message);
  });

  ffmpegProcess.on("close", (code) => {
    activeSessions.delete(sessionKey);
    scheduleSessionCleanup(streamDir, masjidId, broadcastId);
    console.log(`[FFmpeg:${channel}:${masjidId}] exited with code ${code}`);
  });

  const session = {
    sessionKey,
    masjidId,
    channel,
    broadcastId,
    streamDir,
    streamUrl: buildMasjidStreamUrl(masjidId, broadcastId, channel),
    ffmpegProcess,
    startedAt: Date.now(),
    lastChunkAt: 0,
    chunkCount: 0,
  };

  activeSessions.set(sessionKey, session);
  return session;
}

function pushChunk(masjidId, audioChunk, options = {}) {
  const channel = normalizeChannel(options.channel);
  const sessionKey = getSessionKey(masjidId, channel);
  const session = activeSessions.get(sessionKey);
  if (!session) {
    throw new Error("Mic session is not started");
  }

  if (!audioChunk) {
    throw new Error("Invalid audio chunk");
  }

  let chunkBuffer;
  if (Buffer.isBuffer(audioChunk)) {
    chunkBuffer = audioChunk;
  } else if (audioChunk instanceof Uint8Array) {
    chunkBuffer = Buffer.from(audioChunk);
  } else if (typeof audioChunk === "string") {
    chunkBuffer = Buffer.from(audioChunk, "base64");
  } else if (audioChunk?.type === "Buffer" && Array.isArray(audioChunk?.data)) {
    chunkBuffer = Buffer.from(audioChunk.data);
  } else {
    throw new Error("Unsupported audio chunk format");
  }

  if (!chunkBuffer.length) {
    return;
  }

  if (session.ffmpegProcess.killed || session.ffmpegProcess.exitCode !== null) {
    throw new Error("Mic session has ended");
  }

  session.lastChunkAt = Date.now();
  session.chunkCount += 1;
  session.ffmpegProcess.stdin.write(chunkBuffer);
}

function stopSession(masjidId, options = {}) {
  const channel = normalizeChannel(options.channel);
  const sessionKey = getSessionKey(masjidId, channel);
  const session = activeSessions.get(sessionKey);
  if (!session) {
    return;
  }

  if (options.immediate) {
    activeSessions.delete(sessionKey);
  }

  try {
    session.ffmpegProcess.stdin.end();
    setTimeout(() => {
      if (!session.ffmpegProcess.killed) {
        session.ffmpegProcess.kill("SIGTERM");
      }
    }, 800);
  } catch (error) {
    console.error(`[FFmpeg:${masjidId}] stop error:`, error.message);
  }

  if (options.cleanup !== false) {
    scheduleSessionCleanup(session.streamDir, masjidId, session.broadcastId);
  }
}

function isSessionActive(masjidId, options = {}) {
  return activeSessions.has(getSessionKey(masjidId, options.channel));
}

function isSessionHealthy(masjidId, options = {}) {
  const channel = normalizeChannel(options.channel);
  const sessionKey = getSessionKey(masjidId, channel);
  const session = activeSessions.get(sessionKey);
  if (!session) {
    return false;
  }

  if (session.ffmpegProcess.killed || session.ffmpegProcess.exitCode !== null) {
    activeSessions.delete(sessionKey);
    return false;
  }

  const now = Date.now();
  if (now - session.startedAt <= START_GRACE_MS) {
    return true;
  }

  if (session.lastChunkAt === 0) {
    return false;
  }

  return now - session.lastChunkAt <= CHUNK_STALE_MS;
}

function getActiveSessionIds() {
  return Array.from(activeSessions.values())
    .filter((session) => session.channel === "azaan")
    .map((session) => session.masjidId);
}

function getActiveSessions() {
  return Array.from(activeSessions.values()).map((session) => ({
    sessionKey: session.sessionKey,
    masjidId: session.masjidId,
    channel: session.channel,
  }));
}

function getSessionInfo(masjidId, options = {}) {
  const channel = normalizeChannel(options.channel);
  const session = activeSessions.get(getSessionKey(masjidId, channel));
  if (!session) {
    return null;
  }
  return {
    sessionKey: session.sessionKey,
    masjidId: session.masjidId,
    channel: session.channel,
    broadcastId: session.broadcastId,
    streamDir: session.streamDir,
    streamUrl: session.streamUrl,
    startedAt: session.startedAt,
    chunkCount: session.chunkCount,
    healthy: isSessionHealthy(masjidId),
  };
}

module.exports = {
  normalizeChannel,
  getSessionKey,
  startSession,
  pushChunk,
  stopSession,
  isSessionActive,
  isSessionHealthy,
  getActiveSessionIds,
  getActiveSessions,
  getSessionInfo,
};
