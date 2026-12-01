const router = require("express").Router();
const mongoose = require("mongoose");
const Message = require("../models/Message");
const User = require("../models/User");
const FriendRequest = require("../models/FriendRequest");
const Notification = require("../models/Notification");
const { requireAuth, requireRole } = require("../middleware/auth");

router.use(requireAuth, requireRole("student"));

async function areFriends(userId, friendId) {
  if (!mongoose.isValidObjectId(friendId) || String(userId) === String(friendId)) return false;
  return !!(await FriendRequest.exists({
    status: "accepted",
    $or: [
      { requester: userId, recipient: friendId },
      { requester: friendId, recipient: userId }
    ]
  }));
}

router.get("/unread-count", async (req, res) => {
  try {
    const count = await Message.countDocuments({ recipientId: req.user.id, readAt: null });
    res.json({ count });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not load unread message count." });
  }
});

router.get("/threads", async (req, res) => {
  try {
    const links = await FriendRequest.find({
      status: "accepted",
      $or: [{ requester: req.user.id }, { recipient: req.user.id }]
    }).populate("requester", "fullName profilePicture program")
      .populate("recipient", "fullName profilePicture program");
    const threads = await Promise.all(links.map(async link => {
      const friend = String(link.requester._id) === req.user.id ? link.recipient : link.requester;
      const [lastMessage, unreadCount] = await Promise.all([
        Message.findOne({
          $or: [
            { senderId: req.user.id, recipientId: friend._id },
            { senderId: friend._id, recipientId: req.user.id }
          ]
        }).sort({ createdAt: -1 }).lean(),
        Message.countDocuments({ senderId: friend._id, recipientId: req.user.id, readAt: null })
      ]);
      return {
        friend: { _id: friend._id, fullName: friend.fullName, profilePicture: friend.profilePicture, program: friend.program },
        lastMessage,
        unreadCount
      };
    }));
    threads.sort((a, b) => new Date(b.lastMessage?.createdAt || 0) - new Date(a.lastMessage?.createdAt || 0));
    res.json(threads);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not load conversations." });
  }
});

router.get("/:friendId", async (req, res) => {
  try {
    if (!(await areFriends(req.user.id, req.params.friendId)))
      return res.status(403).json({ message: "You can only message accepted friends." });
    const friend = await User.findById(req.params.friendId).select("fullName profilePicture program");
    const messages = await Message.find({
      $or: [
        { senderId: req.user.id, recipientId: req.params.friendId },
        { senderId: req.params.friendId, recipientId: req.user.id }
      ]
    }).sort({ createdAt: -1 }).limit(100).lean();
    await Message.updateMany(
      { senderId: req.params.friendId, recipientId: req.user.id, readAt: null },
      { $set: { readAt: new Date() } }
    );
    res.json({ friend, messages: messages.reverse() });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not load messages." });
  }
});

router.post("/:friendId", async (req, res) => {
  try {
    if (!(await areFriends(req.user.id, req.params.friendId)))
      return res.status(403).json({ message: "You can only message accepted friends." });
    const content = String(req.body.content || "").trim();
    if (!content) return res.status(400).json({ message: "Write a message first." });
    if (content.length > 2000)
      return res.status(400).json({ message: "Messages must be 2,000 characters or fewer." });
    const [sender, recipient] = await Promise.all([
      User.findById(req.user.id).select("fullName"),
      User.findById(req.params.friendId).select("_id")
    ]);
    if (!recipient) return res.status(404).json({ message: "Friend account not found." });
    const message = await Message.create({
      senderId: req.user.id, recipientId: req.params.friendId, content
    });
    await Notification.create({
      userId: recipient._id,
      message: "New message from " + sender.fullName + "."
    });
    const result = await Message.findById(message._id).populate("senderId", "fullName").lean();
    res.status(201).json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Could not send message." });
  }
});

module.exports = router;
