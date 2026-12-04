import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Bell, BellOff, ChevronLeft, Plus, Send } from "lucide-react";
import { feedPostApi, storyApi, tagAlertApi } from "@/api/aplan";
import type { FeedItem, StoryTrayItem } from "@/types/aplan";
import { IconButton } from "@/aplan/components/IconButton";
import { FeedCard } from "@/aplan/components/FeedCard";
import { FeedStoryViewer } from "@/aplan/components/FeedStoryViewer";
import { StoryTray } from "@/aplan/components/StoryTray";
import { StoryViewer } from "@/aplan/components/StoryViewer";
import { EmptyState, ErrorState, PostCardSkeleton, PostListSkeleton } from "@/aplan/components/States";
import { useInfiniteList } from "@/aplan/hooks/useInfiniteList";
import { useFeedActions } from "@/aplan/hooks/useFeedActions";
import { alertDialog, confirmDialog } from "@/aplan/components/Dialog";
import { FeedEditScreen } from "@/aplan/screens/FeedEditScreen";
import "@/styles/aplan-tokens.css";

// 스토리 편집기(손가락 확대·회전)는 스토리를 올릴 때만 받는다 — 첫 화면 JS를 가볍게
const StoryAdd = lazy(() => import("@/aplan/components/StoryAdd").then((m) => ({ default: m.StoryAdd })));

interface HomeScreenProps {
  /** false면 위에 다른 화면(피드 상세 등)이 덮여 있어 숨겨진 상태. 다시 true가 되면 열어봤던 피드만 새로고침한다 */
  active?: boolean;
  unreadMessages: number;
  unreadNotifications: number;
  onOpenFeed: (id: string) => void;
  onOpenUser: (id: string) => void;
  onWriteFeed: () => void;
  onOpenMessages: () => void;
  onOpenNotifications: () => void;
}

