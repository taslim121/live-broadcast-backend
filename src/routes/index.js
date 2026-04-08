const express = require("express");
const authRoutes = require("./auth.routes");
const masjidRoutes = require("./masjid.routes");
const broadcastRoutes = require("./broadcast.routes");

const router = express.Router();

router.use("/auth", authRoutes);
router.use("/masjid", masjidRoutes);
router.use("/broadcast", broadcastRoutes);

module.exports = router;
