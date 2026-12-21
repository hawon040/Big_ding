const Comment = require("../models/Comment");
const { sameId } = require("./access");
const { loadNicknames, commentNickname } = require("./anonymous");
const { openBodyForView } = require("./postCrypto");

const DELETED_TEXT = "삭제된 댓글입니다.";

// ── 기존 클라이언트 호환 ──
// 예전에는 댓글이 Post.comments에 임베드되어 있었고, 기존 화면은 게시물 응답의
// comments 배열({_id, author, content, parentComment, createdAt})을 그대로 쓴다.
// 댓글 원본은 이제 Comment 컬렉션이므로, 기존 응답 형태로 다시 붙여서 내려준다.
const toLegacyComment = (c) => ({
  _id: c._id,
  author: c.author,
  content: c.isDeleted ? DELETED_TEXT : c.content,
  parentComment: c.parentId || null,
  isDeleted: !!c.isDeleted,
  isAccepted: !!c.isAccepted,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const groupByPost = (comments) => {
  const map = new Map();
  for (const c of comments) {
    const key = String(c.post);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(toLegacyComment(c));
  }
  return map;
};

// Post 문서를 평범한 객체로 바꾼다. 암호화된 본문은 풀어서 넣고 암호문은 뺀다.
const plainPost = (p) => {
  const { secureBody, ...obj } = typeof p.toObject === "function" ? p.toObject() : p;
  return obj.isSecure ? { ...obj, ...openBodyForView({ ...obj, secureBody }) } : obj;
};

// 관리자 화면용: 글·댓글 작성자를 실제 사용자로 보여준다. 글은 .select("+secureBody")로 불러온 것을 넘긴다.
// 일반 사용자에게 내려주는 응답에는 반드시 아래 anonymousPosts를 쓴다.
const withLegacyComments = async (postOrPosts) => {
  const list = Array.isArray(postOrPosts) ? postOrPosts : [postOrPosts];
  const comments = await Comment.find({ post: { $in: list.map((p) => p._id) } })
    .populate("author", "nickname avatar")
    .sort({ createdAt: 1 })
    .lean();
  const map = groupByPost(comments);
  const out = list.map((p) => ({ ...plainPost(p), comments: map.get(String(p._id)) || [] }));
  return Array.isArray(postOrPosts) ? out : out[0];
};

// 익명 처리한 댓글 배열: posts [{ _id, author }] → Map<글 id, 댓글[]>
const anonymousCommentsByPost = async (posts, nickname) => {
  const comments = await Comment.find({ post: { $in: posts.map((p) => p._id) } }).sort({ createdAt: 1 }).lean();
  return groupByPost(comments.map((c) => ({ ...c, author: { nickname: commentNickname(nickname, c) } })));
};

// 사용자 id 배열에서 나만 남기고 null로 바꾼다. 인원수와 내가 눌렀는지는 그대로 알 수 있다.
const maskIds = (ids, meId) => (ids || []).map((id) => (sameId(id, meId) ? id : null));

// 일반 사용자용: 글쓴이와 댓글 작성자를 "익명 N"으로 바꾸고, 좋아요·투표 등을 누른 사람도 가린다.
const anonymousPosts = async (postOrPosts, meId) => {
  const list = (Array.isArray(postOrPosts) ? postOrPosts : [postOrPosts]).map(plainPost);
  const nickname = await loadNicknames(list);
  const map = await anonymousCommentsByPost(list, nickname);
  const out = list.map((p) => ({
    ...p,
    author: { nickname: nickname(p._id, p.author) },
    comments: map.get(String(p._id)) || [],
    likes: maskIds(p.likes, meId),
    dislikes: maskIds(p.dislikes, meId),
    scraps: maskIds(p.scraps, meId),
    ...(p.poll ? { poll: { ...p.poll, options: (p.poll.options || []).map((o) => ({ ...o, votes: maskIds(o.votes, meId) })) } } : {}),
    // 공강모임은 작성자가 참여자 맨 앞에 들어 있어서, 남의 글에 내가 참여했는지만 알 수 있게 남긴다
    participants: (p.participants || []).filter((id) => sameId(id, meId) && !sameId(p.author, meId)),
  }));
  return Array.isArray(postOrPosts) ? out : out[0];
};

const legacyCommentsOf = async (post) => {
  const nickname = await loadNicknames([post]);
  return (await anonymousCommentsByPost([post], nickname)).get(String(post._id)) || [];
};

// ── A안 댓글 트리 ──
// 최상위 댓글 아래에 대댓글을 붙이고, 채택 댓글을 맨 위로 올린다. 차단한 사람의 댓글도 숨기지 않는다
// (익명이라 숨기면 어느 댓글이 그 사람 것인지 드러난다 — utils/access.js).
// 커뮤니티는 익명이라 작성자는 "익명 N"으로만 내려준다. 내 댓글 표시(isMine)는 지문·얼굴 인증을 한 뒤에만 켠다(ownerId).
const toTreeNode = (c, ownerId, nickname) => ({
  id: String(c._id),
  parentId: c.parentId ? String(c.parentId) : null,
  author: c.isDeleted ? null : { nickname: commentNickname(nickname, c) },
  content: c.isDeleted ? DELETED_TEXT : c.content,
  isDeleted: !!c.isDeleted,
  isAccepted: !!c.isAccepted,
  isMine: !c.isDeleted && ownerId !== null && sameId(c.author, ownerId),
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const buildCommentTree = async (post, meId, { unlocked = false } = {}) => {
  const ownerId = unlocked ? meId : null;
  const [comments, nickname] = await Promise.all([
    Comment.find({ post: post._id }).sort({ createdAt: 1 }).lean(),
    loadNicknames([post]),
  ]);

  const roots = [];
  const byId = new Map();
  for (const c of comments.filter((x) => !x.parentId)) {
    const node = { ...toTreeNode(c, ownerId, nickname), replies: [] };
    byId.set(node.id, node);
    roots.push(node);
  }
  for (const c of comments.filter((x) => x.parentId)) {
    byId.get(String(c.parentId))?.replies.push(toTreeNode(c, ownerId, nickname));
  }
  // 삭제된 최상위 댓글은 대댓글이 없으면 굳이 보여주지 않는다.
  const visible = roots.filter((r) => !r.isDeleted || r.replies.length > 0);
  visible.sort((a, b) => (b.isAccepted ? 1 : 0) - (a.isAccepted ? 1 : 0));
  return visible;
};

module.exports = { DELETED_TEXT, withLegacyComments, anonymousPosts, legacyCommentsOf, buildCommentTree };
