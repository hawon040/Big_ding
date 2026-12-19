// 게시글 목록·작성·상세·수정·삭제
const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Post = require("../../models/Post");
const User = require("../../models/User");
const PostView = require("../../models/PostView");
const GroupChat = require("../../models/GroupChat");
const AdminActionLog = require("../../models/AdminActionLog");
const auth = require("../../middleware/authMiddleware");
const upload = require("../../middleware/upload");
const profanityFilter = require("../../middleware/profanityFilter");
const { uploadImage } = require("../../config/cloudinary");
const { escapeRegex } = require("../../utils/regex");
const { BOARD_KEYS, RECRUIT_BOARDS } = require("../../constants/boards");
const { getViewerContext, visiblePostsFilter, canAccessPost, sameId, includesId } = require("../../utils/access");
const { wantsPage, parseLimit, decodeCursor, pageBy } = require("../../utils/pagination");
const { AUTHOR_FIELDS, cardProjection, toPostCard, toPostDetail } = require("../../utils/serializers");
const { withLegacyComments } = require("../../utils/comments");
const { refreshPostPopularity } = require("../../utils/popularity");
const { runInTransaction } = require("../../utils/transaction");
const { notifyStudyRecruit } = require("../../utils/notify");
const v = require("../../utils/validate");
const { announceCounts } = require("../../services/profileCounts");
const { encryptSecureBody, decryptSecureBody } = require("../../utils/postCrypto");

const TITLE_MAX = 100;
const CONTENT_MAX = 20000;

// 일반/보안 분류. multipart로 오면 "true"/"false" 문자열이다. 없으면 undefined.
const parseSecureFlag = (raw) => {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return v.fail("일반/보안 분류 값이 올바르지 않습니다.");
};

// 보안 글이면 본문·사진을 2중 암호화해 secureBody에만 두고, 평문 필드는 비운다.
const applyBody = (post, { content, images }, isSecure) => {
  post.isSecure = isSecure;
  if (isSecure) {
    post.secureBody = encryptSecureBody(post._id, { content, images });
    post.content = "";
    post.images = [];
  } else {
    post.secureBody = undefined;
    post.content = content;
    post.images = images;
  }
};

const parseRecruit = (raw, board) => {
  const recruit = v.parseJsonField(raw, "모집 정보");
  if (recruit === undefined) return undefined;
  if (!RECRUIT_BOARDS.includes(board)) v.fail("모집 정보는 스터디·공모전·공강모임 게시판에서만 쓸 수 있습니다.");
  const capacity = Number(recruit?.capacity);
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 100) v.fail("모집 인원은 2~100명 사이로 입력해주세요.");
  return { status: "open", capacity, current: 1 };
};

const parsePoll = (raw) => {
  const parsed = v.parseJsonField(raw, "투표");
  if (parsed === undefined) return undefined;
  const options = (parsed.options || []).map((text) => String(text).trim()).filter(Boolean);
  if (!parsed.question?.trim() || options.length < 2 || options.length > 5) {
    v.fail("투표 질문과 옵션(2~5개)을 확인해주세요.");
  }
  return { question: parsed.question.trim(), options: options.map((text) => ({ text, votes: [] })) };
};

// GET /api/posts?board=all|<key>[&cursor=&limit=] — 커뮤니티 목록(최신순)
// cursor/limit 없이 부르면 기존 클라이언트용 응답(배열 전체, 임베드 형태 댓글 포함)
router.get("/", auth, async (req, res) => {
  try {
    const ctx = await getViewerContext(req.user.id);
    const { board, search } = req.query;
    const conditions = [visiblePostsFilter(ctx)];

    if (wantsPage(req.query)) {
      if (board !== undefined && board !== "all" && !BOARD_KEYS.includes(board)) v.fail("알 수 없는 게시판입니다.");
      if (board && board !== "all") conditions.push({ board });
      const { docs, nextCursor } = await pageBy({
        model: Post,
        filter: { $and: conditions },
        cursor: decodeCursor(req.query.cursor),
        limit: parseLimit(req.query.limit),
        build: (q) => q.select(cardProjection(req.user.id)).populate("author", AUTHOR_FIELDS).lean(),
      });
      return res.json({ items: docs.map((p) => toPostCard(p, req.user.id)), nextCursor });
    }

    if (typeof board === "string" && board) conditions.push({ board });
    if (typeof search === "string" && search) {
      const safe = escapeRegex(search);
      conditions.push({
        $or: [
          { title: { $regex: safe, $options: "i" } },
          { content: { $regex: safe, $options: "i" } },
          { tags: { $in: [new RegExp(safe, "i")] } },
        ],
      });
    }
    const posts = await Post.find({ $and: conditions })
      .populate("author", "nickname avatar studentId followers")
      .sort({ createdAt: -1 });
    res.json(await withLegacyComments(posts));
  } catch (err) {
    v.handleError(res, err);
  }
});

