// 커뮤니티 익명: 글·댓글·알림 응답 어디에도 작성자를 알 수 있는 값이 없어야 한다
const { setupDb, createUser, api, unlocked, createPost, flush, User } = require("./helpers");
const { assignNumbers } = require("../utils/anonymous");
const { bodyFor, pushNotifications } = require("../utils/push");
const Notification = require("../models/Notification");

setupDb();

const ANON = /^익명 \d+$/;
const comment = (token, postId, body) => api(token).post(`/api/posts/${postId}/comments`).send(body);
// 응답 전체(JSON)에 그 사람을 가리키는 값이 하나도 없는지 확인한다
const expectNoTrace = (body, person, nickname) => {
  const json = JSON.stringify(body);
  expect(json).not.toContain(person.id);
  expect(json).not.toContain(nickname);
  expect(json).not.toContain(person.user.studentId);
};

describe("글 작성자", () => {
  test("목록·상세·홈·검색에서 '익명 N'으로만 보이고 번호가 서로 같다", async () => {
    const author = await createUser({ nickname: "라닌데" });
    const reader = await createUser();
    const post = await createPost(author.token, { title: "익명 테스트" });
    const responses = await Promise.all([
      api(reader.token).get("/api/posts?board=all&cursor="),
      api(reader.token).get("/api/feed"),
      api(reader.token).get(`/api/search?q=${encodeURIComponent("익명")}`),
      api(reader.token).get("/api/posts"), // 기존 클라이언트용 배열 응답
      api(reader.token).get(`/api/posts/${post._id}`),
    ]);
    const cards = responses.map((r) => (Array.isArray(r.body) ? r.body[0] : r.body.items?.[0] ?? r.body));
    cards.forEach((card) => {
      expect(card.author).toEqual({ nickname: expect.stringMatching(ANON) });
      expectNoTrace(card, author, "라닌데");
    });
    expect(new Set(cards.map((c) => c.author.nickname)).size).toBe(1);
  });

  test("같은 사람도 글마다 번호가 따로 정해진다", async () => {
    const author = await createUser();
    for (let i = 0; i < 8; i += 1) await createPost(author.token, { title: `글 ${i}` });
    const { items } = (await api(author.token).get("/api/posts?limit=20")).body;
    expect(new Set(items.map((p) => p.author.nickname)).size).toBeGreaterThan(1);
  });

  test("글 작성·수정·투표 응답에도 작성자가 없다", async () => {
    const author = await createUser({ nickname: "아담스" });
    const voter = await createUser();
    const post = await createPost(author.token, { poll: JSON.stringify({ question: "q", options: ["a", "b"] }) });
    const edited = await unlocked(author).patch(`/api/posts/${post._id}`).send({ title: "수정" });
    const voted = await api(voter.token).post(`/api/posts/${post._id}/poll/vote`).send({ optionIndex: 0 });
    [post, edited.body, voted.body].forEach((body) => expectNoTrace(body, author, "아담스"));
  });

  test("공강모임 참여 응답의 참여자 목록에 작성자가 드러나지 않는다", async () => {
    const author = await createUser({ nickname: "모임장" });
    const guest = await createUser();
    const post = await createPost(author.token, { board: "meeting" });
    const joined = await api(guest.token).post(`/api/posts/${post._id}/join`);
    expect(joined.status).toBe(200);
    expect(joined.body.participants).toEqual([guest.id]);
    expect(joined.body.currentParticipants).toBe(2);
    expectNoTrace(joined.body, author, "모임장");
  });
});

