const mongoose = require("mongoose");

const masjidSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    location: {
      type: String,
      required: true,
      trim: true,
    },
    streamUrl: {
      type: String,
      required: true,
      trim: true,
    },
    activeBroadcastId: {
      type: String,
      default: null,
      trim: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    isLive: {
      type: Boolean,
      default: false,
    },
    lastBroadcastStartedAt: {
      type: Date,
      default: null,
    },
    lastBroadcastStoppedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("Masjid", masjidSchema);
