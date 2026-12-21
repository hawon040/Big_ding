const express = require("express");
const router = express.Router();
const GroupChat = require("../models/GroupChat");
const GroupMessage = require("../models/GroupMessage");
const Message = require("../models/Message");
const Post = require("../models/Post");
const User = require("../models/User");
const auth = require("../middleware/authMiddleware");
const upload = require("../middleware/upload");
const { uploadImage } = require("../config/cloudinary");
const { filterProfanity } = require("../middleware/profanityFilter");
const { emitToUser } = require("../socket/chatSocket");
const { hasActivityToken } = require("../utils/activityToken");
const { isTrustedDevice, requireTrustedDevice } = require("../utils/trustedDevice");
const { handleError } = require("../utils/validate");
const { USER_FIELDS, ROOM_USERS, isAnonymousRoom, memberIds, presentRoom, presentMessages } = require("../utils/chatRooms");

// 공강모임(익명) 방은 등록된 기기에서만 들어갈 수 있다. 다른 계정으로 참여해 보고 훔친 계정의 목록에 방이
// 새로 생기는지로 모집글을 쓴 사람인지 알 수 있기 때문이다 (utils/trustedDevice.js).
const isMember = async (groupChat, req) =>
  groupChat.members.some((id) => id.toString() === req.user.id) &&
  (!isAnonymousRoom(groupChat) || (await isTrustedDevice(req)));

// 멤버마다 보이는 이름이 다를 수 있어서(utils/chatRooms.js) 받는 사람별로 만들어 보낸다. except: 보내지 않을 사람
const emitToMembers = (groupChat, ids, event, view, except) =>
  ids.filter((id) => id !== String(except))
    .forEach((id) => emitToUser(id, event, view(id), { trustedOnly: isAnonymousRoom(groupChat) }));
const emitMessage = async (groupChat, message, event, except, ids = memberIds(groupChat)) => {
  const view = await presentMessages(groupChat, [message]);
  emitToMembers(groupChat, ids, event, (id) => view(id)[0], except);
  return (id) => view(id)[0];
};