describe("댓글 작성자", () => {
  test("글쓴이는 댓글에서도 글과 같은 번호, 다른 사람은 겹치지 않는 번호로 고정된다", async () => {
    const author = await createUser({ nickname: "글쓴이닉" });
    const a = await createUser({ nickname: "댓글러A" });
    const b = await createUser({ nickname: "댓글러B" });
    const post = await createPost(author.token);
    const created = await comment(a.token, post._id, { content: "1" });
    await comment(author.token, post._id, { content: "2" });
    await comment(b.token, post._id, { content: "3", parentId: created.body[0]._id });
    await comment(a.token, post._id, { content: "4" });

    const tree = (await unlocked(b).get(`/api/posts/${post._id}/comments`)).body;
    const [first, second, fourth] = tree.items;
    const detail = (await api(b.token).get(`/api/posts/${post._id}`)).body;
    expect(second.author).toEqual(detail.author);
    expect(fourth.author).toEqual(first.author);
    const names = [first, second, first.replies[0]].map((c) => c.author.nickname);
    names.forEach((n) => expect(n).toMatch(ANON));
    expect(new Set(names).size).toBe(3);
    expect(first.replies[0].isMine).toBe(true);
    [author, a, b].forEach((u) => expectNoTrace([tree, created.body], u, u.user.nickname));

    // 앞사람이 댓글을 지워도 번호는 바뀌지 않는다
    await unlocked(a).delete(`/api/comments/${first.id}`);
    const after = (await api(b.token).get(`/api/posts/${post._id}/comments`)).body;
    expect(after.items[0].replies[0].author).toEqual(first.replies[0].author);
  });

  test("99명이 넘게 참여해도 번호가 겹치지 않는다", () => {
    const people = Array.from({ length: 150 }, (_, i) => `user-${i}`);
    const numbers = assignNumbers("post", people[0], people);
    expect(new Set(numbers.values()).size).toBe(150);
  });
});

describe("알림", () => {
  test("댓글·답글·채택·모집 알림은 보낸 사람이 '익명 N', 좋아요 알림은 '익명'", async () => {
    const author = await createUser({ nickname: "질문자" });
    const helper = await createUser({ nickname: "답변자", interests: ["sql"] });
    const post = await createPost(author.token, { board: "question", topics: JSON.stringify(["sql"]) });
    const c = await comment(helper.token, post._id, { content: "답변" });
    await comment(author.token, post._id, { content: "감사", parentId: c.body[0]._id });
    await unlocked(author).post(`/api/comments/${c.body[0]._id}/accept`);
    await createPost(author.token, { board: "study", topics: JSON.stringify(["sql"]), recruit: JSON.stringify({ capacity: 3 }) });
    await api(helper.token).post(`/api/posts/${post._id}/like`);
    await flush();

    const toHelper = (await unlocked(helper).get("/api/notifications?limit=20")).body;
    expect(toHelper.items.map((n) => n.type).sort()).toEqual(["accepted", "reply", "study_recruit"]);
    toHelper.items.forEach((n) => expect(n.actor).toEqual({ nickname: expect.stringMatching(ANON) }));
    expectNoTrace(toHelper, author, "질문자");
    expectNoTrace((await unlocked(helper).get("/api/notifications")).body, author, "질문자");

    const toAuthor = (await unlocked(author).get("/api/notifications?limit=20")).body.items;
    const tree = (await api(author.token).get(`/api/posts/${post._id}/comments`)).body;
    expect(toAuthor.find((n) => n.type === "comment").actor).toEqual(tree.items[0].author);
    expect(toAuthor.find((n) => n.type === "like").actor).toEqual({ nickname: "익명" });
    expectNoTrace(toAuthor, helper, "답변자");
  });

  test("스터디 참여 알림은 연락할 수 있게 닉네임을, 공강모임 참여 알림은 '익명'을 보여준다", async () => {
    const host = await createUser();
    const guest = await createUser({ nickname: "참여자닉" });
    const names = {};
    for (const board of ["study", "meeting"]) {
      const post = await createPost(host.token, { board, recruit: JSON.stringify({ capacity: 3 }) });
      await api(guest.token).post(`/api/posts/${post._id}/recruit/join`);
      await flush();
      const note = (await unlocked(host).get("/api/notifications?limit=20")).body.items.find((n) => n.post.id === post._id);
      names[board] = note.actor.nickname;
    }
    expect(names).toEqual({ study: "참여자닉", meeting: "익명" });
  });

  test("푸시에는 어느 글인지 알 수 있는 내용이 없다", async () => {
    const note = { sender: "x", post: "p", commentContent: "비밀 댓글", actorCount: 2, message: "도배" };
    for (const type of ["comment", "reply", "accepted", "like", "dislike", "scrap", "join", "leave"]) {
      const body = bodyFor({ ...note, type }, "보낸사람");
      expect(body).toMatch(/^내 (커뮤니티|모집글)/);
      expect(body).not.toMatch(/비밀 댓글|보낸사람/);
    }
    // 피드는 실명 공간이라 그대로
    expect(bodyFor({ ...note, type: "comment", feed: "f" }, "보낸사람")).toBe('보낸사람님이 피드에 "비밀 댓글"라는 댓글을 남겼어요.');
    await pushNotifications(await Notification.find()); // VAPID 키가 없으면 조용히 끝난다
  });
});