// A-04 홈 (Figma 2:174). 주제 칩 + 피드(팔로잉·팔로워의 사진/글 게시물, 최신순). 커뮤니티 글과는 별개 데이터(/api/feeds)다.
// 상태바는 제외, 하단 탭바는 MainShell이 그린다.
export function HomeScreen({ active = true, unreadMessages, unreadNotifications, onOpenFeed, onOpenUser, onWriteFeed, onOpenMessages, onOpenNotifications }: HomeScreenProps) {
  // 보고 있는 #태그(null이면 전체)와 알림을 받는 태그 목록
  const [tag, setTag] = useState<string | null>(null);
  const [alertTags, setAlertTags] = useState<string[]>([]);
  const [alertBusy, setAlertBusy] = useState(false);

  // 스토리: 상단 줄(내 스토리 + 팔로우하는 사람들) / 보는 중(트레이 인덱스) / 올리는 중
  const [tray, setTray] = useState<StoryTrayItem[]>([]);
  const [viewerStart, setViewerStart] = useState<number | null>(null);
  // + 를 눌러 갤러리에서 고른 사진 (StoryTray의 투명 파일 입력창이 선택창을 연다). 고르면 올리기 화면이 뜬다.
  const [storyFile, setStoryFile] = useState<File | null>(null);
  const loadTray = () => storyApi.tray().then(setTray).catch(() => {});
  useEffect(() => {
    loadTray();
  }, []);
  // 뷰어는 스토리가 있는 사람만 순서대로 넘긴다
  const viewable = tray.filter((t) => t.count > 0 && t.user);
  const openStory = (trayIndex: number) => {
    const id = tray[trayIndex]?.user?.id;
    const at = viewable.findIndex((t) => t.user?.id === id);
    if (at >= 0) setViewerStart(at);
  };

  useEffect(() => {
    tagAlertApi.list().then(setAlertTags).catch(() => {});
  }, []);

  const feed = useInfiniteList((cursor) => feedPostApi.list(tag, cursor), [tag]);
  const { toggleLike, patch } = useFeedActions(feed.setItems);

  // 홈은 상세 화면이 열려도 언마운트되지 않고(MainShell) 스크롤 위치를 유지한다.
  // 대신 돌아왔을 때 열어봤던 피드의 좋아요·댓글 수를 다시 받아오고, 삭제됐거나 볼 수 없게 됐으면 목록에서 뺀다.
  const openedFeedId = useRef<string | null>(null);
  const openFeed = (id: string) => {
    openedFeedId.current = id;
    onOpenFeed(id);
  };
  useEffect(() => {
    const id = openedFeedId.current;
    if (!active || !id) return;
    openedFeedId.current = null;
    feedPostApi
      .get(id)
      .then((fresh) => patch(id, fresh))
      .catch((err) => {
        const status = err?.response?.status;
        if (status === 403 || status === 404) feed.setItems((prev) => prev.filter((f) => f.id !== id));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // 사진을 눌러 연 전체화면 뷰어: 어떤 피드의 몇 번째 사진인지 (그 피드의 사진만 넘겨 본다)
  const [photoViewer, setPhotoViewer] = useState<{ feedId: string; imageIndex: number } | null>(null);
  const viewerFeed = photoViewer ? feed.items.find((f) => f.id === photoViewer.feedId) : undefined;

  // 내 피드 ⋯ 메뉴: 수정(글만) / 삭제
  const [editing, setEditing] = useState<FeedItem | null>(null);
  const removeFeed = async (item: FeedItem) => {
    if (!(await confirmDialog({ title: "이 피드를 삭제할까요?", message: "삭제하면 되돌릴 수 없어요.", confirmText: "삭제", danger: true }))) return;
    try {
      await feedPostApi.remove(item.id);
      feed.setItems((prev) => prev.filter((f) => f.id !== item.id));
    } catch (err: any) {
      alertDialog(err?.response?.data?.message || "삭제하지 못했어요.");
    }
  };

  const subscribed = tag !== null && alertTags.includes(tag);
  const toggleAlert = () => {
    if (!tag || alertBusy) return;
    setAlertBusy(true);
    (subscribed ? tagAlertApi.remove(tag) : tagAlertApi.add(tag))
      .then(setAlertTags)
            .catch((err) => alertDialog(err?.response?.data?.message || "알림을 바꾸지 못했어요."))
      .finally(() => setAlertBusy(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 2:97 헤더: 로고 + [메시지] [알림] */}
      <header className="flex w-full shrink-0 items-center gap-[16px] px-[20px] py-[12px]">
        <h1 className="m-0 text-[26px] leading-[31px] font-bold whitespace-nowrap" style={{ color: "var(--a-color-text-primary)" }}>
          Big Ding
        </h1>
        <span className="min-w-px flex-1" aria-hidden />
        <IconButton icon={Plus} label="피드 올리기" size={24} onClick={onWriteFeed} />
        <IconButton icon={Send} label="메시지" size={24} badge={unreadMessages} onClick={onOpenMessages} />
        <IconButton icon={Bell} label="알림" size={24} badge={unreadNotifications} onClick={onOpenNotifications} />
      </header>

      {/* 2:181 Body (스크롤) */}
      <main className="flex min-h-0 w-full flex-1 flex-col items-start gap-[16px] overflow-y-auto px-[20px] py-[12px]">
        <StoryTray items={tray} onOpen={openStory} onPickPhoto={setStoryFile} />

        {tag && (
          <div className="flex w-full shrink-0 items-center gap-[8px]">
            <button
              type="button"
              onClick={() => setTag(null)}
              aria-label="태그 필터 해제, 전체 피드 보기"
              className="flex size-[24px] shrink-0 items-center justify-center border-0 bg-transparent p-0"
            >
              <ChevronLeft size={22} strokeWidth={1.5} style={{ color: "var(--a-color-text-primary)" }} aria-hidden />
            </button>
            <h2 className="m-0 min-w-px flex-1 text-[17px] leading-[20px] font-bold" style={{ color: "var(--a-color-text-primary)" }}>#{tag}</h2>
            <button
              type="button"
              onClick={toggleAlert}
              disabled={alertBusy}
              aria-pressed={subscribed}
              className="flex items-center gap-[4px] border border-solid bg-transparent px-[12px] py-[6px] text-[12px] leading-[14px] font-[500] disabled:opacity-50"
              style={{ borderColor: "var(--a-color-border)", borderRadius: "var(--a-radius-pill)", color: "var(--a-color-text-primary)" }}
            >
              {subscribed ? <BellOff size={14} strokeWidth={1.5} aria-hidden /> : <Bell size={14} strokeWidth={1.5} aria-hidden />}
              {subscribed ? "알림 끄기" : "알림 받기"}
            </button>
          </div>
        )}

        {/* 피드 목록 */}
        {feed.status === "loading" && <PostListSkeleton />}
        {feed.status === "error" && <ErrorState message={feed.error ?? undefined} onRetry={feed.reload} />}
        {feed.status === "ready" && feed.items.length === 0 && (
          <EmptyState title={tag ? `#${tag} 피드가 아직 없어요` : "아직 올라온 피드가 없어요"} description="팔로우한 사람과 나를 팔로우한 사람의 피드가 여기에 보여요" action={{ label: "피드 올리기", onClick: onWriteFeed }} />
        )}
        {feed.status === "ready" &&
          feed.items.map((item) => (
            <FeedCard
              key={item.id}
              feed={item}
              onOpen={openFeed}
              onOpenUser={onOpenUser}
              onTagClick={setTag}
              onToggleLike={toggleLike}
              onEdit={setEditing}
              onDelete={removeFeed}
              onImageClick={(imageIndex) => setPhotoViewer({ feedId: item.id, imageIndex })}
            />
          ))}
        {feed.loadingMore && <PostCardSkeleton />}
        {feed.hasMore && <div ref={feed.sentinelRef} className="h-px w-full shrink-0" aria-hidden />}
      </main>
      {viewerStart !== null && viewable.length > 0 && (
        <StoryViewer
          users={viewable}
          startIndex={viewerStart}
          onClose={(changed) => {
            setViewerStart(null);
            if (changed) loadTray();
          }}
        />
      )}
      {photoViewer && viewerFeed && (
        <FeedStoryViewer
          feeds={[viewerFeed]}
          startFeedIndex={0}
          startImageIndex={photoViewer.imageIndex}
          onClose={() => setPhotoViewer(null)}
          onToggleLike={toggleLike}
          onOpenUser={onOpenUser}
          onOpenComments={(id) => { setPhotoViewer(null); openFeed(id); }}
        />
      )}
      {editing && (
        <FeedEditScreen
          feed={editing}
          onBack={() => setEditing(null)}
          onSaved={(updated) => {
            patch(updated.id, { content: updated.content, tags: updated.tags, images: updated.images });
            setEditing(null);
          }}
        />
      )}
      {storyFile && (
        <Suspense fallback={<div className="fixed inset-0 z-[70]" style={{ background: "#000" }} aria-busy="true" />}>
        <StoryAdd
          initialFile={storyFile}
          onClose={() => setStoryFile(null)}
          onPosted={() => {
            setStoryFile(null);
            loadTray();
          }}
        />
        </Suspense>
      )}
    </div>
  );
}