// GET /api/group-chats - 내가 멤버로 속한 모임 채팅방 목록
router.get("/", auth, async (req, res) => {
  try {
    const trusted = await isTrustedDevice(req);
    const groupChats = (await GroupChat.find({ members: req.user.id }).sort({ updatedAt: -1 }))
      // 공강모임 방에 나 혼자면 아직 참여자가 없는 내 모집글이라는 뜻이므로, 참여자가 생길 때까지 보이지 않는다
      .filter((gc) => !isAnonymousRoom(gc) || (trusted && gc.members.length > 1));
    await GroupChat.populate(groupChats.filter((gc) => !isAnonymousRoom(gc)), ROOM_USERS);

    res.json(
      await Promise.all(
        groupChats.map(async (gc) => {
          const lastMessage = await GroupMessage.findOne({ groupChat: gc._id }).sort({ createdAt: -1 });
          const [room, messages] = await Promise.all([presentRoom(gc), presentMessages(gc, lastMessage ? [lastMessage] : [])]);
          return { ...room(req.user.id), lastMessage: messages(req.user.id)[0] ?? null };
        })
      )
    );
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// GET /api/group-chats/relations - 나와 팔로우 관계가 있는 사람들의 팔로잉/팔로워 여부
router.get("/relations", auth, async (req, res) => {
  try {
    const me = await User.findById(req.user.id).select("following");
    const myFollowingIds = new Set(me.following.map((id) => id.toString()));
    const followers = await User.find({ following: req.user.id }).select("_id");
    const followerIds = new Set(followers.map((u) => u._id.toString()));

    const allIds = new Set([...myFollowingIds, ...followerIds]);
    res.json(
      [...allIds].map((id) => ({
        _id: id,
        isFollowing: myFollowingIds.has(id),
        isFollower: followerIds.has(id),
      }))
    );
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// POST /api/group-chats - 친구끼리 직접 만드는 단체 채팅방 (공강모임과 무관)
router.post("/", auth, async (req, res) => {
  try {
    const { memberIds: invitees, name } = req.body;
    if (!Array.isArray(invitees) || invitees.length === 0) {
      return res.status(400).json({ message: "함께할 친구를 선택해주세요." });
    }

    // 친구 기능은 폐기되고 팔로우/팔로잉으로 대체되었다. 서로 팔로우(맞팔로우)
    // 관계인 사람만 단체채팅에 초대할 수 있게 한다.
    const me = await User.findById(req.user.id).select("following");
    const myFollowingIds = new Set(me.following.map((id) => id.toString()));
    const invitedUsers = await User.find({ _id: { $in: invitees } }).select("following");
    const invalidInvite = invitedUsers.some((u) => {
      const theyFollowMe = u.following.some((id) => id.toString() === req.user.id);
      const iFollowThem = myFollowingIds.has(u._id.toString());
      return !(theyFollowMe && iFollowThem);
    });
    if (invalidInvite || invitedUsers.length !== invitees.length) {
      return res.status(400).json({ message: "서로 팔로우하는 사이만 초대할 수 있습니다." });
    }

    const members = Array.from(new Set([req.user.id, ...invitees]));

    // 나를 포함해서 최종 인원이 2명이면 사실상 1:1 채팅이다. 1:1 채팅은 별도의
    // 방 문서 없이 Message 컬렉션의 from/to만으로 존재하므로, 그룹채팅방을 새로
    // 만들지 않고 상대방 정보만 돌려준다. 프론트에서는 이 응답을 보고 그 친구와의
    // 기존 1:1 채팅 화면으로 바로 연결해주면 된다.
    if (members.length === 2) {
      const friendId = members.find((id) => id !== req.user.id);
      const friend = await User.findById(friendId).select(USER_FIELDS);
      return res.status(200).json({ isDirect: true, friend });
    }

    const groupChat = await GroupChat.create({
      host: req.user.id,
      members,
      name: name?.trim() || undefined,
    });
    // 초대된 친구들에게 실시간으로 알려서 채팅 목록에 바로 뜨게 한다.
    const view = await presentRoom(groupChat);
    emitToMembers(groupChat, members, "group_chat_created", view, req.user.id);

    res.status(201).json(view(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// GET /api/group-chats/by-post/:postId - 특정 모임 게시물의 채팅방 조회 (멤버만)
router.get("/by-post/:postId", auth, async (req, res) => {
  try {
    await requireTrustedDevice(req);
    let groupChat = await GroupChat.findOne({ post: req.params.postId });

    // 이 기능이 추가되기 전에 만들어진 모임 게시물은 채팅방이 없을 수 있으므로,
    // 방장 또는 참여자가 처음 채팅방을 열 때 그 자리에서 만들어준다.
    if (!groupChat) {
      const post = await Post.findById(req.params.postId);
      if (!post || post.board !== "meeting") {
        return res.status(404).json({ message: "모임 게시물을 찾을 수 없습니다." });
      }
      const isHostOrParticipant =
        post.author.toString() === req.user.id ||
        post.participants.some((id) => id.toString() === req.user.id);
      if (!isHostOrParticipant) {
        return res.status(403).json({ message: "모임 참여자만 채팅방을 열 수 있습니다." });
      }
      groupChat = await GroupChat.create({
        post: post._id,
        host: post.author,
        members: [post.author, ...post.participants.filter((id) => id.toString() !== post.author.toString())],
      });
    }

    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 볼 수 있습니다." });
    }

    res.json((await presentRoom(groupChat))(req.user.id));
  } catch (err) {
    handleError(res, err);
  }
});

// GET /api/group-chats/:id/messages - 채팅방 메시지 내역 (멤버만)
router.get("/:id/messages", auth, async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 볼 수 있습니다." });
    }
    const messages = await GroupMessage.find({ groupChat: groupChat._id }).sort({ createdAt: 1 });
    res.json((await presentMessages(groupChat, messages))(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// POST /api/group-chats/:id/messages - 채팅방에 메시지 보내기 (멤버만)
router.post("/:id/messages", auth, upload.single("image"), async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 메시지를 보낼 수 있습니다." });
    }

    const { content } = req.body;
    const image = req.file ? (await uploadImage(req.file.buffer, "group-chat")).secure_url : undefined;
    if (!content && !image) {
      return res.status(400).json({ message: "내용 또는 이미지를 입력해주세요." });
    }

    const message = await GroupMessage.create({
      groupChat: groupChat._id,
      sender: req.user.id,
      content: content ? filterProfanity(content) : "",
      image,
    });

    const view = await emitMessage(groupChat, message, "receive_group_message", req.user.id);
    res.status(201).json(view(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// PATCH /api/group-chats/messages/:messageId/like - 메시지 하트 반응 토글 (1:1 채팅과 동일)
router.patch("/messages/:messageId/like", auth, async (req, res) => {
  try {
    const message = await GroupMessage.findById(req.params.messageId);
    if (!message) return res.status(404).json({ message: "메시지를 찾을 수 없습니다." });

    const groupChat = await GroupChat.findById(message.groupChat);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 반응할 수 있습니다." });
    }

    message.liked = !message.liked;
    await message.save();

    const view = await emitMessage(groupChat, message, "group_message_liked", req.user.id);
    res.json(view(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// 변경된 채팅방 정보를 나 자신을 뺀 나머지 멤버들에게 실시간으로 알리고(설정창이 열려있으면 바로 반영), 내가 볼 응답을 돌려준다.
const announceRoom = async (groupChat, userId) => {
  const view = await presentRoom(groupChat);
  emitToMembers(groupChat, memberIds(groupChat), "group_chat_updated", view, userId);
  return view;
};

// POST /api/group-chats/:id/invite - 채팅방에 친구 초대 (기존 멤버만 가능)
router.post("/:id/invite", auth, async (req, res) => {
  try {
    const { memberIds: invitees } = req.body;
    if (!Array.isArray(invitees) || invitees.length === 0) {
      return res.status(400).json({ message: "초대할 친구를 선택해주세요." });
    }

    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 친구를 초대할 수 있습니다." });
    }
    // 익명 방에서 초대를 받으면 "이미 있는 친구"라는 응답으로 누가 있는지 알아낼 수 있다
    if (isAnonymousRoom(groupChat)) {
      return res.status(400).json({ message: "공강모임 채팅방은 모집글에서 참여하기를 눌러야 들어올 수 있어요." });
    }

    const existingIds = new Set(groupChat.members.map((id) => id.toString()));
    const newIds = Array.from(new Set(invitees.filter((id) => !existingIds.has(id))));
    if (newIds.length === 0) {
      return res.status(400).json({ message: "이미 채팅방에 있는 친구입니다." });
    }

    // 친구 기능은 폐기되고 팔로우/팔로잉으로 대체되었다. 서로 팔로우(맞팔로우)
    // 관계인 사람만 단체채팅에 초대할 수 있게 한다(채팅방 생성 시와 동일한 규칙).
    const me = await User.findById(req.user.id).select("following");
    const myFollowingIds = new Set(me.following.map((id) => id.toString()));
    const invitedUsers = await User.find({ _id: { $in: newIds } }).select(`following ${USER_FIELDS}`);
    const invalidInvite = invitedUsers.some((u) => {
      const theyFollowMe = u.following.some((id) => id.toString() === req.user.id);
      const iFollowThem = myFollowingIds.has(u._id.toString());
      return !(theyFollowMe && iFollowThem);
    });
    if (invalidInvite || invitedUsers.length !== newIds.length) {
      return res.status(400).json({ message: "서로 팔로우하는 사이만 초대할 수 있습니다." });
    }

    groupChat.members.push(...newIds);
    await groupChat.save();

    // "OO님을 초대했습니다" 시스템 메시지를 남기고, 나를 뺀 기존 멤버들에게 실시간으로 보낸다.
    const inviteeNames = invitedUsers.map((u) => u.nickname).join(", ");
    const systemMessage = await GroupMessage.create({
      groupChat: groupChat._id,
      sender: req.user.id,
      content: `${inviteeNames}님을 초대했습니다`,
      type: "system",
    });
    await emitMessage(groupChat, systemMessage, "receive_group_message", req.user.id, [...existingIds]);

    // 기존 멤버에게는 채팅방 정보 갱신을, 새로 초대된 멤버에게는 새로 생긴 채팅방처럼 알려서
    // 각자의 채팅 목록에 바로 반영되게 한다.
    const view = await presentRoom(groupChat);
    emitToMembers(groupChat, [...existingIds], "group_chat_updated", view, req.user.id);
    emitToMembers(groupChat, newIds, "group_chat_created", view);

    res.json(view(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// 채팅방 설정 변경 안내: 나가기와 같은 방식으로 시스템 메시지를 남기고,
// 바꾼 사람을 포함한 모든 멤버에게 실시간으로 보낸다. makeText는 바꾼 사람 닉네임을 받아 문구를 만든다.
const announceChange = async (groupChat, userId, makeText) => {
  const changer = await User.findById(userId).select("nickname").lean();
  const systemMessage = await GroupMessage.create({
    groupChat: groupChat._id,
    sender: userId,
    content: makeText(changer?.nickname ?? "알 수 없음"),
    type: "system",
  });
  await emitMessage(groupChat, systemMessage, "receive_group_message");
};

// PATCH /api/group-chats/:id/name - 채팅방 이름 변경 (멤버만)
router.patch("/:id/name", auth, async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 이름을 바꿀 수 있습니다." });
    }

    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ message: "채팅방 이름을 입력해주세요." });
    }

    const nextName = name.trim().slice(0, 30);
    const renamed = nextName !== (groupChat.name || "");
    groupChat.name = nextName;
    await groupChat.save();

    if (renamed) {
      await announceChange(groupChat, req.user.id, (nick) => `${nick}님이 채팅방 이름을 '${nextName}'(으)로 변경했습니다`);
    }

    res.json((await announceRoom(groupChat, req.user.id))(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// PATCH /api/group-chats/:id/avatar - 채팅방 대표 사진 변경 (멤버만, multipart의 image 필드)
router.patch("/:id/avatar", auth, upload.single("image"), async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 대표 사진을 바꿀 수 있습니다." });
    }
    if (!req.file) {
      return res.status(400).json({ message: "이미지를 선택해주세요." });
    }

    const uploaded = await uploadImage(req.file.buffer, "group-chat-avatars");
    groupChat.avatar = uploaded.secure_url;
    await groupChat.save();

    await announceChange(groupChat, req.user.id, (nick) => `${nick}님이 채팅방 사진을 변경했습니다`);
    res.json((await announceRoom(groupChat, req.user.id))(req.user.id));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// GET /api/group-chats/:id/photos - 채팅방에 올라온 모든 사진 모아보기 (멤버만)
router.get("/:id/photos", auth, async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버만 볼 수 있습니다." });
    }

    const messages = await GroupMessage.find({ groupChat: groupChat._id, image: { $ne: null } })
      .sort({ createdAt: -1 })
      .select("image createdAt");

    res.json(messages.map((m) => ({ image: m.image, createdAt: m.createdAt })));
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// POST /api/group-chats/:id/leave - 채팅방 나가기 (멤버만)
router.post("/:id/leave", auth, async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    if (!(await isMember(groupChat, req))) {
      return res.status(403).json({ message: "채팅방 멤버가 아닙니다." });
    }

    const leavingUser = await User.findById(req.user.id).select(USER_FIELDS);
    groupChat.members = groupChat.members.filter((id) => id.toString() !== req.user.id);

    // 마지막 멤버가 나가면 채팅방과 대화 내역을 함께 정리한다.
    if (groupChat.members.length === 0) {
      await GroupMessage.deleteMany({ groupChat: groupChat._id });
      await groupChat.deleteOne();
      return res.json({ deleted: true });
    }

    // 방장이 나갔다면 남은 멤버 중 가장 먼저 들어온 사람에게 방장을 넘긴다.
    if (groupChat.host.toString() === req.user.id) {
      groupChat.host = groupChat.members[0];
    }

    await groupChat.save();

    // "OO님이 채팅방을 나갔습니다" 시스템 메시지를 남기고, 남은 멤버들에게 실시간으로 보낸다.
    const systemMessage = await GroupMessage.create({
      groupChat: groupChat._id,
      sender: req.user.id,
      content: `${leavingUser?.nickname ?? "알 수 없음"}님이 채팅방을 나갔습니다`,
      type: "system",
    });
    await emitMessage(groupChat, systemMessage, "receive_group_message", req.user.id);

    const view = await announceRoom(groupChat, req.user.id);
    res.json({ deleted: false, groupChat: view(req.user.id) });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

// DELETE /api/group-chats/:id - 채팅방 완전 삭제 (방장만 가능, 모든 멤버에게서 사라진다)
router.delete("/:id", auth, async (req, res) => {
  try {
    const groupChat = await GroupChat.findById(req.params.id);
    if (!groupChat) return res.status(404).json({ message: "채팅방을 찾을 수 없습니다." });
    // 공강모임 방장은 모집글을 쓴 사람이다. 방장인지 확인하기 전에 멤버라면 누구에게나 똑같이 본인 인증을 요구한다.
    if (isAnonymousRoom(groupChat)) {
      if (!(await isMember(groupChat, req))) return res.status(403).json({ message: "채팅방 멤버가 아닙니다." });
      if (!hasActivityToken(req)) return res.status(403).json({ message: "지문·얼굴로 본인 인증을 먼저 해주세요." });
    }
    if (groupChat.host.toString() !== req.user.id) {
      return res.status(403).json({ message: "방장만 채팅방을 삭제할 수 있습니다." });
    }

    const ids = memberIds(groupChat);
    await GroupMessage.deleteMany({ groupChat: groupChat._id });
    await groupChat.deleteOne();

    emitToMembers(groupChat, ids, "group_chat_deleted", () => ({ _id: groupChat._id.toString() }));
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ message: "서버 오류" });
  }
});

module.exports = router;