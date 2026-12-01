const router = require("express").Router();
const Petition = require("../models/Petition");
const PetitionStudent = require("../models/PetitionStudent");
const Approval = require("../models/Approval");
const Notification = require("../models/Notification");
const FriendRequest = require("../models/FriendRequest");
const User = require("../models/User");
const PetitionInvitation = require("../models/PetitionInvitation");
const mongoose = require("mongoose");
const { requireAuth, requireRole } = require("../middleware/auth");

router.use(requireAuth);

const fail = (res, e) => {
  if (e.name === "CastError") return res.status(404).json({ message: "Petition not found." });
  console.error(e);
  res.status(500).json({ message: "Server error." });
};

function participantMatchesUser(participant, user) {
  const studentId = String(participant.studentId || "").trim().toLowerCase();
  const userStudentId = String(user.studentId || "").trim().toLowerCase();
  if (studentId && userStudentId) return studentId === userStudentId;
  const studentEmail = String(participant.studentEmail || "").trim().toLowerCase();
  if (studentEmail) return studentEmail === user.email.toLowerCase();
  return String(participant.studentName || "").trim().toLowerCase() === user.fullName.trim().toLowerCase() &&
    String(participant.program || "").trim().toLowerCase() === String(user.program || "").trim().toLowerCase() &&
    (Number.parseInt(participant.yearLevel, 10) || "") === (Number.parseInt(user.yearLevel, 10) || "");
}

function participantFromUser(user, petitionId) {
  return {
    petitionId,
    userId: user._id,
    studentId: user.studentId || "",
    studentEmail: user.email,
    studentName: user.fullName,
    program: user.program,
    yearLevel: Number.parseInt(user.yearLevel, 10) || undefined
  };
}

// Student submits a petition
router.post("/", requireRole("student"), async (req, res) => {
  try {
    const { subjectCode, subjectName, semester, academicYear, reason, students = [], friendIds = [] } = req.body;
    if (!subjectCode || !subjectName || !semester || !academicYear || !reason)
      return res.status(400).json({ message: "Fill all required fields." });
    if (!Array.isArray(students) || !Array.isArray(friendIds))
      return res.status(400).json({ message: "Participants must be provided as lists." });
    const uniqueFriendIds = [...new Set(friendIds.map(String))];
    if (uniqueFriendIds.some(id => !mongoose.isValidObjectId(id) || id === req.user.id))
      return res.status(400).json({ message: "One or more selected friends are invalid." });
    if (uniqueFriendIds.length) {
      const accepted = await FriendRequest.find({ status: "accepted", $or: [
        { requester: req.user.id, recipient: { $in: uniqueFriendIds } },
        { recipient: req.user.id, requester: { $in: uniqueFriendIds } }
      ] });
      const acceptedIds = new Set(accepted.map(item =>
        String(item.requester) === req.user.id ? String(item.recipient) : String(item.requester)
      ));
      if (uniqueFriendIds.some(id => !acceptedIds.has(id)))
        return res.status(403).json({ message: "You can only invite students who are currently your friends." });
    }
    const requester = await User.findById(req.user.id).select("fullName email studentId program yearLevel");
    if (!requester) return res.status(404).json({ message: "Account not found." });
    const petition = await Petition.create({
      subjectCode, subjectName, semester, academicYear, reason, requestedBy: req.user.id
    });
    const valid = students.filter(s => s && s.studentName && !participantMatchesUser(s, requester));
    await PetitionStudent.insertMany([
      participantFromUser(requester, petition._id),
      ...valid.map(s => ({ ...s, petitionId: petition._id }))
    ]);
    if (uniqueFriendIds.length) {
      const invitees = await User.find({ _id: { $in: uniqueFriendIds }, role: "student" }).select("_id fullName email");
      await PetitionInvitation.insertMany(invitees.map(user => ({
        petitionId: petition._id, inviterId: req.user.id, inviteeId: user._id
      })));
      await Notification.insertMany(invitees.map(user => ({
        userId: user._id, petitionId: petition._id,
        message: requester.fullName + " invited you to join the petition for " + petition.subjectCode + ". Please accept or decline the invitation in Submit Petition."
      })));
    }
    res.status(201).json({ ...petition.toObject(), invitationsSent: uniqueFriendIds.length });
  } catch (e) { fail(res, e); }
});


 // Student views invitations addressed to them. Keep this route before "/:id".
router.get("/invitations/mine", requireRole("student"), async (req, res) => {
  try {
    const invitations = await PetitionInvitation.find({ inviteeId: req.user.id, status: "pending" })
      .populate("petitionId", "subjectCode subjectName semester academicYear requestedBy")
      .populate("inviterId", "fullName email")
      .sort({ createdAt: -1 });
    res.json(invitations.filter(item => item.petitionId && item.inviterId));
  } catch (e) { fail(res, e); }
});

