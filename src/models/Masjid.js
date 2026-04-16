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
    jumaStreamUrl: {
      type: String,
      default: "",
      trim: true,
    },
    activeJumaBroadcastId: {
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
    isJumaLive: {
      type: Boolean,
      default: false,
    },
    timezone: {
      type: String,
      default: "Asia/Kolkata",
      trim: true,
    },
    salahTimings: {
      fajr: { type: String, default: "" },
      zuhr: { type: String, default: "" },
      asr: { type: String, default: "" },
      maghrib: { type: String, default: "" },
      isha: { type: String, default: "" },
    },
    lastBroadcastStartedAt: {
      type: Date,
      default: null,
    },
    lastBroadcastStoppedAt: {
      type: Date,
      default: null,
    },
    lastJumaStartedAt: {
      type: Date,
      default: null,
    },
    lastJumaStoppedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("Masjid", masjidSchema);
