import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import api from "@/api";
import { meApi, notificationApi } from "@/api/aplan";
import type { ChatTarget, GroupChat } from "@/api/chat";
import { BottomTabBar, type MainTab } from "@/aplan/components/BottomTabBar";
import { HomeScreen } from "@/aplan/screens/HomeScreen";
import { CommunityScreen } from "@/aplan/screens/CommunityScreen";
import { SearchScreen } from "@/aplan/screens/SearchScreen";
import { MyScreen } from "@/aplan/screens/MyScreen";
import type { FollowTab } from "@/aplan/screens/FollowListScreen";
import { EmptyState } from "@/aplan/components/States";
import { ActivityUnlockHost } from "@/aplan/components/ActivityUnlockHost";
import { OnboardingScreen } from "@/aplan/screens/OnboardingScreen";
import type { BoardKey } from "@/constants/boards";
import type { TopicKey } from "@/constants/topics";
import "@/styles/aplan-tokens.css";
import { resyncPush } from "@/utils/webPush";

// ── 처음 화면(홈·검색·커뮤니티·MY 탭)에 필요 없는 화면은 따로 떼어 나중에 받는다 ──
// 앱을 켤 때 받는 JS가 줄어 첫 화면이 빨리 뜬다. 첫 화면이 뜬 뒤 쉬는 시간에 미리 받아두고(prefetchScreens),
// 서비스 워커도 전부 캐시하므로 실제로 화면을 열 때 기다리는 일은 거의 없다.
const screenLoaders = {
  NotificationScreen: () => import("@/aplan/screens/NotificationScreen").then((m) => ({ default: m.NotificationScreen })),
  PostDetailScreen: () => import("@/aplan/screens/PostDetailScreen").then((m) => ({ default: m.PostDetailScreen })),
  WriteScreen: () => import("@/aplan/screens/WriteScreen").then((m) => ({ default: m.WriteScreen })),
  SettingsScreen: () => import("@/aplan/screens/SettingsScreen").then((m) => ({ default: m.SettingsScreen })),
  ProfileScreen: () => import("@/aplan/screens/ProfileScreen").then((m) => ({ default: m.ProfileScreen })),
  FeedWriteScreen: () => import("@/aplan/screens/FeedWriteScreen").then((m) => ({ default: m.FeedWriteScreen })),
  FeedDetailScreen: () => import("@/aplan/screens/FeedDetailScreen").then((m) => ({ default: m.FeedDetailScreen })),
  ChatListScreen: () => import("@/aplan/screens/ChatListScreen").then((m) => ({ default: m.ChatListScreen })),
  ChatRoomScreen: () => import("@/aplan/screens/ChatRoomScreen").then((m) => ({ default: m.ChatRoomScreen })),
  GroupChatPickerScreen: () => import("@/aplan/screens/GroupChatPickerScreen").then((m) => ({ default: m.GroupChatPickerScreen })),
  EditProfileScreen: () => import("@/aplan/screens/EditProfileScreen").then((m) => ({ default: m.EditProfileScreen })),
  FollowListScreen: () => import("@/aplan/screens/FollowListScreen").then((m) => ({ default: m.FollowListScreen })),
};
const NotificationScreen = lazy(screenLoaders.NotificationScreen);
const PostDetailScreen = lazy(screenLoaders.PostDetailScreen);
const WriteScreen = lazy(screenLoaders.WriteScreen);
const SettingsScreen = lazy(screenLoaders.SettingsScreen);
const ProfileScreen = lazy(screenLoaders.ProfileScreen);
const FeedWriteScreen = lazy(screenLoaders.FeedWriteScreen);
const FeedDetailScreen = lazy(screenLoaders.FeedDetailScreen);
const ChatListScreen = lazy(screenLoaders.ChatListScreen);
const ChatRoomScreen = lazy(screenLoaders.ChatRoomScreen);
const GroupChatPickerScreen = lazy(screenLoaders.GroupChatPickerScreen);
const EditProfileScreen = lazy(screenLoaders.EditProfileScreen);
const FollowListScreen = lazy(screenLoaders.FollowListScreen);

let prefetched = false;
function prefetchScreens() {
  if (prefetched) return;
  prefetched = true;
  const run = () => Object.values(screenLoaders).forEach((load) => load().catch(() => {}));
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
  if (idle) idle(run);
  else setTimeout(run, 1500);
}

