const mongoose = require("mongoose");
const { departmentOf } = require("../constants/department");
const { includesId } = require("./access");
const { postAuthor } = require("./anonymous");
const { openBodyForView } = require("./postCrypto");

// A안 응답 형태로 변환하는 함수들. 작성자 정보는 AUTHOR_FIELDS로 populate한 값을 쓴다.
const AUTHOR_FIELDS = "nickname avatar department isWithdrawn";

// 카드 미리보기용: 마크다운 문법(코드 블록·이미지·링크·강조·헤더 등)을 걷어낸 평문
const stripMarkdown = (md = "") =>
  String(md)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|~~|\*|_)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();

const contentPreview = (md, max = 100) => stripMarkdown(md).slice(0, max);

const toAuthor = (u) => {
  if (!u || !u._id) return null;
  return {
    id: String(u._id),
    nickname: u.nickname,
    department: departmentOf(u),
    profileImage: u.avatar || null,
    isWithdrawn: !!u.isWithdrawn,
  };
};

// 목록 조회용 projection. likes/scraps 배열 전체 대신 내가 들어있는지만 가져온다.
const cardProjection = (meId) => {
  const me = new mongoose.Types.ObjectId(String(meId));
  return {
    board: 1, title: 1, content: 1, images: 1, author: 1, topics: 1, tags: 1, createdAt: 1,
    likeCount: 1, commentCount: 1, scrapCount: 1, viewCount: 1, recruit: 1, acceptedCommentId: 1,
    visibility: 1, popularityScore: 1, rating: 1, lectureGrade: 1, isSecure: 1, secureBody: 1,
    likes: { $elemMatch: { $eq: me } },
    scraps: { $elemMatch: { $eq: me } },
  };
};

// 본문은 암호화되어 저장될 수 있으므로 풀어 둔 body({ content, images })를 따로 받는다.
const cardOf = (p, meId, body) => ({
  id: String(p._id),
  board: p.board,
  title: p.title,
  contentPreview: contentPreview(body.content),
  thumbnail: body.images[0] || null,
  imageCount: body.images.length,
  // 커뮤니티는 익명이다: 누가 썼는지 알 수 있는 값(id·닉네임·사진·학과)은 응답에 싣지 않는다
  author: postAuthor(p),
  topics: p.topics || [],
  tags: p.tags || [],
  createdAt: p.createdAt,
  likeCount: p.likeCount || 0,
  commentCount: p.commentCount || 0,
  scrapCount: Math.max(0, p.scrapCount || 0),
  viewCount: p.viewCount || 0,
  isLiked: includesId(p.likes, meId),
  isScrapped: includesId(p.scraps, meId),
  recruit: p.recruit || null,
  rating: p.rating ?? null,
  lectureGrade: p.lectureGrade || null,
  isAnswered: !!p.acceptedCommentId,
});

// 홈 PostCard / 커뮤니티 PostListItem 공용
const toPostCard = (p, meId) => cardOf(p, meId, openBodyForView(p));

// 투표는 누가 골랐는지(votes의 사용자 id)는 숨기고 옵션별 득표 수와 내가 고른 옵션만 내려준다.
const toPoll = (poll, meId) => {
  if (!poll) return null;
  const options = (poll.options || []).map((opt) => ({
    text: opt.text,
    count: opt.votes?.length || 0,
    voted: includesId(opt.votes, meId),
  }));
  return { question: poll.question, options, totalVotes: options.reduce((n, o) => n + o.count, 0) };
};

// unlocked: 지문·얼굴 인증을 했는지. 하지 않았으면 내 글도 남의 글과 똑같이 보여야 한다.
// trusted: 등록된 기기인지 (utils/trustedDevice.js)
const toPostDetail = (p, meId, { unlocked = false, trusted = false } = {}) => {
  const body = openBodyForView(p);
  const mine = String(p.author?._id || p.author) === String(meId);
  return {
    ...cardOf(p, meId, body),
    // 상세는 scraps 배열 전체를 불러오므로 저장된 카운트 대신 실제 인원 수를 내려준다.
    scrapCount: Array.isArray(p.scraps) ? p.scraps.length : Math.max(0, p.scrapCount || 0),
    content: body.content,
    images: body.images,
    poll: toPoll(p.poll, meId),
    acceptedCommentId: p.acceptedCommentId ? String(p.acceptedCommentId) : null,
    updatedAt: p.updatedAt,
    isMine: unlocked && mine,
    // 공강모임은 글쓴이도 participants에 들어 있다. 인증 전에는 글쓴이인 게 드러나지 않게, 다른 참여자가 있으면
    // (= 채팅방이 내 목록에 보이면) 참여자처럼, 혼자면 참여하지 않은 사람처럼 보여준다. 다른 계정으로 참여해 보면
    // 이 값이 바뀌는 것으로 글쓴이인지 알 수 있어서, 등록된 기기가 아니면 참여 여부를 알려주지 않는다.
    isJoined: trusted && includesId(p.participants, meId) && (!mine || (!unlocked && p.participants.length > 1)),
  };
};

const toUserSummary = (u, { isFollowing = false } = {}) => ({
  ...toAuthor(u),
  bio: u.bio || null,
  isFollowing,
});

// 홈 피드 게시물(사진 필수) — /api/feeds와 프로필 피드 탭 공용
const toFeed = (f, meId) => ({
  id: String(f._id),
  author: toAuthor(f.author),
  images: f.images || [],
  content: f.content || "",
  tags: f.tags || [],
  createdAt: f.createdAt,
  likeCount: f.likeCount || 0,
  commentCount: f.commentCount || 0,
  isLiked: includesId(f.likes, meId),
  isMine: String(f.author?._id || f.author) === String(meId),
});

module.exports = {
  AUTHOR_FIELDS,
  stripMarkdown,
  contentPreview,
  toAuthor,
  cardProjection,
  toPostCard,
  toPostDetail,
  toUserSummary,
  toFeed,
};
