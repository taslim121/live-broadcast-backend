const { env } = require("../config/env");

function buildMasjidStreamUrl(masjidId, broadcastId = "", channel = "azaan") {
  const cleanBaseUrl = env.hlsBaseUrl.replace(/\/+$/, "");
  const channelPath = channel === "juma" ? "live-juma" : "live";
  if (broadcastId) {
    return `${cleanBaseUrl}/${channelPath}/${masjidId}/${broadcastId}/index.m3u8`;
  }
  return `${cleanBaseUrl}/${channelPath}/${masjidId}/index.m3u8`;
}

function buildMasjidHlsUrl(masjidId, broadcastId = "") {
  return buildMasjidStreamUrl(masjidId, broadcastId, "azaan");
}

function buildMasjidJumaHlsUrl(masjidId, broadcastId = "") {
  return buildMasjidStreamUrl(masjidId, broadcastId, "juma");
}

module.exports = {
  buildMasjidStreamUrl,
  buildMasjidHlsUrl,
  buildMasjidJumaHlsUrl,
};
