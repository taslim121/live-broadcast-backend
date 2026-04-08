const { body } = require("express-validator");

const createMasjidValidation = [
  body("name").trim().notEmpty().withMessage("Masjid name is required"),
  body("location").trim().notEmpty().withMessage("Masjid location is required"),
];

module.exports = {
  createMasjidValidation,
};
