const mongoose = require("mongoose");
const Masjid = require("../models/Masjid");
const User = require("../models/User");
const asyncHandler = require("../utils/async-handler");
const { buildMasjidHlsUrl } = require("../utils/stream-url");

function toPublicMasjid(masjidDoc) {
  const masjid = masjidDoc.toObject ? masjidDoc.toObject() : masjidDoc;
  const masjidId = masjid._id.toString();
  const streamUrl =
    masjid.isLive && masjid.activeBroadcastId
      ? buildMasjidHlsUrl(masjidId, masjid.activeBroadcastId)
      : buildMasjidHlsUrl(masjidId);
  return {
    ...masjid,
    streamUrl,
  };
}

const listMasjids = asyncHandler(async (req, res) => {
  const masjids = await Masjid.find().sort({ createdAt: -1 });
  return res.status(200).json({ masjids: masjids.map(toPublicMasjid) });
});

const getMyMasjid = asyncHandler(async (req, res) => {
  const masjid = await Masjid.findOne({ createdBy: req.user._id });
  return res.status(200).json({ masjid: masjid ? toPublicMasjid(masjid) : null });
});

const createMasjid = asyncHandler(async (req, res) => {
  const { name, location } = req.body;

  const existingMasjid = await Masjid.findOne({ createdBy: req.user._id });
  if (existingMasjid) {
    return res.status(409).json({ message: "Only one masjid is allowed per masjid account" });
  }

  const masjidId = new mongoose.Types.ObjectId();
  const masjid = await Masjid.create({
    _id: masjidId,
    name,
    location,
    streamUrl: buildMasjidHlsUrl(masjidId.toString()),
    createdBy: req.user._id,
  });

  return res.status(201).json({
    message: "Masjid created",
    masjid: toPublicMasjid(masjid),
  });
});

const subscribeToMasjid = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const masjid = await Masjid.findById(masjidId);
  if (!masjid) {
    return res.status(404).json({ message: "Masjid not found" });
  }

  const subscribedMasjids = (req.user.subscribedMasjids || []).map((id) => id.toString());
  if (subscribedMasjids.includes(masjid._id.toString())) {
    return res.status(200).json({
      message: "Already subscribed",
      topic: `masjid_${masjid._id.toString()}`,
      masjidId: masjid._id,
      subscribedMasjids: [masjid._id.toString()],
    });
  }

  if (subscribedMasjids.length > 0) {
    return res.status(409).json({
      message: "You can subscribe to only one masjid at a time. Unsubscribe first.",
      currentMasjidId: subscribedMasjids[0],
    });
  }

  await User.updateOne({ _id: req.user._id }, { $set: { subscribedMasjids: [masjid._id] } });

  return res.status(200).json({
    message: "Subscribed successfully",
    topic: `masjid_${masjid._id.toString()}`,
    masjidId: masjid._id,
    subscribedMasjids: [masjid._id.toString()],
  });
});

const unsubscribeFromMasjid = asyncHandler(async (req, res) => {
  const { masjidId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(masjidId)) {
    return res.status(400).json({ message: "Invalid masjidId" });
  }

  const subscribedMasjids = (req.user.subscribedMasjids || []).map((id) => id.toString());
  if (!subscribedMasjids.includes(masjidId)) {
    return res.status(200).json({
      message: "Already unsubscribed",
      topic: `masjid_${masjidId}`,
      masjidId,
      subscribedMasjids: subscribedMasjids.slice(0, 1),
    });
  }

  await User.updateOne({ _id: req.user._id }, { $set: { subscribedMasjids: [] } });

  return res.status(200).json({
    message: "Unsubscribed successfully",
    topic: `masjid_${masjidId}`,
    masjidId,
    subscribedMasjids: [],
  });
});

module.exports = {
  listMasjids,
  getMyMasjid,
  createMasjid,
  subscribeToMasjid,
  unsubscribeFromMasjid,
};