// POST /api/posts — multipart/form-data (images 최대 5장, 배열·객체 필드는 JSON 문자열)
router.post("/", auth, upload.array("images", 5), profanityFilter, async (req, res) => {
  try {
    const { board } = req.body;
    if (!BOARD_KEYS.includes(board)) v.fail("게시판을 선택해주세요.");
    // 행사공지 게시판은 관리자 또는 행사공지 작성 권한이 있는 계정만 (클라이언트 체크는 우회 가능)
    if (board === "event") {
      const me = await User.findById(req.user.id).select("isAdmin canPostEvents").lean();
      if (!me?.isAdmin && !me?.canPostEvents) {
        return res.status(403).json({ message: "행사공지 게시판은 관리자만 작성할 수 있습니다." });
      }
    }

    const title = v.requireString(req.body.title, "제목", { max: TITLE_MAX });
    const poll = parsePoll(req.body.poll);
    // 투표만 올리는 글은 본문 없이도 등록할 수 있다.
    const content = poll && !req.body.content
      ? ""
      : v.requireString(req.body.content, "내용", { max: CONTENT_MAX });
    const topicsRaw = v.parseJsonField(req.body.topics, "주제");
    const topics = topicsRaw === undefined ? [] : v.postTopics(topicsRaw);
    const tags = v.postTags(v.parseJsonField(req.body.tags, "태그"));
    const recruit = parseRecruit(req.body.recruit, board);
    const visibility = ["all", "followers", "private"].includes(req.body.visibility) ? req.body.visibility : "all";
    const isSecure = parseSecureFlag(req.body.isSecure) ?? false;

    const images = req.files?.length
      ? (await Promise.all(req.files.map((file) => uploadImage(file.buffer, "posts")))).map((r) => r.secure_url)
      : [];
    // 보안 글은 글 id를 암호문에 묶기 위해 id를 먼저 만든다.
    const postId = new mongoose.Types.ObjectId();
    const body = isSecure
      ? { isSecure: true, content: "", images: [], secureBody: encryptSecureBody(postId, { content, images }) }
      : { isSecure: false, content, images };

    // 기존 게시판 전용 필드는 클라이언트가 보내는 것만 명시적으로 골라 저장한다.
    // (req.body를 통째로 넘기면 likes/isBlocked 같은 필드를 조작할 수 있다)
    const { maxParticipants, currentParticipants, rating, lectureGrade } = req.body;
    // 공강모임은 작성자 본인도 참여 인원에 포함된다.
    const participants = board === "meeting" ? [req.user.id] : undefined;

    const post = await runInTransaction(async (session) => {
      const [created] = await Post.create([{
        _id: postId, author: req.user.id, board, title, ...body, poll, tags, topics, recruit, visibility,
        maxParticipants, currentParticipants, rating, lectureGrade, participants,
      }], { session });
      await User.updateOne({ _id: req.user.id }, { $inc: { postCount: 1 } }, { session });
      return created;
    });
    await post.populate("author", "nickname avatar department");

    // 공강모임을 만들면 작성자가 방장인 채팅방이 함께 생긴다.
    if (post.board === "meeting") {
      await GroupChat.create({ post: post._id, host: req.user.id, members: [req.user.id] });
    }
    if (post.board === "study" && post.recruit?.status === "open") {
      notifyStudyRecruit(post).catch((err) => console.error("스터디 모집 알림 실패:", err.message));
    }

    announceCounts(req.user.id);
    // 암호문(secureBody)은 응답에 싣지 않는다.
    const { secureBody: _cipher, ...created } = post.toObject();
    res.status(201).json({ ...created, comments: [], id: String(post._id) });
  } catch (err) {
    v.handleError(res, err);
  }
});

