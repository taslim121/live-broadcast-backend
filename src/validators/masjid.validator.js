const { body } = require("express-validator");

const createMasjidValidation = [
  body("name").trim().notEmpty().withMessage("Masjid name is required"),
  body("location").trim().notEmpty().withMessage("Masjid location is required"),
];

const updateSalahTimingsValidation = [
  body("timezone")
    .optional()
    .isString()
    .trim()
    .notEmpty()
    .withMessage("Valid timezone is required"),
  body("timings")
    .exists()
    .withMessage("timings is required")
    .bail()
    .isObject()
    .withMessage("timings must be an object"),
  body("timings.fajr")
    .optional({ nullable: true })
    .matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    .withMessage("fajr must be HH:mm"),
  body("timings.zuhr")
    .optional({ nullable: true })
    .matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    .withMessage("zuhr must be HH:mm"),
  body("timings.asr")
    .optional({ nullable: true })
    .matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    .withMessage("asr must be HH:mm"),
  body("timings.maghrib")
    .optional({ nullable: true })
    .matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    .withMessage("maghrib must be HH:mm"),
  body("timings.isha")
    .optional({ nullable: true })
    .matches(/^([01]?\d|2[0-3]):([0-5]\d)$/)
    .withMessage("isha must be HH:mm"),
];

module.exports = {
  createMasjidValidation,
  updateSalahTimingsValidation,
};