// 계정에 들어온 사람(인증 없음)에게는 내 글이 남의 글과 똑같이 보여야 한다
describe("인증하지 않으면 내 글인지 알 수 없다", () => {
  // 글마다 다른 값(id·시각·번호 등)만 빼고 비교한다
  const shape = ({ id, title, createdAt, updatedAt, author, ...rest }) => rest;
  const seen = async (reader, post) => shape((await api(reader.token).get(`/api/posts/${post._id}`)).body);

  test.each([
    ["자유글", {}],
    ["스터디 모집글", { board: "study", recruit: JSON.stringify({ capacity: 4 }) }],
    ["공강모임", { board: "meeting", recruit: JSON.stringify({ capacity: 4 }) }],
  ])("%s 상세가 남의 글과 똑같다", async (_name, body) => {
    const me = await createUser();
    const other = await createUser();
    const [mine, theirs] = [await createPost(me.token, body), await createPost(other.token, body)];
    expect(await seen(me, mine)).toEqual(await seen(me, theirs));
    expect((await unlocked(me).get(`/api/posts/${mine._id}`)).body.isMine).toBe(true);
    expect((await unlocked(me).get(`/api/posts/${theirs._id}`)).body.isMine).toBe(false);
  });

  test("댓글도 내 것인지 표시하지 않는다", async () => {
    const me = await createUser();
    const post = await createPost((await createUser()).token);
    await comment(me.token, post._id, { content: "내 댓글" });
    const mine = async (client) => (await client.get(`/api/posts/${post._id}/comments`)).body.items[0].isMine;
    expect(await mine(api(me.token))).toBe(false);
    expect(await mine(unlocked(me))).toBe(true);
  });

  test("수정·삭제·채택·모집 변경은 내 글이든 남의 글이든 같은 오류로 막힌다", async () => {
    const me = await createUser();
    const other = await createUser();
    const body = { board: "study", recruit: JSON.stringify({ capacity: 4 }) };
    const attempts = async (owner) => {
      const post = await createPost(owner.token, body);
      const [c] = (await comment(owner.token, post._id, { content: "댓글" })).body;
      const client = api(me.token);
      const results = await Promise.all([
        client.patch(`/api/posts/${post._id}`).send({ title: "x" }),
        client.delete(`/api/posts/${post._id}`),
        client.patch(`/api/posts/${post._id}/recruit`).send({ status: "closed" }),
        client.patch(`/api/comments/${c._id}`).send({ content: "x" }),
        client.delete(`/api/comments/${c._id}`),
        client.post(`/api/comments/${c._id}/accept`),
        client.delete(`/api/posts/${post._id}/comments/${c._id}`),
      ]);
      return results.map((r) => [r.status, r.body.message]);
    };
    const mine = await attempts(me);
    expect(new Set(mine.map(([status]) => status))).toEqual(new Set([403]));
    expect(mine).toEqual(await attempts(other));
  });

  test("나만 보기로 올린 예전 글은 인증해야 목록에 나온다", async () => {
    const me = await createUser();
    await createPost(me.token, { visibility: "private", title: "나만" });
    const titles = async (client) => (await client.get("/api/posts?limit=20")).body.items.map((p) => p.title);
    expect(await titles(api(me.token))).toEqual([]);
    expect(await titles(unlocked(me))).toEqual(["나만"]);
  });

  test("내 글에 온 알림은 개수만 알려주고, '모두 읽음'으로도 읽음 처리되지 않는다", async () => {
    const me = await createUser();
    const other = await createUser();
    const post = await createPost(me.token, { title: "내가 쓴 익명 글" });
    await comment(other.token, post._id, { content: "안녕" });
    await api(other.token).post(`/api/posts/${post._id}/like`);
    await api(other.token).post(`/api/users/${me.id}/follow`);
    await Notification.create({ recipient: me.id, sender: other.id, type: "adminWarning", post: post._id, message: "도배" });
    await flush();

    const locked = (await api(me.token).get("/api/notifications?limit=20")).body;
    expect(locked.items.map((n) => n.type)).toEqual(["adminWarning", "follow"]);
    expect(locked.items[0]).toMatchObject({ post: null, message: "도배" });
    expect(locked.locked).toEqual({ unread: 2 });
    for (const body of [locked, (await api(me.token).get("/api/notifications")).body]) {
      expect(JSON.stringify(body)).not.toContain(post._id);
      expect(JSON.stringify(body)).not.toContain("내가 쓴 익명 글");
    }

    await api(me.token).patch("/api/notifications/read-all");
    expect((await api(me.token).get("/api/notifications/unread-count")).body.count).toBe(2);
    const open = (await unlocked(me).get("/api/notifications?limit=20")).body;
    expect(open.items).toHaveLength(4);
    expect(open.locked).toBeNull();
  });
});

