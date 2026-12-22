const mongoose = require("mongoose");

const mediaSchema = new mongoose.Schema({
  link: {
    type: String,
    required: [true, "Link is required"],
  },
  name: {
    type: String,
    default: '',
  },
  translated: {
    type: String,
    default: null,
  },
  translatedName: {
    type: String,
    default: null,
  },
});

module.exports = mongoose.model("Media", mediaSchema);