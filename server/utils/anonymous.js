// 커뮤니티 익명 표시. 글·댓글 작성자는 "익명 N"으로만 내려주고 닉네임·사진·학과·사용자 id는 응답에 싣지 않는다.
//  - 번호는 글마다 따로 정한다. 같은 사람도 글이 바뀌면 번호가 달라져서, 번호로 그 사람의 다른 글을 묶을 수 없다.
//  - 한 글 안에서는 글쓴이와 댓글 단 사람마다 번호가 하나로 고정되고 서로 겹치지 않는다.
//  - 서버 비밀키로 계산하므로 사용자 id를 알아도 번호를 맞혀 볼 수 없다.
//  - 등록된 기기가 아닌 곳에서 쓴 댓글(unnumbered)은 번호 없이 "익명"이다. 번호를 붙이면 훔친 계정으로
//    댓글을 달아 보고 글쓴이와 번호가 같은지 비교해서 내 글인지 알아낼 수 있다 (utils/trustedDevice.js).
const crypto = require("crypto");
const Comment = require("../models/Comment");
const Post = require("../models/Post");

const NUMBER_RANGE = 99;
// 커뮤니티에 글·댓글을 쓴 사람이 보낸 알림. 받는 사람에게도 실명 대신 그 글의 익명 번호로 보여준다.
const NUMBERED_NOTIFICATIONS = ["comment", "reply", "accepted", "study_recruit"];
// 누르기만 한 사람은 번호가 없으므로 "익명"으로만 보여준다.
const UNNAMED_NOTIFICATIONS = ["like", "dislike", "scrap"];
// 모집글 참여: 스터디·공모전은 모집한 사람이 연락해야 해서 닉네임을 그대로 알려주고,
// 익명 채팅방이 따로 있는 공강모임은 "익명"으로 보여준다.
const JOIN_NOTIFICATIONS = ["join", "leave"];
const UNNUMBERED = "익명";

// 받는 사람의 글·댓글에 온 알림(피드 알림 제외). 알림 내용만 봐도 어떤 익명 글이 내 글인지 알 수 있으므로
// 지문·얼굴 인증을 한 뒤에만 내려준다 (routes/notifications.js).
const ABOUT_MY_COMMUNITY = {
  type: { $in: ["comment", "reply", "accepted", ...UNNAMED_NOTIFICATIONS, ...JOIN_NOTIFICATIONS] },
  feed: null,
};
// 커뮤니티 때문에 온 모든 알림. 관심 분야 모집글(study_recruit)은 글쓴이에게만 오지 않아서 빠진 것으로 떠볼 수 있다.
const FROM_COMMUNITY = { type: { $in: [...ABOUT_MY_COMMUNITY.type.$in, "study_recruit"] }, feed: null };
const isFromCommunity = (n) => !n.feed && FROM_COMMUNITY.type.$in.includes(n.type);

let cachedKey;
const numberKey = () => {
  cachedKey ??= Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "bigding-anonymous", "number-v1", 32));
  return cachedKey;
};
const idOf = (ref) => String(ref?._id || ref);

// 1~99. 글쓴이는 항상 이 값을 쓰므로 목록에서는 댓글을 읽지 않고도 상세와 같은 번호가 나온다.
const startNumber = (postId, userId) =>
  (crypto.createHmac("sha256", numberKey()).update(`${postId}:${userId}`).digest().readUInt32BE(0) % NUMBER_RANGE) + 1;

const nicknameOf = (number) => `익명 ${number}`;

// 글쓴이 → 댓글 단 순서대로 번호를 정한다. 겹치면 다음 빈 번호, 99명이 넘으면 100번부터 이어 간다.
// 댓글은 소프트 삭제라 순서가 바뀌지 않으므로 한 번 정해진 번호는 그대로 유지된다.
const assignNumbers = (postId, authorId, commenterIds) => {
  const numbers = new Map();
  const taken = new Set();
  for (const id of [authorId, ...commenterIds].map(String)) {
    if (numbers.has(id)) continue;
    let n = startNumber(postId, id);
    if (taken.size >= NUMBER_RANGE) n = taken.size + 1;
    else while (taken.has(n)) n = (n % NUMBER_RANGE) + 1;
    numbers.set(id, n);
    taken.add(n);
  }
  return numbers;
};

// posts: [{ _id, author }] → (postId, userId) => "익명 N"
const loadNicknames = async (posts) => {
  const comments = await Comment.find({ post: { $in: posts.map((p) => p._id) }, unnumbered: { $ne: true } })
    .select("post author")
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const commenters = new Map(posts.map((p) => [String(p._id), []]));
  comments.forEach((c) => commenters.get(String(c.post))?.push(c.author));
  const numbers = new Map(
    posts.map((p) => [String(p._id), assignNumbers(p._id, idOf(p.author), commenters.get(String(p._id)))])
  );
  return (postId, userId) =>
    nicknameOf(numbers.get(idOf(postId))?.get(idOf(userId)) ?? startNumber(idOf(postId), idOf(userId)));
};

// nickname: loadNicknames의 결과
const commentNickname = (nickname, comment) => (comment.unnumbered ? UNNUMBERED : nickname(comment.post, comment.author));

const postAuthor = (post) => ({ nickname: nicknameOf(startNumber(post._id, idOf(post.author))) });

// 알림들의 보낸 사람 이름: Map<알림 id, "익명 N" 또는 "익명">. 익명 대상이 아닌 알림(팔로우·피드 댓글 등)은 들어 있지 않다.
const anonymousSenders = async (notifications) => {
  const targets = notifications.filter(
    (n) => !n.feed && [...NUMBERED_NOTIFICATIONS, ...UNNAMED_NOTIFICATIONS, ...JOIN_NOTIFICATIONS].includes(n.type)
  );
  if (!targets.length) return new Map();
  const postIds = [...new Set(targets.filter((n) => n.post).map((n) => idOf(n.post)))];
  const [posts, unnumbered] = await Promise.all([
    Post.find({ _id: { $in: postIds } }).select("author board").lean(),
    Comment.distinct("_id", { _id: { $in: targets.filter((n) => n.comment).map((n) => n.comment) }, unnumbered: true }),
  ]);
  const nickname = await loadNicknames(posts);
  const hidden = new Set(unnumbered.map(String));
  const boards = new Map(posts.map((p) => [String(p._id), p.board]));
  const names = new Map();
  for (const n of targets) {
    const board = n.post && boards.get(idOf(n.post));
    if (JOIN_NOTIFICATIONS.includes(n.type) && board && board !== "meeting") continue;
    // 채택 알림의 comment는 받는 사람의 댓글이고, 보낸 사람은 항상 번호가 있는 글쓴이다
    const numbered = board && NUMBERED_NOTIFICATIONS.includes(n.type) && (n.type === "accepted" || !hidden.has(String(n.comment)));
    names.set(String(n._id), numbered ? nickname(n.post, n.sender) : UNNUMBERED);
  }
  return names;
};

module.exports = {
  ABOUT_MY_COMMUNITY, FROM_COMMUNITY, isFromCommunity,
  assignNumbers, loadNicknames, commentNickname, postAuthor, anonymousSenders,
};
