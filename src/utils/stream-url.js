const { env } = require("../config/env");

function buildMasjidHlsUrl(masjidId) {
  const cleanBaseUrl = env.hlsBaseUrl.replace(/\/+$/, "");
  return `${cleanBaseUrl}/live/${masjidId}/index.m3u8`;
}

module.exports = {
  buildMasjidHlsUrl,
};
