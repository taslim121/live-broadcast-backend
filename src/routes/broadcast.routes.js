const express = require("express");
const {
  startBroadcast,
  stopBroadcast,
  startMyBroadcast,
  stopMyBroadcast,
  startMyJumaBroadcast,
  stopMyJumaBroadcast,
} = require("../controllers/broadcast.controller");
const { requireAuth, requireRole } = require("../middlewares/auth.middleware");

const router = express.Router();

router.post("/start", requireAuth, requireRole("masjid"), startMyBroadcast);
router.post("/stop", requireAuth, requireRole("masjid"), stopMyBroadcast);
router.post("/juma/start", requireAuth, requireRole("masjid"), startMyJumaBroadcast);
router.post("/juma/stop", requireAuth, requireRole("masjid"), stopMyJumaBroadcast);
router.post("/start/:masjidId", requireAuth, requireRole("masjid"), startBroadcast);
router.post("/stop/:masjidId", requireAuth, requireRole("masjid"), stopBroadcast);

module.exports = router;
