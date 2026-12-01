const router = require("express").Router();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { requireAuth } = require("../middleware/auth");

router.post("/register", async (req, res) => {
  try {
    const { fullName, email, password } = req.body;
    if (!fullName || !email || !password || password.length < 8)
      return res.status(400).json({ message: "Fill all fields. Password needs 8+ characters." });
    if (await User.findOne({ email: email.toLowerCase() }))
      return res.status(409).json({ message: "Email already registered." });
    const passwordHash = await bcrypt.hash(password, 10);
    await User.create({ fullName, email, passwordHash }); // role defaults to student
    res.status(201).json({ message: "Account created." });
  } catch (e) {
    res.status(500).json({ message: "Server error." });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const bad = () => res.status(401).json({ message: "Invalid email or password." });
    const user = await User.findOne({ email: (email || "").toLowerCase() });
    if (!user) return bad();
    if (user.lockUntil && user.lockUntil > Date.now())
      return res.status(423).json({ message: "Account locked. Try again in a few minutes." });

    const ok = await bcrypt.compare(password || "", user.passwordHash);
    if (!ok) {
      user.failedLogins += 1;
      if (user.failedLogins >= 5) { user.lockUntil = Date.now() + 15 * 60 * 1000; user.failedLogins = 0; }
      await user.save();
      return bad();
    }
    user.failedLogins = 0; user.lockUntil = undefined; await user.save();

    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: "2h" });
    res.json({ token, user: { id: user._id, fullName: user.fullName, role: user.role } });
  } catch (e) {
    res.status(500).json({ message: "Server error." });
  }
});


router.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-passwordHash -failedLogins -lockUntil");
    if (!user) return res.status(404).json({ message: "Account not found." });
    res.json({ user });
  } catch (e) { res.status(500).json({ message: "Server error." }); }
});

router.patch("/me", requireAuth, async (req, res) => {
  try {
    const { fullName, email, profilePicture, bio, studentId, program, yearLevel } = req.body;
    if (!fullName?.trim() || !email?.trim())
      return res.status(400).json({ message: "Name and email are required." });
    if (studentId != null && typeof studentId !== "string")
      return res.status(400).json({ message: "Student ID must be text." });
    if (studentId && studentId.trim().length > 50)
      return res.status(400).json({ message: "Student ID must be 50 characters or fewer." });
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail, _id: { $ne: req.user.id } });
    if (existing) return res.status(409).json({ message: "That email is already in use." });
    if (profilePicture != null && typeof profilePicture !== "string")
      return res.status(400).json({ message: "Profile picture must be an image URL or uploaded image." });
    const picture = (profilePicture || "").trim();
    const isHttpUrl = /^https?:\/\//i.test(picture);
    const isUploadedJpeg = picture.length <= 500_000 &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(picture);
    if (picture && !isHttpUrl && !isUploadedJpeg)
      return res.status(400).json({ message: "Profile picture must be a valid image URL or uploaded image." });
    const user = await User.findByIdAndUpdate(req.user.id, {
      fullName: fullName.trim(), email: normalizedEmail,
      profilePicture: picture, bio: (bio || "").trim().slice(0, 300),
      studentId: (studentId || "").trim().slice(0, 50),
      program: (program || "").trim(), yearLevel: (yearLevel || "").trim()
    }, { new: true, runValidators: true }).select("-passwordHash -failedLogins -lockUntil");
    if (!user) return res.status(404).json({ message: "Account not found." });
    res.json({ message: "Profile updated successfully.", user });
  } catch (e) { res.status(500).json({ message: "Server error." }); }
});

router.patch("/me/password", requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || newPassword.length < 8)
      return res.status(400).json({ message: "Enter your current password and a new password with at least 8 characters." });
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: "Account not found." });
    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) return res.status(400).json({ message: "Your current password is incorrect." });
    user.passwordHash = await bcrypt.hash(newPassword, 10);
    await user.save();
    res.json({ message: "Password changed successfully. Please log in again." });
  } catch (e) { res.status(500).json({ message: "Server error." }); }
});

module.exports = router;
