const mongoose = require("mongoose");

const petitionInvitationSchema = new mongoose.Schema({
  petitionId: { type: mongoose.Schema.Types.ObjectId, ref: "Petition", required: true, index: true },
  inviterId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  inviteeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  status: { type: String, enum: ["pending", "accepted", "declined"], default: "pending", index: true }
}, { timestamps: true });

petitionInvitationSchema.index({ petitionId: 1, inviteeId: 1 }, { unique: true });

module.exports = mongoose.model("PetitionInvitation", petitionInvitationSchema);