test("좋아요·투표·스크랩을 누가 했는지 알려주지 않는다", async () => {
  const author = await createUser();
  const fan = await createUser({ nickname: "팬닉" });
  const post = await createPost(author.token, { poll: JSON.stringify({ question: "q", options: ["a", "b"] }) });
  await api(fan.token).post(`/api/posts/${post._id}/like`);
  await api(fan.token).post(`/api/posts/${post._id}/poll/vote`).send({ optionIndex: 0 });
  await api(fan.token).post(`/api/posts/${post._id}/scrap`);
  const scrapped = await api(author.token).post(`/api/posts/${post._id}/scrap`);
  const [legacy] = (await api(author.token).get("/api/posts")).body;
  expect(legacy.likes).toHaveLength(1); // 인원수는 그대로
  expect(legacy.poll.options[0].votes).toHaveLength(1);
  expectNoTrace([scrapped.body, legacy], fan, "팬닉");
  expect((await api(author.token).get(`/api/posts/${post._id}/likes`)).status).toBe(404);
});

describe("관리자", () => {
  test("신고 처리 화면에서는 실제 작성자를 볼 수 있다", async () => {
    const author = await createUser({ nickname: "신고대상" });
    const admin = await createUser({ isAdmin: true });
    const post = await createPost(author.token);
    await api(admin.token).post("/api/reports").send({ targetType: "post", targetId: post._id, reason: "기타" });
    const [report] = (await api(admin.token).get("/api/reports")).body;
    const target = await api(admin.token).get(`/api/reports/${report._id}/target`);
    expect(target.body.post.author).toMatchObject({ _id: author.id, nickname: "신고대상" });
  });
});

test("다른 사람 프로필은 커뮤니티 글 수를 알려주지 않는다", async () => {
  const author = await createUser();
  const other = await createUser();
  await createPost(author.token);
  expect((await api(other.token).get(`/api/users/${author.id}`)).body.postCount).toBeNull();
  // 나도 인증한 뒤에만 볼 수 있다. 숫자가 바뀔 때 올라온 글을 맞춰 보면 내 글이 드러난다
  expect((await api(author.token).get(`/api/users/${author.id}`)).body.postCount).toBeNull();
  expect((await api(author.token).get("/api/users/me")).body.counts.posts).toBeNull();
  expect((await unlocked(author).get("/api/users/me")).body.counts.posts).toBe(1);
  expect((await unlocked(author).get(`/api/users/${author.id}`)).body.postCount).toBe(1);
  expect((await User.findById(author.id)).postCount).toBe(1);
});
