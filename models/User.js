const mongoose = require("mongoose");
const userSchema = new mongoose.Schema({
  fullName: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  profilePicture: { type: String, default: "" },
  bio: { type: String, default: "", maxlength: 300 },
  studentId: { type: String, default: "", trim: true, maxlength: 50 },
  program: { type: String, default: "" },
  yearLevel: { type: String, default: "" },
  role: { type: String, enum: ["student", "reviewer", "admin"], default: "student" },
  failedLogins: { type: Number, default: 0 },
  lockUntil: Date
}, { timestamps: true });
module.exports = mongoose.model("User", userSchema);
