const router = require("express").Router();
const mongoose = require("mongoose");
const User = require("../models/User");
const FriendRequest = require("../models/FriendRequest");
const Notification = require("../models/Notification");
const { requireAuth, requireRole } = require("../middleware/auth");

router.use(requireAuth, requireRole("student"));

const publicStudentFields = "fullName program yearLevel bio profilePicture";

router.get("/", async (req, res) => {
  try {
    const relationships = await FriendRequest.find({
      status: "accepted",
      $or: [{ requester: req.user.id }, { recipient: req.user.id }]
    }).populate("requester", publicStudentFields).populate("recipient", publicStudentFields);

    const friends = relationships.map(item => {
      const friend = String(item.requester._id) === req.user.id ? item.recipient : item.requester;
      return { _id: friend._id, fullName: friend.fullName, program: friend.program,
        yearLevel: friend.yearLevel, bio: friend.bio, profilePicture: friend.profilePicture,
        friendsSince: item.updatedAt };
    }).filter(friend => friend._id);
    res.json(friends);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not load your friends." });
  }
});

router.get("/requests", async (req, res) => {
  try {
    const [incoming, outgoing] = await Promise.all([
      FriendRequest.find({ recipient: req.user.id, status: "pending" })
        .populate("requester", publicStudentFields).sort({ createdAt: -1 }),
      FriendRequest.find({ requester: req.user.id, status: "pending" })
        .populate("recipient", publicStudentFields).sort({ createdAt: -1 })
    ]);
    res.json({
      incoming: incoming.filter(r => r.requester).map(r => ({
        _id: r._id, student: r.requester, createdAt: r.createdAt
      })),
      outgoing: outgoing.filter(r => r.recipient).map(r => ({
        _id: r._id, student: r.recipient, createdAt: r.createdAt
      }))
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not load friend requests." });
  }
});

router.get("/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    if (query.length < 2) return res.json([]);
    const safeQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await User.find({
      _id: { $ne: req.user.id }, role: "student",
      $or: [
        { fullName: { $regex: safeQuery, $options: "i" } },
        { email: { $regex: safeQuery, $options: "i" } }
      ]
    }).select(publicStudentFields).limit(15).lean();

    const ids = users.map(user => user._id);
    const relationships = await FriendRequest.find({
      $or: [
        { requester: req.user.id, recipient: { $in: ids } },
        { recipient: req.user.id, requester: { $in: ids } }
      ]
    }).select("requester recipient status").lean();

    const results = users.map(user => {
      const relationship = relationships.find(r =>
        (String(r.requester) === req.user.id && String(r.recipient) === String(user._id)) ||
        (String(r.recipient) === req.user.id && String(r.requester) === String(user._id))
      );
      let friendshipStatus = "none";
      if (relationship?.status === "accepted") friendshipStatus = "friends";
      else if (relationship?.status === "pending")
        friendshipStatus = String(relationship.requester) === req.user.id ? "request_sent" : "request_received";
      return { ...user, friendshipStatus };
    });
    res.json(results);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Student search failed." });
  }
});

router.post("/requests/:userId", async (req, res) => {
  try {
    const { userId } = req.params;
    if (!mongoose.isValidObjectId(userId))
      return res.status(400).json({ message: "Invalid student account." });
    if (userId === req.user.id)
      return res.status(400).json({ message: "You cannot add yourself." });

    const recipient = await User.findOne({ _id: userId, role: "student" }).select("fullName");
    if (!recipient) return res.status(404).json({ message: "Student account not found." });

    const existing = await FriendRequest.findOne({
      $or: [
        { requester: req.user.id, recipient: userId },
        { requester: userId, recipient: req.user.id }
      ]
    });
    if (existing) {
      if (existing.status === "accepted")
        return res.status(409).json({ message: "You are already friends." });
      if (existing.status === "pending")
        return res.status(409).json({ message: "A friend request already exists." });
      await existing.deleteOne();
    }

    const request = await FriendRequest.create({ requester: req.user.id, recipient: userId });
    await Notification.create({
      userId: userId,
      message: "You received a new friend request."
    });
    res.status(201).json({ message: "Friend request sent.", requestId: request._id });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: "A friend request already exists." });
    console.error(error);
    res.status(500).json({ message: "Could not send friend request." });
  }
});

router.patch("/requests/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const { action } = req.body;
    if (!mongoose.isValidObjectId(requestId))
      return res.status(400).json({ message: "Invalid friend request." });
    if (!["accept", "decline"].includes(action))
      return res.status(400).json({ message: "Choose accept or decline." });

    const request = await FriendRequest.findOne({
      _id: requestId, recipient: req.user.id, status: "pending"
    });
    if (!request) return res.status(404).json({ message: "Friend request not found." });

    if (action === "accept") {
      request.status = "accepted";
      await request.save();
      await Notification.create({
        userId: request.requester,
        message: "Your friend request was accepted."
      });
      return res.json({ message: "Friend request accepted." });
    }

    await request.deleteOne();
    res.json({ message: "Friend request declined." });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not update friend request." });
  }
});

router.delete("/:friendId", async (req, res) => {
  try {
    const { friendId } = req.params;
    if (!mongoose.isValidObjectId(friendId))
      return res.status(400).json({ message: "Invalid student account." });
    const result = await FriendRequest.findOneAndDelete({
      status: "accepted",
      $or: [
        { requester: req.user.id, recipient: friendId },
        { requester: friendId, recipient: req.user.id }
      ]
    });
    if (!result) return res.status(404).json({ message: "Friend not found." });
    res.json({ message: "Friend removed." });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not remove friend." });
  }
});

module.exports = router;
