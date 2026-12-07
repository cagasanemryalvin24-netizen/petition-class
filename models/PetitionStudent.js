const mongoose = require("mongoose");
module.exports = mongoose.model("PetitionStudent", new mongoose.Schema({
  petitionId: { type: mongoose.Schema.Types.ObjectId, ref: "Petition", required: true, index: true },
  studentId: String,
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
  studentEmail: String,
  studentName: { type: String, required: true },
  program: String,
  yearLevel: Number
}));