router.patch("/invitations/:invitationId", requireRole("student"), async (req, res) => {
  try {
    const { action } = req.body;
    if (!["accept", "decline"].includes(action))
      return res.status(400).json({ message: "Choose accept or decline." });
    const invitation = await PetitionInvitation.findOne({
      _id: req.params.invitationId, inviteeId: req.user.id, status: "pending"
    }).populate("petitionId");
    if (!invitation || !invitation.petitionId)
      return res.status(404).json({ message: "Invitation not found or already answered." });

    if (action === "accept") {
      const user = await User.findById(req.user.id).select("fullName email studentId program yearLevel");
      await PetitionStudent.updateOne(
        { petitionId: invitation.petitionId._id, userId: user._id },
        { $setOnInsert: {
          petitionId: invitation.petitionId._id, userId: user._id,
          studentId: user.studentId || "", studentEmail: user.email,
          studentName: user.fullName, program: user.program,
          yearLevel: Number.parseInt(user.yearLevel, 10) || undefined
        } },
        { upsert: true }
      );
      invitation.status = "accepted";
      await invitation.save();
      await Notification.create({
        userId: invitation.inviterId, petitionId: invitation.petitionId._id,
        message: user.fullName + " accepted your invitation to join the petition for " + invitation.petitionId.subjectCode + "."
      });
      return res.json({ message: "You accepted the petition invitation. You are now listed as a participant." });
    }

    invitation.status = "declined";
    await invitation.save();
    const invitee = await User.findById(req.user.id).select("fullName");
    await Notification.create({
      userId: invitation.inviterId, petitionId: invitation.petitionId._id,
      message: invitee.fullName + " declined your invitation to join the petition for " + invitation.petitionId.subjectCode + "."
    });
    res.json({ message: "Invitation declined." });
  } catch (e) { fail(res, e); }
});

// Student sees their own petitions
router.get("/mine", requireRole("student"), async (req, res) => {
  try {
    res.json(await Petition.find({ requestedBy: req.user.id }).sort({ createdAt: -1 }));
  } catch (e) { fail(res, e); }
});

// Reviewer/admin sees the queue (optional ?status=Pending)
router.get("/", requireRole("reviewer", "admin"), async (req, res) => {
  try {
    const filter = req.query.status ? { status: req.query.status } : {};
    res.json(await Petition.find(filter).populate("requestedBy", "fullName email").sort({ updatedAt: -1 }));
  } catch (e) { fail(res, e); }
});

// One petition with its students and complete decision history
router.get("/:id", async (req, res) => {
  try {
    const petition = await Petition.findById(req.params.id).populate("requestedBy", "fullName email");
    if (!petition) return res.status(404).json({ message: "Petition not found." });
    if (req.user.role === "student" && String(petition.requestedBy._id) !== req.user.id)
      return res.status(403).json({ message: "Not allowed." });
    const students = await PetitionStudent.find({ petitionId: petition._id });
    const approvals = await Approval.find({ petitionId: petition._id })
      .populate("reviewerId", "fullName")
      .populate("adminId", "fullName")
      .sort({ decidedAt: 1 });
    res.json({ petition, students, approvals });
  } catch (e) { fail(res, e); }
});

// Student edits and resubmits a petition returned by a reviewer
router.patch("/:id/resubmit", requireRole("student"), async (req, res) => {
  try {
    const { subjectCode, subjectName, semester, academicYear, reason, students = [] } = req.body;
    if (![subjectCode, subjectName, semester, academicYear, reason]
      .every(value => typeof value === "string" && value.trim()))
      return res.status(400).json({ message: "Fill all required fields." });
    if (!Array.isArray(students))
      return res.status(400).json({ message: "Participants must be provided as a list." });

    const petition = await Petition.findById(req.params.id);
    if (!petition) return res.status(404).json({ message: "Petition not found." });
    if (String(petition.requestedBy) !== req.user.id)
      return res.status(403).json({ message: "Not allowed." });
    if (petition.status !== "Returned")
      return res.status(400).json({ message: "Only returned petitions can be edited and resubmitted." });

    const requester = await User.findById(req.user.id).select("fullName email studentId program yearLevel");
    if (!requester) return res.status(404).json({ message: "Account not found." });
    const validStudents = students.filter(s =>
      s && typeof s.studentName === "string" && s.studentName.trim() && !participantMatchesUser(s, requester)
    );
    await PetitionStudent.deleteMany({ petitionId: petition._id });
    await PetitionStudent.insertMany([
      participantFromUser(requester, petition._id),
      ...validStudents.map(s => ({ ...s, petitionId: petition._id }))
    ]);

    petition.subjectCode = subjectCode.trim();
    petition.subjectName = subjectName.trim();
    petition.semester = semester.trim();
    petition.academicYear = academicYear.trim();
    petition.reason = reason.trim();
    petition.status = "Pending";
    await petition.save();
    res.json(petition);
  } catch (e) { fail(res, e); }
});

// Reviewer records an initial review decision. Final approval is reserved for admins.
router.post("/:id/decision", requireRole("reviewer"), async (req, res) => {
  try {
    const { decision, comments } = req.body;
    if (!["Under Review", "Returned", "Endorsed", "Rejected"].includes(decision))
      return res.status(400).json({ message: "Invalid reviewer decision." });
    const petition = await Petition.findById(req.params.id);
    if (!petition) return res.status(404).json({ message: "Petition not found." });
    if (!["Pending", "Under Review", "Returned"].includes(petition.status))
      return res.status(400).json({ message: "This petition is no longer in the reviewer queue." });

    await Approval.create({
      petitionId: petition._id, reviewerId: req.user.id, stage: 1, decision, comments
    });
    petition.status = decision;
    await petition.save();
    await Notification.create({
      userId: petition.requestedBy,
      petitionId: petition._id,
      message: decision === "Endorsed"
        ? `Your petition for ${petition.subjectCode} was endorsed and sent to the admin for final approval.`
        : `Your petition for ${petition.subjectCode} is now: ${decision}.`
    });
    res.json(petition);
  } catch (e) { fail(res, e); }
});

module.exports = router;
