const express = require("express");
const router = express.Router();
const Notification = require("../models/Notification");
const auth = require("../middleware/authMiddleware");
const { getViewerContext } = require("../utils/access");
const { wantsPage, parseLimit, decodeCursor, pageBy } = require("../utils/pagination");
const { AUTHOR_FIELDS, toAuthor } = require("../utils/serializers");
const { ABOUT_MY_COMMUNITY, FROM_COMMUNITY, anonymousSenders } = require("../utils/anonymous");
const { hasActivityToken } = require("../utils/activityToken");
const { isTrustedDevice } = require("../utils/trustedDevice");
const { handleError, isId } = require("../utils/validate");

// 내 커뮤니티 글·댓글에 온 알림은 지문·얼굴 인증을 한 뒤에만 보인다 (잠겨 있으면 개수만 알려준다).
// 등록된 기기가 아니면 개수도 알려주지 않는다. 다른 계정으로 댓글을 달아 보고 개수가 느는지로 내 글인지 알 수 있다.
const visibleTo = async (req) => {
  if (hasActivityToken(req)) return {};
  return { $nor: [(await isTrustedDevice(req)) ? ABOUT_MY_COMMUNITY : FROM_COMMUNITY] };
};

// 커뮤니티 글·댓글에서 온 알림은 보낸 사람을 "익명 N"으로만 내려준다 (anonymous: Map<알림 id, 이름>)
// 관리자 제재 알림은 잠겨 있어도 보여주되, 어느 글 때문인지(post)는 뺀다.
const toItem = (n, anonymous, unlocked) => ({
  id: String(n._id),
  type: n.type,
  actor: anonymous.has(String(n._id)) ? { nickname: anonymous.get(String(n._id)) } : toAuthor(n.sender),
  actorCount: n.actorCount || 1,
  post: n.post && (unlocked || !n.type.startsWith("admin")) ? { id: String(n.post._id), title: n.post.title, board: n.post.board } : null,
  tag: n.tag || null,
  feedId: n.feed ? String(n.feed) : null,
  commentId: n.comment ? String(n.comment) : null,
  commentContent: n.commentContent || null,
  message: n.message || null,
  until: n.until || null,
  isRead: !!n.read,
  createdAt: n.createdAt,
});

// GET /api/notifications — 기존 클라이언트는 최근 50개 배열,
// cursor/limit를 보내면 { items, nextCursor, locked } (차단한 사용자가 보낸 알림 제외. 익명인 커뮤니티 알림은 가리지 않는다)
// locked: 인증 전이라 뺀 커뮤니티 알림이 있을 수 있으면 { unread: 안 읽은 개수 }, 인증했으면 null.
// 등록된 기기가 아니면 unread도 null이다
router.get("/", auth, async (req, res) => {
  try {
    const unlocked = hasActivityToken(req);
    const visible = await visibleTo(req);
    if (wantsPage(req.query)) {
      const { excluded } = await getViewerContext(req.user.id);
      const { docs, nextCursor } = await pageBy({
        model: Notification,
        filter: {
          recipient: req.user.id,
          ...visible,
          ...(excluded.length ? { $or: [{ sender: { $nin: excluded } }, { post: { $ne: null } }] } : {}),
        },
        cursor: decodeCursor(req.query.cursor),
        limit: parseLimit(req.query.limit),
        build: (q) => q.populate("sender", AUTHOR_FIELDS).populate("post", "title board").lean(),
      });
      const anonymous = await anonymousSenders(docs);
      const locked = unlocked ? null : {
        unread: (await isTrustedDevice(req))
          ? await Notification.countDocuments({ recipient: req.user.id, read: false, ...ABOUT_MY_COMMUNITY })
          : null,
      };
      return res.json({ items: docs.map((n) => toItem(n, anonymous, unlocked)), nextCursor, locked });
    }

    const notifications = await Notification.find({ recipient: req.user.id, ...visible })
      .populate("sender", "nickname avatar studentId")
      .populate("post", "title board")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    const anonymous = await anonymousSenders(notifications);
    res.json(notifications.map((n) => ({
      ...n,
      ...(anonymous.has(String(n._id)) ? { sender: { nickname: anonymous.get(String(n._id)) }, actors: [] } : {}),
      ...(!unlocked && n.type.startsWith("admin") ? { post: null } : {}),
    })));
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/unread-count", auth, async (req, res) => {
  try {
    const count = await Notification.countDocuments({
      recipient: req.user.id,
      read: false,
      ...((await isTrustedDevice(req)) ? {} : { $nor: [FROM_COMMUNITY] }),
    });
    res.json({ count });
  } catch (err) {
    handleError(res, err);
  }
});

// 잠겨 있어 보지 못한 커뮤니티 알림은 읽음 처리하지 않는다
router.patch("/read-all", auth, async (req, res) => {
  try {
    await Notification.updateMany({ recipient: req.user.id, read: false, ...(await visibleTo(req)) }, { read: true });
    res.json({ message: "읽음 처리되었습니다." });
  } catch (err) {
    handleError(res, err);
  }
});

// PATCH /api/notifications/:id/read — 하나 읽음 처리
router.patch("/:id/read", auth, async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: "알림을 찾을 수 없습니다." });
    const result = await Notification.updateOne({ _id: req.params.id, recipient: req.user.id }, { read: true });
    if (result.matchedCount === 0) return res.status(404).json({ message: "알림을 찾을 수 없습니다." });
    res.json({ message: "읽음 처리되었습니다." });
  } catch (err) {
    handleError(res, err);
  }
});

module.exports = router;
