const mongoose = require("mongoose");

const broadcastLogSchema = new mongoose.Schema(
  {
    masjidId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Masjid",
      required: true,
      index: true,
    },
    startedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    startedAt: {
      type: Date,
      required: true,
    },
    broadcastId: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },
    streamUrl: {
      type: String,
      required: true,
      trim: true,
    },
    channel: {
      type: String,
      enum: ["azaan", "juma"],
      default: "azaan",
      index: true,
    },
    stoppedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["active", "stopped"],
      default: "active",
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("BroadcastLog", broadcastLogSchema);
