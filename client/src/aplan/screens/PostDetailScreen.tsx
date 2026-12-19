import { useEffect, useRef, useState } from "react";
import { Bookmark, ChevronLeft, Flag, Heart, Lock, MoreVertical, Send } from "lucide-react";
import { postApi, commentApi, userApi, reportApi } from "@/api/aplan";
import { resolveAssetUrl } from "@/api";
import { formatTime } from "@/utils";
import { Avatar } from "@/aplan/components/Avatar";
import { IconButton } from "@/aplan/components/IconButton";
import { BottomSheet, SheetItem } from "@/aplan/components/BottomSheet";
import { EmptyState, ErrorState, Skeleton } from "@/aplan/components/States";
import { StarRating } from "@/aplan/components/StarRating";
import { UserListItem } from "@/aplan/components/UserListItem";
import { SecureLock } from "@/aplan/components/SecureLock";
import type { CommentNode, Poll, PostDetail, SecureBody, UserSummary } from "@/types/aplan";
import { alertDialog, confirmDialog } from "@/aplan/components/Dialog";
import "@/styles/aplan-tokens.css";
import { useSwipeBack } from "@/aplan/hooks/useSwipeBack";

interface PostDetailScreenProps {
  postId: string;
  onBack: () => void;
  onOpenUser: (id: string) => void;
  /** 글 수정 (아직 없는 화면 — 연결 전까지 더보기 메뉴에서 숨김 처리해도 됨) */
  onEditPost?: (id: string) => void;
}

const REPORT_REASONS = ["스팸/광고", "욕설·혐오 표현", "음란물", "기타"];

