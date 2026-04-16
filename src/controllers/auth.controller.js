const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const User = require("../models/User");
const Masjid = require("../models/Masjid");
const asyncHandler = require("../utils/async-handler");
const { signAuthToken } = require("../utils/jwt");
const { env } = require("../config/env");
const { buildMasjidHlsUrl, buildMasjidJumaHlsUrl } = require("../utils/stream-url");
const { normalizeSalahTimings } = require("../utils/salah-timing");

function toPublicMasjid(masjidDoc) {
  if (!masjidDoc) {
    return null;
  }

  const masjid = masjidDoc.toObject ? masjidDoc.toObject() : masjidDoc;
  const masjidId = masjid._id.toString();
  const streamUrl =
    masjid.isLive && masjid.activeBroadcastId
      ? buildMasjidHlsUrl(masjidId, masjid.activeBroadcastId)
      : buildMasjidHlsUrl(masjidId);
  const jumaStreamUrl =
    masjid.isJumaLive && masjid.activeJumaBroadcastId
      ? buildMasjidJumaHlsUrl(masjidId, masjid.activeJumaBroadcastId)
      : buildMasjidJumaHlsUrl(masjidId);
  return {
    ...masjid,
    streamUrl,
    jumaStreamUrl,
    timezone: masjid.timezone || env.defaultMasjidTimezone,
    salahTimings: normalizeSalahTimings(masjid.salahTimings || {}),
  };
}

function toSubscribedMasjidIds(user) {
  return (user?.subscribedMasjids || []).map((id) => id.toString());
}

async function normalizeSingleSubscription(user) {
  const subscribed = toSubscribedMasjidIds(user);
  if (subscribed.length <= 1) {
    return subscribed;
  }

  const keep = subscribed[0];
  user.subscribedMasjids = [keep];
  await user.save();
  return [keep];
}

async function getOwnedMasjid(user) {
  if (user.role !== "masjid") {
    return null;
  }

  const masjid = await Masjid.findOne({ createdBy: user._id });
  return toPublicMasjid(masjid);
}

const register = asyncHandler(async (req, res) => {
  const { name, email, password, role, masjidName, masjidLocation } = req.body;

  const existingUser = await User.findOne({ email });
  if (existingUser) {
    return res.status(409).json({ message: "Email already registered" });
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  const user = await User.create({
    name,
    email,
    password: hashedPassword,
    role,
  });

  let ownedMasjid = null;
  if (user.role === "masjid") {
    const masjidId = new mongoose.Types.ObjectId();
    const createdMasjid = await Masjid.create({
      _id: masjidId,
      name: masjidName,
      location: masjidLocation,
      streamUrl: buildMasjidHlsUrl(masjidId.toString()),
      jumaStreamUrl: buildMasjidJumaHlsUrl(masjidId.toString()),
      timezone: env.defaultMasjidTimezone,
      salahTimings: normalizeSalahTimings({}),
      createdBy: user._id,
    });
    ownedMasjid = toPublicMasjid(createdMasjid);
  }

  const token = signAuthToken(user._id.toString());

  return res.status(201).json({
    message: "Registered successfully",
    token,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      ownedMasjid,
    },
  });
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email });
  if (!user) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const passwordMatches = await bcrypt.compare(password, user.password);
  if (!passwordMatches) {
    return res.status(401).json({ message: "Invalid credentials" });
  }

  const subscribedMasjids = await normalizeSingleSubscription(user);
  const ownedMasjid = await getOwnedMasjid(user);
  const token = signAuthToken(user._id.toString());

  return res.status(200).json({
    message: "Login successful",
    token,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      subscribedMasjids,
      ownedMasjid,
    },
  });
});

const me = asyncHandler(async (req, res) => {
  const subscribedMasjids = await normalizeSingleSubscription(req.user);
  const ownedMasjid = await getOwnedMasjid(req.user);

  return res.status(200).json({
    user: {
      ...req.user.toObject(),
      subscribedMasjids,
      ownedMasjid,
    },
  });
});

module.exports = {
  register,
  login,
  me,
};
