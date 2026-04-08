const express = require("express");
const {
  listMasjids,
  getMyMasjid,
  createMasjid,
  subscribeToMasjid,
  unsubscribeFromMasjid,
} = require("../controllers/masjid.controller");
const { requireAuth, requireRole } = require("../middlewares/auth.middleware");
const { validateRequest } = require("../middlewares/validate.middleware");
const { createMasjidValidation } = require("../validators/masjid.validator");

const router = express.Router();

router.get("/", requireAuth, listMasjids);
router.get("/my", requireAuth, requireRole("masjid"), getMyMasjid);
router.post(
  "/",
  requireAuth,
  requireRole("masjid"),
  createMasjidValidation,
  validateRequest,
  createMasjid,
);
router.post("/:masjidId/subscribe", requireAuth, requireRole("user"), subscribeToMasjid);
router.delete("/:masjidId/subscribe", requireAuth, requireRole("user"), unsubscribeFromMasjid);

module.exports = router;