// A-09 상세 (Figma 2:524).
// 헤더의 두 아이콘은 Figma 와이어프레임에 빈 사각형으로만 있어 공유·더보기(신고/수정/삭제)로 채웠다.
// 액션 줄의 세 번째 아이콘(의미 불명)은 더보기 메뉴와 기능이 겹쳐 생략했다.
export function PostDetailScreen({ postId, onBack, onOpenUser, onEditPost }: PostDetailScreenProps) {
  useSwipeBack(onBack);
  const [post, setPost] = useState<PostDetail | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  const [comments, setComments] = useState<CommentNode[] | null>(null);
  const [commentCount, setCommentCount] = useState(0);
  const [acceptedCommentId, setAcceptedCommentId] = useState<string | null>(null);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [scrapBusy, setScrapBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; nickname: string } | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [likersOpen, setLikersOpen] = useState(false);
  const [likers, setLikers] = useState<UserSummary[] | null>(null);
  const [viewer, setViewer] = useState<{ images: string[]; index: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // 보안 글: 지문·Face ID로 잠금을 푼 본문. 화면을 떠나면 사라지고, 다시 열면 다시 인증해야 한다.
  const [unlocked, setUnlocked] = useState(false);
  const unlockedRef = useRef<SecureBody | null>(null);
  const locked = !!post?.isSecure && !unlocked;

  const loadPost = () => {
    setPostError(null);
    postApi
      .get(postId)
      .then((p) => setPost(p.isSecure && unlockedRef.current ? { ...p, ...unlockedRef.current } : p))
      .catch((err) => setPostError(err?.response?.data?.message || "게시물을 찾을 수 없어요."));
  };
  const applyUnlocked = (body: SecureBody) => {
    unlockedRef.current = body;
    setUnlocked(true);
    setPost((p) => (p ? { ...p, content: body.content, images: body.images, poll: body.poll } : p));
  };
  const loadComments = () => {
    setCommentsError(null);
    commentApi.tree(postId)
      .then((tree) => {
        setComments(tree.items);
        setCommentCount(tree.commentCount);
        setAcceptedCommentId(tree.acceptedCommentId);
      })
      .catch((err) => setCommentsError(err?.response?.data?.message || null));
  };
  useEffect(() => {
    unlockedRef.current = null;
    setUnlocked(false);
    loadPost();
    loadComments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  // 투표: 다른 선택지를 누르면 옮기고, 같은 선택지를 다시 누르면 취소(서버와 같은 규칙). 낙관적 반영 후 실패하면 다시 불러온다.
  const vote = (index: number) => {
    if (!post?.poll) return;
    const options = post.poll.options.map((o, i) => {
      const was = o.voted;
      const now = i === index ? !was : false;
      return { ...o, voted: now, count: o.count + (now ? 1 : 0) - (was ? 1 : 0) };
    });
    setPost({ ...post, poll: { ...post.poll, options, totalVotes: options.reduce((n, o) => n + o.count, 0) } });
    postApi.vote(postId, index).catch(loadPost);
  };

  const toggleLike = () => {
    if (!post || likeBusy) return;
    const next = !post.isLiked;
    setPost({ ...post, isLiked: next, likeCount: post.likeCount + (next ? 1 : -1) });
    setLikeBusy(true);
    (next ? postApi.like(postId) : postApi.unlike(postId))
      .then((r) => setPost((p) => (p ? { ...p, isLiked: r.isLiked, likeCount: r.likeCount } : p)))
      .catch(loadPost)
      .finally(() => setLikeBusy(false));
  };

  const toggleScrap = () => {
    if (!post || scrapBusy) return;
    const next = !post.isScrapped;
    setPost({ ...post, isScrapped: next, scrapCount: post.scrapCount + (next ? 1 : -1) });
    setScrapBusy(true);
    (next ? postApi.scrap(postId) : postApi.unscrap(postId))
      .then((r) => setPost((p) => (p ? { ...p, isScrapped: r.isScrapped, scrapCount: r.scrapCount } : p)))
      .catch(loadPost)
      .finally(() => setScrapBusy(false));
  };

  const toggleFollow = () => {
    if (!post?.author || followBusy) return;
    const next = !post.isFollowingAuthor;
    setPost({ ...post, isFollowingAuthor: next });
    setFollowBusy(true);
    (next ? userApi.follow(post.author.id) : userApi.unfollow(post.author.id))
      .catch(() => setPost((p) => (p ? { ...p, isFollowingAuthor: !next } : p)))
      .finally(() => setFollowBusy(false));
  };

  const submitComment = () => {
    const content = input.trim();
    if (!content || submitting) return;
    setSubmitting(true);
    commentApi.create(postId, content, replyTo?.id ?? null)
      .then(() => {
        setInput("");
        setReplyTo(null);
        loadComments();
      })
      .catch(() => {})
      .finally(() => setSubmitting(false));
  };

  const saveEdit = (id: string) => {
    const content = editValue.trim();
    if (!content) return;
    commentApi.update(id, content).then(() => {
      setEditingId(null);
      loadComments();
    });
  };

    const removeComment = async (id: string) => {
    if (!(await confirmDialog({ title: "댓글을 삭제할까요?", confirmText: "삭제", danger: true }))) return;
    commentApi.remove(id).then(loadComments);
  };

  const acceptComment = (id: string) => {
    commentApi.accept(id).then(() => {
      setAcceptedCommentId(id);
      setPost((p) => (p ? { ...p, isAnswered: true } : p));
    });
  };

  const removePost = async () => {
    if (!(await confirmDialog({ title: "게시물을 삭제할까요?", message: "삭제하면 되돌릴 수 없어요.", confirmText: "삭제", danger: true }))) return;
    try {
      await postApi.remove(postId);
      onBack();
    } catch (err: any) {
      alertDialog(err?.response?.data?.message || "삭제하지 못했어요.");
    }
  };
    const openLikers = () => {
    setLikersOpen(true);
    setLikers(null);
    postApi.likers(postId).then((r) => setLikers(r.items)).catch(() => setLikers([]));
  };

  const toggleJoin = async () => {
    if (!post?.recruit || joinBusy) return;
    setJoinBusy(true);
    try {
      const r = await (post.isJoined ? postApi.leaveRecruit(postId) : postApi.joinRecruit(postId));
      setPost((p) => (p ? { ...p, recruit: r.recruit, isJoined: r.isJoined } : p));
    } catch (err: any) {
      await alertDialog(err?.response?.data?.message || "처리하지 못했어요.");
      loadPost();
    } finally {
      setJoinBusy(false);
    }
  };

  const submitReport = (reason: string) => {
    reportApi.create({ targetType: "post", targetId: postId, reason }).finally(() => setReportOpen(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
            {viewer && (
        <div className="fixed inset-0 z-[80]" style={{ background: "rgba(0,0,0,0.92)" }} onClick={() => setViewer(null)}>
          <button
            type="button"
            aria-label="닫기"
            onClick={() => setViewer(null)}
            className="absolute top-[16px] right-[16px] z-10 flex size-[36px] items-center justify-center rounded-full border-0 text-[20px] leading-none text-white"
            style={{ background: "rgba(255,255,255,0.15)" }}
          >
            ✕
          </button>
          <div
            ref={(el) => {
              if (el && !el.dataset.init) {
                el.dataset.init = "1";
                el.scrollLeft = el.clientWidth * viewer.index;
              }
            }}
            className="flex h-full snap-x snap-mandatory overflow-x-auto [scrollbar-width:none]"
            onScroll={(e) => {
              const el = e.currentTarget;
              const idx = Math.round(el.scrollLeft / el.clientWidth);
              setViewer((v) => (v && v.index !== idx ? { ...v, index: idx } : v));
            }}
          >
            {viewer.images.map((src, i) => (
              <div key={i} className="flex h-full w-full shrink-0 snap-center items-center justify-center">
                <img src={src} alt="" className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
              </div>
            ))}
          </div>
          {viewer.images.length > 1 && (
            <span
              className="absolute bottom-[24px] left-1/2 -translate-x-1/2 rounded-full px-[12px] py-[4px] text-[12px] font-semibold text-white"
              style={{ background: "rgba(255,255,255,0.18)" }}
            >
              {viewer.index + 1} / {viewer.images.length}
            </span>
          )}
        </div>
      )}
      <header className="flex w-full shrink-0 items-center gap-[12px] px-[20px] py-[12px]">
        <button type="button" onClick={onBack} aria-label="뒤로 가기" className="flex h-[31px] w-[26px] shrink-0 items-center justify-center border-0 bg-transparent p-0">
          <ChevronLeft size={26} strokeWidth={1.5} style={{ color: "var(--a-color-text-primary)" }} />
        </button>
        <span className="min-w-px flex-1" aria-hidden />
        <IconButton icon={MoreVertical} label="더보기" onClick={() => setMenuOpen(true)} />
      </header>

      {postError && (
        <main className="flex flex-1 items-center justify-center px-[20px]">
          <ErrorState message={postError} onRetry={loadPost} />
        </main>
      )}

      {!postError && (
                <main className="flex min-h-0 w-full flex-1 flex-col items-start gap-[14px] overflow-y-auto no-scrollbar px-[20px] py-[12px]">
          {!post ? (
            <PostSkeleton />
          ) : (
            <>
              {/* 작성자 */}
              <div className="flex w-full items-center gap-[10px]">
                <button type="button" onClick={() => post.author && onOpenUser(post.author.id)} className="flex min-w-px flex-1 items-center gap-[10px] border-0 bg-transparent p-0 text-left">
                  <Avatar src={post.author?.profileImage} size={40} />
                  <span className="flex min-w-px flex-1 flex-col items-start gap-[2px] whitespace-nowrap">
                    <span className="text-[14px] leading-[17px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
                      {post.author?.nickname ?? "알 수 없음"}
                    </span>
                    <span className="text-[11px] leading-[13px] font-normal" style={{ color: "var(--a-color-text-secondary)" }}>
                      {[post.author?.department, formatTime(post.createdAt)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </button>
                {!post.isMine && post.author && (
                  <button
                    type="button"
                    onClick={toggleFollow}
                    className="shrink-0 border-0 px-[12px] py-[6px] text-[12px] leading-[14px] font-[500] whitespace-nowrap"
                    style={{
                      borderRadius: "var(--a-radius-pill)",
                      background: post.isFollowingAuthor ? "var(--a-color-surface-muted)" : "var(--a-color-surface-inverse)",
                      color: post.isFollowingAuthor ? "var(--a-color-icon)" : "var(--a-color-on-inverse)",
                    }}
                  >
                    {post.isFollowingAuthor ? "팔로잉" : "팔로우"}
                  </button>
                )}
              </div>

              {/* 제목 */}
              <h1 className="m-0 w-full text-[20px] leading-[24px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>{post.title}</h1>
              {post.isSecure && (
                <span
                  className="inline-flex h-[20px] items-center gap-[4px] px-[8px] text-[11px] font-bold"
                  style={{ borderRadius: "var(--a-radius-pill)", background: "var(--a-color-surface-muted)", color: "var(--a-color-icon)" }}
                >
                  <Lock size={11} strokeWidth={2} aria-hidden />
                  보안 글{unlocked ? " · 인증됨" : ""}
                </span>
              )}

              {post.rating != null && (
                <div className="flex items-center gap-[6px]">
                  <StarRating value={post.rating} size={16} />
                  <span className="text-[13px] leading-[16px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>{post.rating.toFixed(1)}</span>
                </div>
              )}

              {/* 모집 상태 · 채택 완료 (Figma 예시엔 없지만, 목록(PostListItem)엔 있는 배지라 상세에도 맞춘다) */}
              {(post.recruit || post.isAnswered) && (
                <div className="flex items-center gap-[6px]">
                  {post.recruit && (
                    <span
                      className="inline-flex h-[16px] items-center px-[6px] text-[11px] font-bold"
                      style={{
                        borderRadius: 3,
                        background: post.recruit.status === "open" ? "var(--a-color-surface-inverse)" : "var(--a-color-surface-muted)",
                        color: post.recruit.status === "open" ? "var(--a-color-on-inverse)" : "var(--a-color-text-secondary)",
                      }}
                    >
                      {post.recruit.status === "open" ? "모집중" : "마감"} {post.recruit.current}/{post.recruit.capacity}명
                    </span>
                  )}
                  {post.isAnswered && (
                    <span
                      className="inline-flex h-[16px] items-center px-[6px] text-[11px] font-bold"
                      style={{ borderRadius: 3, background: "var(--a-color-surface-inverse)", color: "var(--a-color-on-inverse)" }}
                    >
                      채택 완료
                    </span>
                  )}
                </div>
              )}

              {/* 태그 */}
              {post.tags.length > 0 && (
                <div className="flex w-full flex-wrap gap-[6px]">
                  {post.tags.map((tag) => (
                    <span
                      key={tag}
                      className="px-[12px] py-[6px] text-[12px] leading-[14px] font-[500] whitespace-nowrap"
                      style={{ borderRadius: "var(--a-radius-pill)", background: "var(--a-color-surface-muted)", color: "var(--a-color-icon)" }}
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}

              

              {/* 보안 글은 지문·Face ID 인증 전까지 본문·투표·사진 자리에 잠금 화면을 둔다 */}
              {locked && <SecureLock postId={postId} onUnlocked={applyUnlocked} />}
              {/* 본문 (```코드``` 구간은 코드 블록으로 표시) */}
              {!locked && post.content.trim() && <PostBody content={post.content} />}
              {!locked && post.poll && <PollView poll={post.poll} onVote={vote} />}
              {/* 첨부 이미지: 가로 썸네일 줄, 누르면 전체화면으로 확대 */}
              {!locked && post.images.length > 0 && (
                <div className="-mx-[20px] flex w-[calc(100%+40px)] shrink-0 gap-[8px] overflow-x-auto px-[20px] [scrollbar-width:none]">
                  {post.images.map((img, i) => (
                    <button
                      key={img}
                      type="button"
                      onClick={() => setViewer({ images: post.images.map((im) => resolveAssetUrl(im) ?? im), index: i })}
                      className="block size-[150px] shrink-0 overflow-hidden border border-solid p-0"
                      style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-image)", background: "var(--a-color-surface-muted)" }}
                    >
                      <img src={resolveAssetUrl(img)} alt="" loading="lazy" className="block size-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
                            {post.recruit && !post.isMine && (
                <button
                  type="button"
                  disabled={joinBusy || (!post.isJoined && post.recruit.status !== "open")}
                  onClick={toggleJoin}
                  className="w-full border-0 py-[13px] text-[14px] leading-[17px] font-bold disabled:opacity-50"
                  style={{
                    borderRadius: "var(--a-radius-control)",
                    background: post.isJoined ? "var(--a-color-surface-muted)" : "var(--a-color-surface-inverse)",
                    color: post.isJoined ? "var(--a-color-icon)" : "var(--a-color-on-inverse)",
                  }}
                >
                  {post.isJoined ? "참여 취소" : post.recruit.status === "open" ? "참여하기" : "모집 마감"}
                </button>
              )}
              {/* 좋아요 · 스크랩 (Figma 2:512: 아이콘 14 + 12px 글자, 간격 4 / 묶음 간격 16) */}
              <div className="flex w-full items-center gap-[16px]">
                                <div className="flex items-center gap-[4px]">
                  <button type="button" aria-label="좋아요" aria-pressed={post.isLiked} onClick={toggleLike} className="flex border-0 bg-transparent p-0">
                    <Heart size={14} strokeWidth={1.5} fill={post.isLiked ? "var(--a-color-text-primary)" : "none"} style={{ color: post.isLiked ? "var(--a-color-text-primary)" : "var(--a-color-text-secondary)" }} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={openLikers}
                    className="border-0 bg-transparent p-0 text-[12px] leading-[14px] font-normal"
                    style={{ color: "var(--a-color-text-secondary)" }}
                  >
                    좋아요 {post.likeCount}
                  </button>
                </div>
                <button type="button" aria-pressed={post.isScrapped} onClick={toggleScrap} className="flex items-center gap-[4px] border-0 bg-transparent p-0">
                  <Bookmark size={14} strokeWidth={1.5} fill={post.isScrapped ? "var(--a-color-text-primary)" : "none"} style={{ color: post.isScrapped ? "var(--a-color-text-primary)" : "var(--a-color-text-secondary)" }} aria-hidden />
                  <span className="text-[12px] leading-[14px] font-normal" style={{ color: "var(--a-color-text-secondary)" }}>스크랩 {post.scrapCount}</span>
                </button>
              </div>

              <div className="h-px w-full shrink-0" style={{ background: "var(--a-color-border)" }} aria-hidden />

              {/* 댓글 (보안 글은 잠금을 풀어야 보인다) */}
              <h2 className="m-0 text-[14px] leading-[17px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>댓글 {commentCount}</h2>

              {locked && (
                <p className="m-0 text-[12px] leading-[16px]" style={{ color: "var(--a-color-text-secondary)" }}>본인 인증 후 댓글을 볼 수 있어요.</p>
              )}
              {!locked && commentsError && <ErrorState message={commentsError} onRetry={loadComments} />}
              {!locked && !commentsError && comments === null && <CommentSkeleton />}
              {!locked && !commentsError && comments !== null && comments.length === 0 && <EmptyState title="아직 댓글이 없어요" />}
              {!locked && !commentsError && comments !== null && comments.length > 0 && (
                <div className="flex w-full flex-col items-start gap-[14px]">
                  {comments.map((c) => (
                    <CommentRow
                      key={c.id}
                      comment={c}
                      depth={0}
                      canAccept={post.isMine && post.board === "question" && !acceptedCommentId}
                      acceptedCommentId={acceptedCommentId}
                      editingId={editingId}
                      editValue={editValue}
                      onEditValueChange={setEditValue}
                      onStartEdit={(cc) => {
                        setEditingId(cc.id);
                        setEditValue(cc.content);
                      }}
                      onSaveEdit={saveEdit}
                      onCancelEdit={() => setEditingId(null)}
                      onDelete={removeComment}
                      onAccept={acceptComment}
                      onReply={(cc) => {
                        setReplyTo({ id: cc.id, nickname: cc.author?.nickname ?? "알 수 없음" });
                        inputRef.current?.focus();
                      }}
                      onOpenUser={onOpenUser}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </main>
      )}

      {/* 댓글 입력 (보안 글은 잠금을 푼 뒤에) */}
      {!locked && (
      <div className="flex w-full shrink-0 flex-col gap-[6px] border-0 border-t border-solid px-[16px] pt-[10px] pb-[28px]" style={{ borderColor: "var(--a-color-border)" }}>
        {replyTo && (
          <div className="flex items-center gap-[6px] text-[12px] leading-[14px]" style={{ color: "var(--a-color-text-secondary)" }}>
            <span>{replyTo.nickname}님에게 답글</span>
            <button type="button" onClick={() => setReplyTo(null)} className="border-0 bg-transparent p-0 font-bold" style={{ color: "var(--a-color-text-secondary)" }}>취소</button>
          </div>
        )}
        <div className="flex w-full items-center gap-[10px]">
          <span className="flex min-w-px flex-1 items-center border border-solid px-[14px] py-[11px]" style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-control)" }}>
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submitComment()}
              placeholder="댓글을 입력하세요"
              aria-label="댓글 입력"
              className="min-w-px flex-1 border-0 bg-transparent p-0 text-[14px] leading-[17px] outline-none"
              style={{ color: "var(--a-color-text-primary)", fontFamily: "var(--a-font-sans)" }}
            />
          </span>
          <button
            type="button"
            aria-label="댓글 등록"
            disabled={!input.trim() || submitting}
            onClick={submitComment}
            className="flex size-[40px] shrink-0 items-center justify-center border-0 p-0"
            style={{ borderRadius: "50%", background: "var(--a-color-surface-inverse)", opacity: input.trim() ? 1 : 0.4 }}
          >
            <Send size={16} strokeWidth={1.5} style={{ color: "var(--a-color-on-inverse)" }} aria-hidden />
          </button>
        </div>
      </div>
      )}

      <BottomSheet open={menuOpen} title="더보기" onClose={() => setMenuOpen(false)}>
        {post?.isMine ? (
          <>
            <SheetItem onClick={() => { setMenuOpen(false); onEditPost?.(postId); }}>수정</SheetItem>
            <SheetItem danger onClick={() => { setMenuOpen(false); removePost(); }}>삭제</SheetItem>
          </>
        ) : (
          <SheetItem danger onClick={() => { setMenuOpen(false); setReportOpen(true); }}>신고</SheetItem>
        )}
      </BottomSheet>

      <BottomSheet open={reportOpen} title="신고 사유" onClose={() => setReportOpen(false)}>
        {REPORT_REASONS.map((reason) => (
          <SheetItem key={reason} onClick={() => submitReport(reason)}>{reason}</SheetItem>
        ))}
      </BottomSheet>
      
      <BottomSheet open={likersOpen} title="좋아요" onClose={() => setLikersOpen(false)}>
        <div className="max-h-[60vh] overflow-y-auto no-scrollbar">
          {likers === null && <Skeleton className="h-[40px] w-full" />}
          {likers !== null && likers.length === 0 && <EmptyState title="아직 좋아요를 누른 사람이 없어요" />}
          {likers?.map((u) => (
            <UserListItem
              key={u.id}
              user={u}
              onOpen={(id) => {
                setLikersOpen(false);
                onOpenUser(id);
              }}
            />
          ))}
        </div>
      </BottomSheet>
    </div>
  );
}

// 본문 마크다운의 ```코드``` 구간만 코드 블록으로 구분해서 보여준다 (그 외는 일반 문단).
function PostBody({ content }: { content: string }) {
  const parts = content.split(/(```[\s\S]*?```)/g).filter(Boolean);
  return (
    <div className="flex w-full flex-col items-start gap-[10px]">
      {parts.map((part, i) => {
        const isCode = part.startsWith("```");
        if (isCode) {
          const code = part.replace(/^```[^\n]*\n?/, "").replace(/```$/, "");
          return (
            <pre
              key={i}
              className="m-0 w-full overflow-x-auto p-[12px] text-[12px] leading-[16px]"
              style={{ borderRadius: 8, background: "var(--a-color-surface-muted)", color: "var(--a-color-icon)", fontFamily: "monospace" }}
            >
              {code}
            </pre>
          );
        }
        return part.trim() ? (
          <p key={i} className="m-0 w-full whitespace-pre-wrap text-[15px] leading-[20px] font-normal" style={{ color: "var(--a-color-text-primary)" }}>
            {part.trim()}
          </p>
        ) : null;
      })}
    </div>
  );
}

interface CommentRowProps {
  comment: CommentNode;
  depth: number;
  canAccept: boolean;
  acceptedCommentId: string | null;
  editingId: string | null;
  editValue: string;
  onEditValueChange: (v: string) => void;
  onStartEdit: (c: CommentNode) => void;
  onSaveEdit: (id: string) => void;
  onCancelEdit: () => void;
  onDelete: (id: string) => void;
  onAccept: (id: string) => void;
  onReply: (c: CommentNode) => void;
  onOpenUser: (id: string) => void;
}

function CommentRow({
  comment, depth, canAccept, acceptedCommentId, editingId, editValue, onEditValueChange,
  onStartEdit, onSaveEdit, onCancelEdit, onDelete, onAccept, onReply, onOpenUser,
}: CommentRowProps) {
  const isEditing = editingId === comment.id;
  const isAccepted = comment.isAccepted || comment.id === acceptedCommentId;

  return (
    <div className="flex w-full flex-col items-start gap-[10px]" style={depth > 0 ? { paddingLeft: 38 } : undefined}>
      <div className="flex w-full items-start gap-[10px]">
        <button type="button" onClick={() => comment.author && onOpenUser(comment.author.id)} className="shrink-0 border-0 bg-transparent p-0">
          <Avatar src={comment.author?.profileImage} size={depth > 0 ? 24 : 28} />
        </button>
        <div className="flex min-w-px flex-1 flex-col items-start gap-[4px]">
          <span className="flex items-center gap-[6px] text-[12px] leading-[14px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>
            {comment.author?.nickname ?? "알 수 없음"}
            {isAccepted && (
              <span className="inline-flex h-[14px] items-center px-[5px] text-[10px] font-bold" style={{ borderRadius: 3, background: "var(--a-color-surface-inverse)", color: "var(--a-color-on-inverse)" }}>
                채택
              </span>
            )}
          </span>

          {comment.isDeleted ? (
            <p className="m-0 text-[13px] leading-[16px] italic" style={{ color: "var(--a-color-text-secondary)" }}>삭제된 댓글이에요</p>
          ) : comment.isHidden ? (
            <p className="m-0 text-[13px] leading-[16px] italic" style={{ color: "var(--a-color-text-secondary)" }}>숨겨진 댓글이에요</p>
          ) : isEditing ? (
            <div className="flex w-full flex-col gap-[6px]">
              <input
                value={editValue}
                onChange={(e) => onEditValueChange(e.target.value)}
                autoFocus
                className="w-full border border-solid px-[10px] py-[8px] text-[13px] leading-[16px] outline-none"
                style={{ borderColor: "var(--a-color-border)", borderRadius: 8, color: "var(--a-color-text-primary)" }}
              />
              <div className="flex items-center gap-[10px] text-[12px] font-bold">
                <button type="button" onClick={() => onSaveEdit(comment.id)} style={{ color: "var(--a-color-text-primary)" }} className="border-0 bg-transparent p-0">저장</button>
                <button type="button" onClick={onCancelEdit} style={{ color: "var(--a-color-text-secondary)" }} className="border-0 bg-transparent p-0 font-normal">취소</button>
              </div>
            </div>
          ) : (
            <p className="m-0 w-full whitespace-pre-wrap text-[13px] leading-[16px]" style={{ color: "var(--a-color-text-primary)" }}>{comment.content}</p>
          )}

          {!comment.isDeleted && !isEditing && (
            <div className="flex items-center gap-[10px] text-[11px] leading-[13px]" style={{ color: "var(--a-color-text-secondary)" }}>
              <span>{formatTime(comment.createdAt)}</span>
              {depth === 0 && <button type="button" onClick={() => onReply(comment)} className="border-0 bg-transparent p-0 font-bold" style={{ color: "inherit" }}>답글</button>}
              {canAccept && !comment.isMine && (
                <button type="button" onClick={() => onAccept(comment.id)} className="border-0 bg-transparent p-0 font-bold" style={{ color: "var(--a-color-text-primary)" }}>채택</button>
              )}
              {comment.isMine && (
                <>
                  <button type="button" onClick={() => onStartEdit(comment)} className="border-0 bg-transparent p-0" style={{ color: "inherit" }}>수정</button>
                  <button type="button" onClick={() => onDelete(comment.id)} className="border-0 bg-transparent p-0" style={{ color: "var(--a-color-danger)" }}>삭제</button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {comment.replies?.map((reply) => (
        <CommentRow
          key={reply.id}
          comment={reply}
          depth={depth + 1}
          canAccept={canAccept}
          acceptedCommentId={acceptedCommentId}
          editingId={editingId}
          editValue={editValue}
          onEditValueChange={onEditValueChange}
          onStartEdit={onStartEdit}
          onSaveEdit={onSaveEdit}
          onCancelEdit={onCancelEdit}
          onDelete={onDelete}
          onAccept={onAccept}
          onReply={onReply}
          onOpenUser={onOpenUser}
        />
      ))}
    </div>
  );
}

function PostSkeleton() {
  return (
    <div className="flex w-full flex-col items-start gap-[14px]">
      <div className="flex w-full items-center gap-[10px]">
        <Skeleton className="size-[40px]" style={{ borderRadius: "50%" }} />
        <div className="flex flex-1 flex-col gap-[4px]">
          <Skeleton className="h-[14px] w-[90px]" />
          <Skeleton className="h-[11px] w-[120px]" />
        </div>
      </div>
      <Skeleton className="h-[24px] w-[90%]" />
      <Skeleton className="h-[15px] w-full" />
      <Skeleton className="h-[15px] w-[70%]" />
      <Skeleton className="h-[150px] w-full" style={{ borderRadius: 10 }} />
    </div>
  );
}

function CommentSkeleton() {
  return (
    <div className="flex w-full flex-col gap-[14px]" role="status" aria-label="불러오는 중">
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="flex w-full items-start gap-[10px]">
          <Skeleton className="size-[28px]" style={{ borderRadius: "50%" }} />
          <div className="flex flex-1 flex-col gap-[4px]">
            <Skeleton className="h-[12px] w-[70px]" />
            <Skeleton className="h-[13px] w-[85%]" />
          </div>
        </div>
      ))}
    </div>
  );
}

// 투표: 선택지별 득표 비율 막대. 내가 고른 선택지는 굵은 테두리로 표시한다.
function PollView({ poll, onVote }: { poll: Poll; onVote: (index: number) => void }) {
  return (
    <section className="flex w-full flex-col gap-[8px] border border-solid p-[14px]" style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-card)" }} aria-label="투표">
      <h2 className="m-0 text-[15px] leading-[18px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>{poll.question}</h2>
      {poll.options.map((o, i) => {
        const pct = poll.totalVotes ? Math.round((o.count / poll.totalVotes) * 100) : 0;
        return (
          <button
            key={i}
            type="button"
            aria-pressed={o.voted}
            onClick={() => onVote(i)}
            className="relative flex w-full items-center gap-[8px] overflow-hidden border border-solid bg-transparent px-[12px] py-[11px] text-left"
            style={{ borderColor: o.voted ? "var(--a-color-text-primary)" : "var(--a-color-border)", borderWidth: o.voted ? 2 : 1, borderRadius: "var(--a-radius-control)" }}
          >
            <span className="absolute inset-y-0 left-0" style={{ width: `${pct}%`, background: "var(--a-color-surface-muted)" }} aria-hidden />
            <span className={`relative min-w-px flex-1 text-[14px] leading-[17px] ${o.voted ? "font-bold" : "font-normal"}`} style={{ color: "var(--a-color-text-primary)" }}>{o.text}</span>
            <span className="relative shrink-0 text-[12px] leading-[14px]" style={{ color: "var(--a-color-text-secondary)" }}>{o.count}표 · {pct}%</span>
          </button>
        );
      })}
      <span className="text-[12px] leading-[14px]" style={{ color: "var(--a-color-text-secondary)" }}>총 {poll.totalVotes}명 참여</span>
    </section>
  );
}
