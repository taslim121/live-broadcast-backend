const { env } = require("../config/env");

function buildMasjidHlsUrl(masjidId, broadcastId = "") {
  const cleanBaseUrl = env.hlsBaseUrl.replace(/\/+$/, "");
  if (broadcastId) {
    return `${cleanBaseUrl}/live/${masjidId}/${broadcastId}/index.m3u8`;
  }
  return `${cleanBaseUrl}/live/${masjidId}/index.m3u8`;
}

module.exports = {
  buildMasjidHlsUrl,
};
