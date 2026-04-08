const express = require("express");
const { register, login, me } = require("../controllers/auth.controller");
const { validateRequest } = require("../middlewares/validate.middleware");
const { registerValidation, loginValidation } = require("../validators/auth.validator");
const { requireAuth } = require("../middlewares/auth.middleware");

const router = express.Router();

router.post("/register", registerValidation, validateRequest, register);
router.post("/login", loginValidation, validateRequest, login);
router.get("/me", requireAuth, me);

module.exports = router;
