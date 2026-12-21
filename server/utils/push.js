// Web Push: 알림(Notification)이 만들어지면 받는 사람의 기기들로 푸시를 보낸다.
// 앱이 꺼져 있어도 서비스 워커(client/src/sw.ts)가 받아서 휴대폰 알림창에 띄운다.
// VAPID 키가 없으면(로컬·테스트) 아무것도 하지 않는다.
const webpush = require("web-push");
const User = require("../models/User");

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const SUBJECT = process.env.VAPID_SUBJECT
  || (process.env.CLIENT_URL?.startsWith("https://") ? process.env.CLIENT_URL : "mailto:noreply@example.com");

const enabled = Boolean(PUBLIC_KEY && PRIVATE_KEY);
if (enabled) webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);

const MAX_BODY = 120;
const clip = (s, n = MAX_BODY) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s);
const dateKo = (d) => new Date(d).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });

// 내 커뮤니티 글·댓글에 온 알림. 푸시는 잠금 화면에도 뜨고 로그인만 하면 받을 수 있으므로,
// 어느 글이 내 글인지 알 수 있는 내용(댓글 문구·글 제목·보낸 사람)은 넣지 않는다. 자세한 내용은 앱에서 인증한 뒤 보인다.
const MY_COMMUNITY_BODY = {
  comment: "내 커뮤니티 글에 새 댓글이 달렸어요.",
  reply: "내 커뮤니티 댓글에 새 답글이 달렸어요.",
  accepted: "내 커뮤니티 댓글이 채택되었어요.",
  like: "내 커뮤니티 글에 좋아요가 달렸어요.",
  dislike: "내 커뮤니티 글에 싫어요가 달렸어요.",
  scrap: "내 커뮤니티 글이 스크랩되었어요.",
  join: "내 모집글에 새 참여자가 있어요.",
  leave: "내 모집글의 참여가 취소되었어요.",
};

// 클라이언트 알림 목록(NotificationScreen)과 같은 문구. 이름 뒤에 붙는 부분만 다르다.
const bodyFor = (n, name) => {
  if (!n.feed && MY_COMMUNITY_BODY[n.type]) return MY_COMMUNITY_BODY[n.type];
  const preview = clip(n.commentContent, 40);
  switch (n.type) {
    case "follow": return `${name}님이 회원님을 팔로우하기 시작했어요.`;
    case "comment": return preview ? `${name}님이 피드에 "${preview}"라는 댓글을 남겼어요.` : `${name}님이 피드에 댓글을 남겼어요.`;
    case "like": return n.actorCount > 1 ? `${name}님 외 ${n.actorCount - 1}명이 좋아요를 눌렀어요.` : `${name}님이 좋아요를 눌렀어요.`;
    case "study_recruit": return `${name}님이 관심 분야에 맞는 모집글을 올렸어요.`;
    case "feed_tag": return n.tag ? `${name}님이 #${n.tag} 태그가 달린 피드를 올렸어요.` : `${name}님이 구독한 태그의 피드를 올렸어요.`;
    case "adminWarning": return `관리자에게 경고를 받았어요. 사유: ${n.message || "-"}`;
    case "adminBan": return `계정이 ${n.until ? `${dateKo(n.until)}까지` : "영구"} 정지되었어요. 사유: ${n.message || "-"}`;
    case "adminCommentRestriction": return `${n.until ? `${dateKo(n.until)}까지 ` : ""}댓글 작성이 제한되었어요. 사유: ${n.message || "-"}`;
    case "reportResolved": return `신고 처리 결과가 도착했어요: ${n.message || "-"}`;
    case "inquiryResolved": return `건의사항에 답변이 도착했어요: ${n.message || "-"}`;
    default: return `${name}님과 관련된 새 알림이 있어요.`;
  }
};

// 구독 하나에 보낸다. 만료된 구독(404/410)이면 false를 돌려줘 지우게 한다.
const sendTo = async (sub, payload) => {
  try {
    await webpush.sendNotification(sub, payload, { TTL: 24 * 60 * 60, urgency: "high" });
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) return false;
    console.error("푸시 전송 실패:", err.statusCode || "", err.message);
    return true;
  }
};

// 보낼 구독들. trustedOnly면 등록된 기기에서 구독한 것만 고른다 (등록된 기기가 없는 계정은 모두).
// 훔친 계정으로 알림을 켜 두고 다른 계정으로 아무 글에나 댓글을 달아 보면, 푸시가 오는 글이 그 사람 글임을 알 수 있다.
const pickSubscriptions = (user, trustedOnly) => {
  const subs = user?.isWithdrawn ? [] : user?.pushSubscriptions || [];
  const deviceIds = (user?.webauthnCredentials || []).map((d) => d.credentialId);
  return trustedOnly && deviceIds.length ? subs.filter((s) => deviceIds.includes(s.credentialId)) : subs;
};

// 한 사용자에게 보낸다. data.url: 알림을 눌렀을 때 열 주소
const sendToUser = async (userId, { title = "Big Ding", body, tag, url = "/?open=notifications", trustedOnly = false }) => {
  if (!enabled) return 0;
  const user = await User.findById(userId).select("pushSubscriptions webauthnCredentials isWithdrawn").lean();
  const subs = pickSubscriptions(user, trustedOnly);
  if (!subs.length) return 0;

  const payload = JSON.stringify({ title, body, tag, url });
  const results = await Promise.all(subs.map((s) => sendTo(s, payload)));
  const expired = subs.filter((_, i) => !results[i]).map((s) => s.endpoint);
  if (expired.length) {
    await User.updateOne({ _id: userId }, { $pull: { pushSubscriptions: { endpoint: { $in: expired } } } });
  }
  return results.filter(Boolean).length;
};

// Notification 문서(들)로 푸시를 보낸다. 실패해도 본 작업을 막지 않도록 에러는 로그만 남긴다.
const pushNotifications = async (docs) => {
  if (!enabled || !docs?.length) return;
  const { anonymousSenders, isFromCommunity } = require("./anonymous");
  const senderIds = [...new Set(docs.map((d) => String(d.sender)).filter(Boolean))];
  const [senders, anonymous] = await Promise.all([
    User.find({ _id: { $in: senderIds } }).select("nickname").lean(),
    anonymousSenders(docs), // 커뮤니티 글쓴이가 보낸 알림(모집글)은 휴대폰 알림창에도 "익명 N"으로 띄운다
  ]);
  const nameOf = new Map(senders.map((u) => [String(u._id), u.nickname || "누군가"]));

  await Promise.all(docs.map((n) =>
    sendToUser(n.recipient, {
      body: bodyFor(n, anonymous.get(String(n._id)) || nameOf.get(String(n.sender)) || "누군가"),
      // 같은 tag면 기기 알림창에서 새 알림이 이전 것을 대체한다 (좋아요 묶음이 여러 줄로 쌓이지 않게)
      tag: String(n._id),
      trustedOnly: isFromCommunity(n),
    }).catch((err) => console.error("푸시 전송 실패:", err.message))
  ));
};

const pushNotificationsSafely = (docs) => {
  if (!enabled) return;
  pushNotifications(docs).catch((err) => console.error("푸시 전송 실패:", err.message));
};

module.exports = { enabled, PUBLIC_KEY, pickSubscriptions, sendToUser, pushNotifications, pushNotificationsSafely, bodyFor };