// GET /api/posts/:id — 상세. 같은 사용자는 하루 1회만 조회수 증가(PostView upsert)
router.get("/:id", auth, async (req, res) => {
  try {
    if (!v.isId(req.params.id)) return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    const post = await Post.findById(req.params.id).populate("author", AUTHOR_FIELDS);
    if (!post || post.isDeleted || (post.isBlocked && !sameId(post.author?._id, req.user.id))) {
      return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    }
    if (!(await canAccessPost(post, req.user.id))) return res.status(403).json({ message: "권한이 없습니다." });

    if (!sameId(post.author?._id, req.user.id)) {
      const view = await PostView.updateOne(
        { post: post._id, user: req.user.id },
        { $setOnInsert: { createdAt: new Date() } },
        { upsert: true }
      );
      if (view.upsertedCount === 1) {
        await Post.updateOne({ _id: post._id }, { $inc: { viewCount: 1 } }, { timestamps: false });
        post.viewCount += 1;
        refreshPostPopularity(post._id).catch((err) => console.error("인기 점수 갱신 실패:", err.message));
      }
    }

    const me = await User.findById(req.user.id).select("following").lean();
    res.json(toPostDetail(post.toObject(), req.user.id, {
      isFollowingAuthor: includesId(me?.following, post.author?._id),
    }));
  } catch (err) {
    v.handleError(res, err);
  }
});

