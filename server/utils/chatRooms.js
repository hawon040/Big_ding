// 채팅방·메시지를 보는 사람에게 맞춰 내려준다.
//  - 친구끼리 만든 단체방: 닉네임·사진 그대로
//  - 공강모임 채팅방(post가 있는 방): 커뮤니티가 익명이므로 멤버를 "익명 N"으로만 보여준다.
//    번호는 방마다 무작위로 정해 저장하므로(GroupChat.aliases) 모집글에 보이는 익명 번호와 이어지지 않는다.
//    방장은 모집글을 쓴 사람이라 누가 방장인지도 알려주지 않는다. 내 계정에 들어온 사람이 보더라도
//    내가 글쓴이인지 참여자인지 구분할 수 없어야 한다.
const crypto = require("crypto");
const GroupChat = require("../models/GroupChat");
const Post = require("../models/Post");
const { sameId } = require("./access");

const USER_FIELDS = "nickname avatar studentId";
const ROOM_USERS = [
  { path: "host", select: USER_FIELDS },
  { path: "members", select: USER_FIELDS },
];
const NUMBER_RANGE = 99;

const isAnonymousRoom = (room) => !!room.post;
const memberIds = (room) => room.members.map((m) => String(m._id || m));

const pickNumber = (used) => {
  const range = Math.max(NUMBER_RANGE, used.size * 2);
  let n;
  do n = crypto.randomInt(1, range + 1);
  while (used.has(n));
  return n;
};

// 방 안의 익명 번호: Map<사용자 id, 번호>. 번호가 없는 사람은 정해서 저장한다.
// 두 요청이 동시에 정하더라도 사람·번호가 겹치면 저장되지 않으므로 다시 읽어서 맞춘다.
const loadAliases = async (roomId, userIds) => {
  for (;;) {
    const room = await GroupChat.findById(roomId).select("aliases").lean();
    const numbers = new Map((room?.aliases || []).map((a) => [String(a.user), a.number]));
    const missing = [...new Set(userIds.map(String))].filter((id) => !numbers.has(id));
    if (!room || !missing.length) return numbers;
    const used = new Set(numbers.values());
    for (const user of missing) {
      const number = pickNumber(used);
      used.add(number);
      await GroupChat.updateOne(
        { _id: roomId, "aliases.user": { $ne: user }, "aliases.number": { $ne: number } },
        { $push: { aliases: { user, number } } },
        { timestamps: false }
      );
    }
  }
};

const nicknameOf = (numbers, userId) => (numbers.has(String(userId)) ? `익명 ${numbers.get(String(userId))}` : "익명");
// 내 말풍선을 구분할 수 있게 나만 실제 id로 둔다
const anonymousUser = (numbers, userId, viewerId) => ({
  _id: sameId(userId, viewerId) ? String(userId) : `anon-${numbers.get(String(userId)) ?? 0}`,
  nickname: nicknameOf(numbers, userId),
});

// 안내 메시지("OO님이 채팅방을 나갔습니다")는 닉네임이 들어간 채로 저장되어 있어서 내려줄 때 바꾼다
const hideNames = (text, nickname) =>
  /님을 초대했습니다$/.test(text) ? `${nickname}님이 친구를 초대했습니다` : text.replace(/^.*?님이 (?=채팅방)/, `${nickname}님이 `);

// 채팅방 → (보는 사람 id) => 응답
const presentRoom = async (room) => {
  if (!isAnonymousRoom(room)) {
    if (!room.populated("members")) await room.populate(ROOM_USERS);
    const json = room.toObject();
    return () => json;
  }
  const ids = memberIds(room);
  const [numbers, post] = await Promise.all([
    loadAliases(room._id, ids),
    Post.findById(room.post).select("title board").lean(),
  ]);
  // 들어온 순서대로 두면 맨 앞이 방장이라, 번호순으로 섞는다
  const sorted = [...ids].sort((a, b) => numbers.get(a) - numbers.get(b));
  return (viewerId) => ({
    _id: String(room._id),
    isAnonymous: true,
    post,
    name: room.name,
    avatar: room.avatar,
    members: sorted.map((id) => anonymousUser(numbers, id, viewerId)),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  });
};

// 메시지 배열 → (보는 사람 id) => 응답 배열
const presentMessages = async (room, messages) => {
  if (!isAnonymousRoom(room)) {
    await Promise.all(messages.map((m) => m.populate("sender", USER_FIELDS)));
    const json = messages.map((m) => m.toObject());
    return () => json;
  }
  const numbers = await loadAliases(room._id, messages.map((m) => m.sender));
  return (viewerId) =>
    messages.map((m) => ({
      ...m.toObject(),
      sender: anonymousUser(numbers, m.sender, viewerId),
      content: m.type === "system" ? hideNames(m.content, nicknameOf(numbers, m.sender)) : m.content,
    }));
};

module.exports = { USER_FIELDS, ROOM_USERS, isAnonymousRoom, memberIds, presentRoom, presentMessages };
