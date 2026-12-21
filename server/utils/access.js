const User = require("../models/User");

const sameId = (a, b) => String(a) === String(b);
const includesId = (list, id) => (list || []).some((x) => sameId(x, id));

// 나와 서로 보이지 않아야 하는 사용자(내가 차단했거나 나를 차단한 사람) id 목록과 내 정보.
const getViewerContext = async (meId) => {
  const [me, blockedMe] = await Promise.all([
    User.findById(meId).select("blockedUsers following followers interests").lean(),
    User.find({ blockedUsers: meId }).select("_id").lean(),
  ]);
  const excluded = [...(me?.blockedUsers || []), ...blockedMe.map((u) => u._id)];
  return { me: me || { _id: meId, following: [], followers: [], blockedUsers: [], interests: [] }, excluded };
};

// 피드(사진 게시물)는 나와 팔로우 관계인 사람(내가 팔로우하거나 나를 팔로우하는 사람)의 것만 보인다. 내 피드는 항상 보인다.
const isFeedConnected = ({ me }, authorId) =>
  sameId(authorId, me._id) || includesId(me.following, authorId) || includesId(me.followers, authorId);

// 피드 목록에 나올 수 있는 작성자 id (나 + 팔로잉 + 팔로워, 차단 관계 제외)
const feedAuthorIds = ({ me, excluded }) => {
  const ids = new Map();
  [me._id, ...(me.following || []), ...(me.followers || [])].forEach((id) => {
    if (id && !includesId(excluded, id)) ids.set(String(id), id);
  });
  return [...ids.values()];
};

const isBlockedBetween = (a, b) =>
  User.exists({ $or: [{ _id: a, blockedUsers: b }, { _id: b, blockedUsers: a }] });

// 커뮤니티 글은 익명이라 보는 사람과 글쓴이의 관계(차단·팔로우)에 따라 다르게 보여주지 않는다.
// 다르게 보여주면 누군가를 차단했다 풀어 보며 어떤 글이 사라지는지로 그 사람이 쓴 글을 알아낼 수 있다.
// 그래서 전체공개가 아닌 글(나만 보기, 예전의 팔로워 공개)은 글쓴이만 볼 수 있다.
const LIMITED = ["followers", "private"];

// 목록에서 볼 수 있는 글: 관리자 숨김·소프트 삭제 제외.
// 글쓴이만 볼 수 있는 글이 목록에 있으면 그 자체로 내 글이라는 뜻이라, 본인 인증(unlocked)을 했을 때만 넣는다.
const visiblePostsFilter = ({ me }, { unlocked = false } = {}) => ({
  isBlocked: { $ne: true },
  isDeleted: { $ne: true },
  $or: [
    ...(unlocked ? [{ author: me._id }] : []),
    { visibility: { $nin: LIMITED } },
  ],
});

// 개별 글에 대한 접근/상호작용 권한. 목록과 같은 기준으로 확인한다.
// (목록은 postId를 몰라야 막히지만, 개별 액션은 postId만 알면 우회할 수 있으므로)
const canAccessPost = (post, userId) =>
  !post.isDeleted && (!LIMITED.includes(post.visibility) || sameId(post.author?._id || post.author, userId));

module.exports = { sameId, includesId, getViewerContext, isBlockedBetween, visiblePostsFilter, canAccessPost, isFeedConnected, feedAuthorIds };