// 떼어낸 화면을 처음 열 때 잠깐 보이는 빈 화면 (배경색만)
function ScreenFallback() {
  return <div className="h-dvh w-full" style={{ background: "var(--a-color-bg)" }} aria-busy="true" />;
}

type WriteTarget = { mode: "create"; board: BoardKey | null } | { mode: "edit"; postId: string };

// 채팅은 탭 위에 쌓이는 화면: 목록 → 대화방 / 단체 만들기 / 친구 초대
type ChatView =
  | { view: "list" }
  | { view: "room"; target: ChatTarget }
  | { view: "create" }
  | { view: "invite"; chat: GroupChat };

// 프로필 쪽 화면은 서로 타고 들어갈 수 있어서(프로필 → 팔로워 목록 → 다른 프로필 → 피드 …) 스택으로 쌓고
// 뒤로 가기는 하나씩 꺼낸다. 맨 위 화면만 그린다.
type StackView =
  | { view: "user"; userId: string }
  | { view: "follows"; userId: string; tab: FollowTab }
  | { view: "feed"; feedId: string };

const UNREAD_POLL_MS = 30_000;

interface MainShellProps {
  initialTab?: MainTab;
}

// A안 메인 화면 틀: 탭별 화면 + 하단 탭바(홈·검색·커뮤니티·알림·MY).
// 미읽음 알림·메시지 수는 탭 진입 시와 30초 간격으로 새로 불러온다(실시간 푸시는 범위 밖).
export function MainShell(props: MainShellProps) {
  useEffect(prefetchScreens, []);
  // 상태는 MainShellInner가 갖고 있고, 떼어낸 화면을 받는 동안에도 그대로 유지된다
  return (
    <>
      <Suspense fallback={<ScreenFallback />}>
        <MainShellInner {...props} />
      </Suspense>
      <ActivityUnlockHost />
    </>
  );
}