// PATCH /api/posts/:id — 작성자만. title, content, visibility, topics, tags, poll, rating·lectureGrade(강의평가)
// multipart로 보내면 사진도 바꿀 수 있다: keepImages(JSON 배열, 남길 기존 사진 URL 순서대로) + images(새 파일).
// 최종 사진 = 남긴 기존 사진 → 새 사진 순서(최대 5장, 0장 가능). keepImages가 없으면 사진은 그대로 둔다.
router.patch("/:id", auth, upload.array("images", 5), profanityFilter, async (req, res) => {
  try {
    if (!v.isId(req.params.id)) return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    const post = await Post.findById(req.params.id).select("+secureBody");
    if (!post || post.isDeleted) return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    if (!sameId(post.author, req.user.id)) return res.status(403).json({ message: "권한이 없습니다." });

    // 본문·사진은 평문 기준으로 고친 뒤, 일반/보안 분류에 맞춰 다시 저장한다(보안 글이면 새로 암호화).
    const plain = post.isSecure
      ? decryptSecureBody(post._id, post.secureBody)
      : { content: post.content, images: [...post.images] };
    const isSecure = parseSecureFlag(req.body.isSecure) ?? !!post.isSecure;

    const { title, content, visibility, topics, tags } = req.body;
    if (title !== undefined) post.title = v.requireString(title, "제목", { max: TITLE_MAX });
    // 투표: null/"null"이면 삭제, 객체면 추가·수정. 수정할 때 글자가 그대로인 선택지는 기존 득표를 유지한다.
    if (req.body.poll === null || req.body.poll === "null") {
      post.poll = undefined;
    } else if (req.body.poll !== undefined) {
      const next = parsePoll(req.body.poll);
      const prevVotes = new Map((post.poll?.options || []).map((o) => [o.text, o.votes]));
      post.poll = {
        question: next.question,
        options: next.options.map((o) => ({ text: o.text, votes: prevVotes.get(o.text) || [] })),
      };
    }
    if (content !== undefined) {
      plain.content = post.poll && content === "" ? "" : v.requireString(content, "내용", { max: CONTENT_MAX });
    } else if (!post.poll && !plain.content) {
      v.fail("투표를 빼려면 내용을 입력해주세요.");
    }
    if (["all", "followers", "private"].includes(visibility)) post.visibility = visibility;
    // 강의평가 별점 (0.5~5, 0.5 단위)
    if (req.body.rating !== undefined && req.body.rating !== "") {
      if (post.board !== "lecture") v.fail("별점은 강의평가 글에만 있습니다.");
      const r = Number(req.body.rating);
      if (!Number.isFinite(r) || r < 0.5 || r > 5 || Math.round(r * 2) !== r * 2) v.fail("별점은 0.5~5점 사이로 선택해주세요.");
      post.rating = r;
    }
    // 강의평가 교과군 (강의명은 제목, 교수는 태그로 함께 바뀐다)
    if (req.body.lectureGrade !== undefined) {
      if (post.board !== "lecture") v.fail("교과군은 강의평가 글에만 있습니다.");
      post.lectureGrade = v.requireString(req.body.lectureGrade, "교과군", { max: 30 });
    }
    // multipart 요청에서는 배열 필드가 JSON 문자열로 온다
    const topicsValue = v.parseJsonField(topics, "주제");
    const tagsValue = v.parseJsonField(tags, "태그");
    if (topicsValue !== undefined) post.topics = v.postTopics(topicsValue);
    if (tagsValue !== undefined) post.tags = v.postTags(tagsValue);
    if (req.body.keepImages !== undefined) {
      const keepRaw = v.parseJsonField(req.body.keepImages, "사진") ?? [];
      if (!Array.isArray(keepRaw)) v.fail("사진 정보가 올바르지 않습니다.");
      // 이 글에 원래 있던 사진만 남길 수 있다(다른 URL을 끼워 넣지 못하게)
      const keep = keepRaw.filter((url) => typeof url === "string" && plain.images.includes(url));
      const files = req.files || [];
      if (keep.length + files.length > 5) v.fail("사진은 최대 5장까지 올릴 수 있습니다.");
      const added = (await Promise.all(files.map((file) => uploadImage(file.buffer, "posts")))).map((r) => r.secure_url);
      plain.images = [...keep, ...added];
    }
    applyBody(post, plain, isSecure);
    await post.save();

    const updated = await Post.findById(post._id).populate("author", "nickname avatar studentId department");
    res.json(await withLegacyComments(updated));
  } catch (err) {
    v.handleError(res, err);
  }
});

// DELETE /api/posts/:id — 작성자 또는 관리자. 소프트 삭제(목록·상세에서 제외)
router.delete("/:id", auth, async (req, res) => {
  try {
    if (!v.isId(req.params.id)) return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    const post = await Post.findById(req.params.id);
    if (!post || post.isDeleted) return res.status(404).json({ message: "게시물을 찾을 수 없습니다." });
    const isAdminDeletion = !sameId(post.author, req.user.id);
    if (isAdminDeletion) {
      const me = await User.findById(req.user.id).select("isAdmin").lean();
      if (!me?.isAdmin) return res.status(403).json({ message: "권한이 없습니다." });
    }
    await AdminActionLog.create({
      actor: req.user.id,
      actorIsAdmin: isAdminDeletion,
      actionType: "deletePost",
      board: post.board,
      targetAuthor: post.author,
      // 보안 글 본문은 평문으로 남기지 않는다.
      snapshot: { title: post.title, content: post.isSecure ? "[보안 글 — 본문은 암호화되어 기록하지 않음]" : post.content },
    });
    await runInTransaction(async (session) => {
      const r = await Post.updateOne(
        { _id: post._id, isDeleted: { $ne: true } },
        { $set: { isDeleted: true, deletedAt: new Date() } },
        { session, timestamps: false }
      );
      if (r.modifiedCount === 1) {
        await User.updateOne({ _id: post.author }, { $inc: { postCount: -1 } }, { session });
      }
    });
    announceCounts(post.author);
    res.json({ message: "삭제되었습니다." });
  } catch (err) {
    v.handleError(res, err);
  }
});

module.exports = router;
