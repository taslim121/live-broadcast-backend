const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { env } = require("../config/env");

const activeSessions = new Map();
const CHUNK_STALE_MS = 15000;
const START_GRACE_MS = 20000;

function getStreamDir(masjidId) {
  return path.join(env.hlsOutputDir, "live", masjidId);
}

function clearAndPrepareDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
  fs.mkdirSync(dirPath, { recursive: true });
}

function resolveSegmentPattern() {
  if (env.hlsSegmentType === "fmp4") {
    return "seg_%06d.m4s";
  }
  return "seg_%06d.ts";
}

function startSession(masjidId) {
  const existing = activeSessions.get(masjidId);
  if (existing && isSessionHealthy(masjidId)) {
    return existing;
  }
  if (existing) {
    stopSession(masjidId, { immediate: true });
  }

  const streamDir = getStreamDir(masjidId);
  clearAndPrepareDir(streamDir);

  const outputPlaylist = "index.m3u8";
  const segmentPattern = resolveSegmentPattern();
  const ffmpegArgs = [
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
    "64k",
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
    activeSessions.delete(masjidId);
    console.log(`[FFmpeg:${masjidId}] exited with code ${code}`);
  });

  const session = {
    masjidId,
    ffmpegProcess,
    startedAt: Date.now(),
    lastChunkAt: 0,
    chunkCount: 0,
  };

  activeSessions.set(masjidId, session);
  return session;
}

function pushChunk(masjidId, audioChunk) {
  const session = activeSessions.get(masjidId);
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
  const session = activeSessions.get(masjidId);
  if (!session) {
    return;
  }

  if (options.immediate) {
    activeSessions.delete(masjidId);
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
}

function isSessionActive(masjidId) {
  return activeSessions.has(masjidId);
}

function isSessionHealthy(masjidId) {
  const session = activeSessions.get(masjidId);
  if (!session) {
    return false;
  }

  if (session.ffmpegProcess.killed || session.ffmpegProcess.exitCode !== null) {
    activeSessions.delete(masjidId);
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
  return Array.from(activeSessions.keys());
}

module.exports = {
  startSession,
  pushChunk,
  stopSession,
  isSessionActive,
  isSessionHealthy,
  getActiveSessionIds,
};
