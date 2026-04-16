const SALAH_KEYS = ["fajr", "zuhr", "asr", "maghrib", "isha"];

function normalizeTimeString(rawValue) {
  if (typeof rawValue !== "string") {
    return "";
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return "";
  }
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) {
    return "";
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (Number.isNaN(hours) || Number.isNaN(minutes)) {
    return "";
  }
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return "";
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function normalizeSalahTimings(rawTimings = {}) {
  return SALAH_KEYS.reduce((acc, key) => {
    acc[key] = normalizeTimeString(rawTimings?.[key]);
    return acc;
  }, {});
}

function getMinutesFromTime(timeString) {
  if (!timeString) {
    return null;
  }
  const [hoursStr, minutesStr] = timeString.split(":");
  const hours = Number(hoursStr);
  const minutes = Number(minutesStr);
  if (Number.isNaN(hours) || Number.isNaN(minutes)) {
    return null;
  }
  return hours * 60 + minutes;
}

function getCurrentMinutesInTimezone(timezone) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone,
  });
  const parts = formatter.formatToParts(new Date());
  const hourPart = parts.find((part) => part.type === "hour");
  const minutePart = parts.find((part) => part.type === "minute");
  const hours = Number(hourPart?.value || 0);
  const minutes = Number(minutePart?.value || 0);
  return hours * 60 + minutes;
}

function getClosestMinuteDistance(a, b) {
  const diff = Math.abs(a - b);
  return Math.min(diff, 1440 - diff);
}

function getAzaanWindowState({ timings, timezone, windowMinutes }) {
  const normalized = normalizeSalahTimings(timings);
  const currentMinutes = getCurrentMinutesInTimezone(timezone || "Asia/Kolkata");

  const validEntries = SALAH_KEYS.map((key) => ({
    salah: key,
    time: normalized[key],
    minutes: getMinutesFromTime(normalized[key]),
  })).filter((entry) => entry.minutes !== null);

  if (!validEntries.length) {
    return {
      allowed: false,
      reason: "No valid salah timings configured",
      currentMinutes,
      nearestSalah: null,
    };
  }

  let nearest = null;
  for (const entry of validEntries) {
    const distance = getClosestMinuteDistance(currentMinutes, entry.minutes);
    if (!nearest || distance < nearest.distance) {
      nearest = { ...entry, distance };
    }
  }

  return {
    allowed: nearest.distance <= windowMinutes,
    reason: nearest.distance <= windowMinutes ? "" : "Outside allowed azaan window",
    currentMinutes,
    nearestSalah: nearest,
  };
}

module.exports = {
  SALAH_KEYS,
  normalizeSalahTimings,
  getAzaanWindowState,
};