function MainShellInner({ initialTab = "home" }: MainShellProps) {
  // 알림은 탭이 아니라 홈 알림 버튼으로 여는 화면이다 (개발 미리보기의 initialTab="notifications"도 이쪽으로 연다)
  const [tab, setTab] = useState<MainTab>(initialTab === "notifications" ? "home" : initialTab);
  // 검색 "취소"로 돌아갈 직전 탭 (검색 외의 탭만 기억한다)
  const [prevTab, setPrevTab] = useState<MainTab>("home");
  const lastTab = useRef<MainTab>(tab);
  useEffect(() => {
    if (lastTab.current !== tab && lastTab.current !== "search") setPrevTab(lastTab.current);
    lastTab.current = tab;
  }, [tab]);
  const [notificationsOpen, setNotificationsOpen] = useState(initialTab === "notifications");
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  // 탭 위에 쌓이는 상세 화면(A-09). null이면 탭 콘텐츠를 그대로 보여준다.
  const [openPostId, setOpenPostId] = useState<string | null>(null);
  // 상세 위에 또 쌓이는 글쓰기/수정 화면
  const [writeTarget, setWriteTarget] = useState<WriteTarget | null>(null);
  // 홈 피드(사진 필수 게시물) 올리기
  const [feedWriting, setFeedWriting] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  // 마이페이지 > 관심 기술 "수정": A-03 온보딩을 edit 모드로 다시 연다
  const [editingInterests, setEditingInterests] = useState<TopicKey[] | null>(null);
  const [myScreenKey, setMyScreenKey] = useState(0);
  const [homeKey, setHomeKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chatView, setChatView] = useState<ChatView | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  // 프로필·팔로우 목록·피드 상세 스택. 커뮤니티 글(openPost)을 열면 스택을 비운다 —
  // 글 상세는 스택 아래에 그려져서, 스택이 남아 있으면 글이 가려지기 때문
  const [stack, setStack] = useState<StackView[]>([]);
  const push = (v: StackView) => setStack((s) => [...s, v]);
  const pop = () => setStack((s) => s.slice(0, -1));
  const openPost = (id: string) => {
    setStack([]);
    setOpenPostId(id);
  };
  const openUser = (userId: string) => push({ view: "user", userId });
  const openFeed = (feedId: string) => push({ view: "feed", feedId });
  const openFollows = (userId: string, tab: FollowTab) => push({ view: "follows", userId, tab });
  const top = stack[stack.length - 1];

  // 채팅 화면은 내 id가 있어야 말풍선 좌우를 정할 수 있어서, 처음 채팅을 열 때 한 번 불러온다.
  useEffect(() => {
    if (chatView && !myId) meApi.get().then((me) => setMyId(me.id)).catch(() => setChatView(null));
  }, [chatView, myId]);

  // 푸시 알림을 눌러 들어온 경우 알림 화면을 연다.
  // 앱이 꺼져 있었으면 주소(?open=notifications)로, 이미 열려 있었으면 서비스 워커 메시지로 온다 (src/sw.ts).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("open") === "notifications") {
      setNotificationsOpen(true);
      params.delete("open");
      const qs = params.toString();
      window.history.replaceState(window.history.state, "", window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash);
    }
    resyncPush();
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "open-notifications") setNotificationsOpen(true);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      notificationApi.unreadCount().then((n) => !cancelled && setUnreadNotifications(n)).catch(() => {});
      api.get<{ count: number }>("/chat/unread-count").then((r) => !cancelled && setUnreadMessages(r.data.count)).catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, UNREAD_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tab, chatView, notificationsOpen]);

  // 탭 위에 다른 화면이 하나라도 열려 있는지 (홈 화면이 다시 보이게 될 때 새로고침할 거리를 판단한다)
  const overlayOpen = Boolean(feedWriting || writeTarget || editingInterests || editingProfile || top || openPostId || chatView || settingsOpen || notificationsOpen);

  let content: ReactNode;
  switch (tab) {
    case "home":
      content = (
        <HomeScreen
          key={homeKey}
          active={!overlayOpen}
          unreadMessages={unreadMessages}
          unreadNotifications={unreadNotifications}
          onOpenFeed={openFeed}
          onOpenUser={openUser}
          onWriteFeed={() => setFeedWriting(true)}
          onOpenMessages={() => setChatView({ view: "list" })}
          onOpenNotifications={() => setNotificationsOpen(true)}
        />
      );
      break;
    case "community":
      content = (
        <CommunityScreen
          onOpenPost={openPost}
          onOpenSearch={() => setTab("search")}
          onWrite={(board) => setWriteTarget({ mode: "create", board })}
        />
      );
      break;
    case "search":
      content = (
        <SearchScreen onOpenPost={openPost} onOpenUser={openUser} onBack={() => setTab(prevTab === "search" ? "home" : prevTab)} />
      );
      break;
    case "my":
      content = (
        <MyScreen
          onOpenPost={openPost}
          onOpenFeed={openFeed}
          onEditProfile={() => setEditingProfile(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenFollows={openFollows}
          onEditInterests={setEditingInterests}
          key={myScreenKey}
        />
      );
      break;
    default:
      // 도달할 일 없음: 모든 탭 구현됨 (타입 좁히기용 안전망)
      content = (
        <main className="flex flex-1 items-center justify-center px-[20px]">
          <EmptyState title="준비 중인 화면이에요" />
        </main>
      );
  }

  // 탭 위에 쌓이는 화면 (없으면 null)
  const overlay: ReactNode = (() => {
  if (feedWriting) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <FeedWriteScreen
          onBack={() => setFeedWriting(false)}
          onDone={() => {
            setFeedWriting(false);
            setHomeKey((k) => k + 1); // 새 피드가 맨 위에 보이게 홈을 새로 불러온다
            setTab("home");
          }}
        />
      </div>
    );
  }

  if (writeTarget) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <WriteScreen
          initialBoard={writeTarget.mode === "create" ? writeTarget.board : undefined}
          editPostId={writeTarget.mode === "edit" ? writeTarget.postId : undefined}
          onBack={() => setWriteTarget(null)}
          onDone={(postId) => {
            const wasEditing = writeTarget.mode === "edit";
            setWriteTarget(null);
            if (wasEditing) setOpenPostId(postId);
            else {
              setTab("community");
              setOpenPostId(null);
            }
          }}
        />
      </div>
    );
  }

  if (editingInterests) {
    return (
      <OnboardingScreen
        mode="edit"
        initialInterests={editingInterests}
        onBack={() => setEditingInterests(null)}
        onDone={() => {
          setEditingInterests(null);
          setMyScreenKey((k) => k + 1); // 저장한 관심 기술로 마이페이지를 다시 불러온다
        }}
      />
    );
  }

  if (editingProfile) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <EditProfileScreen onBack={() => setEditingProfile(false)} onDone={() => setEditingProfile(false)} />
      </div>
    );
  }

  if (top) {
    // key: 같은 종류 화면이 연달아 쌓여도(프로필 → 다른 프로필) 새로 마운트되게
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        {top.view === "user" ? (
          <ProfileScreen
            key={`user-${stack.length}-${top.userId}`}
            userId={top.userId}
            onBack={pop}
            onOpenFeed={openFeed}
            onOpenFollows={openFollows}
          />
        ) : top.view === "follows" ? (
          <FollowListScreen
            key={`follows-${stack.length}-${top.userId}`}
            userId={top.userId}
            initialTab={top.tab}
            onBack={pop}
            onOpenUser={openUser}
          />
        ) : (
          <FeedDetailScreen key={`feed-${stack.length}-${top.feedId}`} feedId={top.feedId} onBack={pop} onOpenUser={openUser} />
        )}
      </div>
    );
  }

  if (openPostId) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <PostDetailScreen
          postId={openPostId}
          onBack={() => setOpenPostId(null)}
          onEditPost={(id) => setWriteTarget({ mode: "edit", postId: id })}
        />
      </div>
    );
  }

  if (chatView) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        {!myId ? null : chatView.view === "list" ? (
          <ChatListScreen
            myId={myId}
            onBack={() => setChatView(null)}
            onOpenRoom={(target) => setChatView({ view: "room", target })}
            onCreateGroup={() => setChatView({ view: "create" })}
          />
        ) : chatView.view === "room" ? (
          <ChatRoomScreen
            key={chatView.target.kind === "direct" ? chatView.target.user._id : chatView.target.chat._id}
            myId={myId}
            target={chatView.target}
            onBack={() => setChatView({ view: "list" })}
            onOpenUser={openUser}
            onInvite={(chat) => setChatView({ view: "invite", chat })}
          />
        ) : (
          <GroupChatPickerScreen
            mode={chatView.view === "invite" ? { kind: "invite", chat: chatView.chat } : { kind: "create" }}
            onBack={() => setChatView(chatView.view === "invite" ? { view: "room", target: { kind: "group", chat: chatView.chat } } : { view: "list" })}
            onCreated={(target) => setChatView({ view: "room", target })}
            onInvited={(chat) => setChatView({ view: "room", target: { kind: "group", chat } })}
          />
        )}
      </div>
    );
  }

  if (settingsOpen) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <SettingsScreen onBack={() => setSettingsOpen(false)} />
      </div>
    );
  }

  if (notificationsOpen) {
    return (
      <div className="a-screen flex h-dvh flex-col overflow-hidden">
        <NotificationScreen onBack={() => setNotificationsOpen(false)} onOpenPost={openPost} onOpenFeed={openFeed} onOpenUser={openUser} />
      </div>
    );
  }

  return null;
  })();

  // 홈 탭은 위에 다른 화면(피드 상세, 프로필 등)이 열려도 언마운트하지 않고 숨겨만 둔다.
  // 그래야 돌아왔을 때 목록을 다시 불러오지 않고 보던 스크롤 위치 그대로 이어서 볼 수 있다.
  // (다른 탭은 기존처럼 언마운트: 검색·커뮤니티는 스와이프 뒤로가기 핸들러를 등록해서 숨긴 채 두면 위 화면의 뒤로가기를 가로채고,
  //  MY는 돌아올 때 프로필 수정 내용을 다시 불러와야 한다)
  if (overlay && tab !== "home") return overlay;
  return (
    <>
      <div
        className="a-screen flex h-dvh flex-col overflow-hidden"
        aria-hidden={overlay ? true : undefined}
        // display:none은 스크롤 위치를 잃으므로, 자리를 유지한 채 안 보이게만 한다
        style={overlay ? { position: "fixed", inset: 0, visibility: "hidden", pointerEvents: "none" } : undefined}
      >
        {content}
        <BottomTabBar active={tab} onChange={setTab} />
      </div>
      {overlay}
    </>
  );
}
