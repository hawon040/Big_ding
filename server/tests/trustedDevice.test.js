// 인증 기기를 등록한 계정의 로그인 정보가 털렸을 때, 해커가 이것저것 해 보고도 어떤 글이 내 글인지 알 수 없어야 한다.
// 해커는 훔친 계정과 자기 계정을 함께 쓰면서 "내 글"과 "남의 글"에서 반응이 다른 곳을 찾는다고 본다.
const jwt = require("jsonwebtoken");
const { setupDb, createUser, api, unlocked, registerDevice, createPost, flush, User, Post } = require("./helpers");
const { pickSubscriptions } = require("../utils/push");
const { issueDeviceToken, loadTrust } = require("../utils/trustedDevice");

setupDb();

const ANON = /^익명 \d+$/;
const MEETING = { board: "meeting", topics: JSON.stringify(["sql"]), recruit: JSON.stringify({ capacity: 5 }) };
const comment = (client, postId, body) => client.post(`/api/posts/${postId}/comments`).send(body);
const tree = async (client, postId) => (await client.get(`/api/posts/${postId}/comments`)).body.items;

const ownerOf = async (postId) => {
  const id = String((await Post.findById(postId)).author);
  return { id, token: jwt.sign({ id }, process.env.JWT_SECRET) };
};

// 피해자(기기 등록함), 피해자의 글, 다른 사람의 글, 해커가 훔친 로그인으로 보내는 요청
const setup = async (body = {}) => {
  const victim = await createUser({ interests: ["sql"] });
  const phone = await registerDevice(victim);
  const mine = await createPost(victim.token, body);
  const theirs = await createPost((await createUser()).token, body);
  return { victim, phone, mine, theirs, hacker: api(victim.token) };
};

describe("댓글을 달아 번호를 비교해 보기", () => {
  test("등록되지 않은 기기에서 쓴 댓글은 어느 글에서나 번호 없는 '익명'이고, 등록된 기기에서는 글쓴이와 같은 번호다", async () => {
    const { phone, hacker, mine, theirs } = await setup();
    for (const post of [mine, theirs]) {
      const res = await comment(hacker, post._id, { content: "떠보기" });
      expect(res.body.map((c) => c.author.nickname)).toEqual(["익명"]);
      expect((await tree(hacker, post._id))[0].author).toEqual({ nickname: "익명" });
    }
    await comment(phone, mine._id, { content: "내 댓글" });
    const [probe, own] = await tree(hacker, mine._id);
    expect(probe.author.nickname).toBe("익명");
    expect(own.author).toEqual((await hacker.get(`/api/posts/${mine._id}`)).body.author);
  });

  test("해커의 댓글로 온 알림에도 번호가 없고, 다른 사람의 번호는 바뀌지 않는다", async () => {
    const { hacker, theirs } = await setup();
    const reader = await createUser();
    await comment(hacker, theirs._id, { content: "1" });
    await comment(api(reader.token), theirs._id, { content: "2" });
    await flush();
    const { items } = (await unlocked(await ownerOf(theirs._id)).get("/api/notifications?limit=20")).body;
    expect(items.map((n) => n.actor.nickname)).toEqual([expect.stringMatching(ANON), "익명"]);
    const comments = await tree(api(reader.token), theirs._id);
    expect(items[0].actor).toEqual(comments[1].author);
  });

  test("기기를 등록하지 않은 계정은 어느 기기에서나 번호가 붙는다", async () => {
    const me = await createUser();
    const post = await createPost(me.token);
    const [c] = (await comment(api(me.token), post._id, { content: "댓글" })).body;
    expect(c.author.nickname).toMatch(ANON);
  });
});

describe("모집글 버튼을 눌러 보기", () => {
  test("참여·취소는 어느 글에서나 같은 답으로 막히고 아무것도 바뀌지 않는다", async () => {
    const { phone, hacker, mine, theirs } = await setup(MEETING);
    const probe = async (post) => {
      const results = await Promise.all([
        hacker.post(`/api/posts/${post._id}/recruit/join`),
        hacker.delete(`/api/posts/${post._id}/recruit/join`),
        hacker.post(`/api/posts/${post._id}/join`),
        hacker.post(`/api/posts/${post._id}/leave`),
        hacker.get(`/api/group-chats/by-post/${post._id}`),
      ]);
      return results.map((r) => [r.status, r.body]);
    };
    const answers = await probe(mine);
    answers.forEach(([status, body]) => {
      expect(status).toBe(403);
      expect(body.code).toBe("VERIFY_DEVICE");
    });
    expect(await probe(theirs)).toEqual(answers);
    expect((await Post.findById(theirs._id)).participants).toHaveLength(1);

    // 주인의 기기에서는 매번 인증하지 않아도 된다
    expect((await phone.post(`/api/posts/${theirs._id}/recruit/join`)).body.isJoined).toBe(true);
    expect((await phone.post(`/api/posts/${mine._id}/recruit/join`)).status).toBe(400);
  });
});

describe("해커가 자기 계정으로 반응을 일으키고 훔친 계정에서 지켜보기", () => {
  // 훔친 계정으로 볼 수 있는 것 전부 (글 상세의 조회수처럼 누구에게나 보이는 숫자는 뺀다)
  const watch = async (hacker, victim, post) => {
    const [list, legacy, unread, rooms, me, profile, detail] = await Promise.all([
      hacker.get("/api/notifications?limit=20"), hacker.get("/api/notifications"),
      hacker.get("/api/notifications/unread-count"), hacker.get("/api/group-chats"),
      hacker.get("/api/users/me"), hacker.get(`/api/users/${victim.id}`), hacker.get(`/api/posts/${post._id}`),
    ]);
    return { list: list.body, legacy: legacy.body, unread: unread.body, rooms: rooms.body, me: me.body, profile: profile.body, isJoined: detail.body.isJoined };
  };

  test("내 글에 댓글·좋아요·스크랩·참여가 생겨도 훔친 계정에서는 달라지는 것이 없다", async () => {
    const { victim, phone, hacker, mine } = await setup(MEETING);
    const second = await createUser();
    const before = await watch(hacker, victim, mine);
    expect(before.list).toEqual({ items: [], nextCursor: null, locked: { unread: null } });

    await comment(api(second.token), mine._id, { content: "반응" });
    await api(second.token).post(`/api/posts/${mine._id}/like`);
    await api(second.token).post(`/api/posts/${mine._id}/scrap`);
    await api(second.token).post(`/api/posts/${mine._id}/recruit/join`);
    await flush();
    expect(await watch(hacker, victim, mine)).toEqual(before);

    // 등록된 기기에서는 개수와 채팅방이 보인다
    expect((await phone.get("/api/notifications/unread-count")).body.count).toBe(4);
    expect((await phone.get("/api/notifications?limit=20")).body.locked).toEqual({ unread: 4 });
    const [room] = (await phone.get("/api/group-chats")).body;
    expect((await phone.get(`/api/group-chats/${room._id}/messages`)).status).toBe(200);
    expect((await hacker.get(`/api/group-chats/${room._id}/messages`)).status).toBe(403);
    expect((await hacker.post(`/api/group-chats/${room._id}/messages`).send({ content: "x" })).status).toBe(403);
  });

  test("내가 글을 쓰거나 지워도 글 수가 보이지 않는다", async () => {
    const { victim, hacker, mine } = await setup();
    const before = await watch(hacker, victim, mine);
    const next = await createPost(victim.token);
    expect(await watch(hacker, victim, mine)).toEqual(before);
    await unlocked(victim).delete(`/api/posts/${next._id}`);
    expect(await watch(hacker, victim, mine)).toEqual(before);
  });

  test("관심 분야 모집글 알림은 내 글만 빠지므로, 등록되지 않은 기기에는 아예 보이지 않는다", async () => {
    const { phone, hacker } = await setup({ ...MEETING, board: "study" });
    await flush();
    const types = async (client) => (await client.get("/api/notifications?limit=20")).body.items.map((n) => n.type);
    expect(await types(hacker)).toEqual([]);
    expect(await types(phone)).toEqual(["study_recruit"]);
  });

  test("커뮤니티 푸시는 등록된 기기에서 켠 구독에만 보낸다", async () => {
    const { victim, phone, hacker } = await setup();
    const sub = (name) => ({ endpoint: `https://push.test/${name}`, keys: { p256dh: "k", auth: "a" } });
    await phone.post("/api/push/subscribe").send(sub("phone"));
    await hacker.post("/api/push/subscribe").send(sub("hacker"));
    const user = await User.findById(victim.id).select("pushSubscriptions webauthnCredentials").lean();
    const endpoints = (trustedOnly) => pickSubscriptions(user, trustedOnly).map((s) => s.endpoint);
    expect(endpoints(true)).toEqual(["https://push.test/phone"]);
    expect(endpoints(false)).toHaveLength(2); // 팔로우·피드 알림은 그대로
    expect(pickSubscriptions({ ...user, webauthnCredentials: [] }, true)).toHaveLength(2); // 기기 등록 전
  });

  test("관리자가 숨긴 글은 훔친 계정으로 열어도 남의 글처럼 없는 글이다", async () => {
    const { victim, hacker, mine, theirs } = await setup();
    await Post.updateMany({}, { isBlocked: true });
    const [a, b] = [await hacker.get(`/api/posts/${mine._id}`), await hacker.get(`/api/posts/${theirs._id}`)];
    expect([a.status, a.body]).toEqual([b.status, b.body]);
    expect(a.status).toBe(404);
    expect((await unlocked(victim).get(`/api/posts/${mine._id}`)).status).toBe(200);
  });
});

describe("차단·팔로우를 바꿔 보기", () => {
  test("차단하거나 팔로우해도 커뮤니티에서 보이는 글은 그대로다", async () => {
    const author = await createUser();
    const snoop = await createUser();
    const post = await createPost(author.token, { title: "익명 글" });
    await createPost(author.token, { title: "예전 팔로워 공개", visibility: "followers" });
    const seen = async () => {
      const lists = await Promise.all(["/api/posts?limit=20", "/api/feed", `/api/search?q=${encodeURIComponent("익명")}`]
        .map((url) => api(snoop.token).get(url)));
      const open = await api(snoop.token).get(`/api/posts/${post._id}`);
      return [...lists.map((r) => r.body.items.map((p) => p.title)), open.status];
    };
    const before = await seen();
    expect(before).toEqual([["익명 글"], ["익명 글"], ["익명 글"], 200]);
    await api(snoop.token).post(`/api/users/${author.id}/follow`);
    expect(await seen()).toEqual(before);
    await api(snoop.token).post(`/api/users/${author.id}/block`);
    expect(await seen()).toEqual(before);
  });

  test("차단한 사람이 단 댓글도 알림이 똑같이 온다", async () => {
    const author = await createUser();
    const other = await createUser();
    const post = await createPost(author.token);
    await api(author.token).post(`/api/users/${other.id}/block`);
    await comment(api(other.token), post._id, { content: "댓글" });
    await flush();
    expect((await unlocked(author).get("/api/notifications?limit=20")).body.items).toHaveLength(1);
  });
});

describe("기기 증표", () => {
  test("다른 사람 것·로그인 토큰은 통하지 않고, 관리자가 기기를 초기화하면 무효가 된다", async () => {
    const { victim } = await setup();
    const other = await createUser();
    await registerDevice(other);
    const token = issueDeviceToken(victim.id, `cred-${victim.id}`);
    expect((await loadTrust(victim.id, token)).trusted).toBe(true);
    expect((await loadTrust(other.id, token)).trusted).toBe(false);
    expect((await loadTrust(victim.id, victim.token)).trusted).toBe(false);
    expect((await loadTrust(victim.id)).trusted).toBe(false);
    // 초기화한 뒤 다른 기기가 등록되면 예전 증표는 쓸 수 없다
    await User.updateOne({ _id: victim.id }, { $set: { webauthnCredentials: [{ credentialId: "new" }] } });
    expect((await loadTrust(victim.id, token)).trusted).toBe(false);
  });

  test("훔친 관리자 계정으로는 인증 기기를 초기화하거나 등록 코드를 만들 수 없다", async () => {
    const admin = await createUser({ isAdmin: true });
    const phone = await registerDevice(admin);
    const target = await createUser();
    const reset = `/api/admin/users/${admin.id}/unlock-devices`;
    const code = `/api/admin/users/${target.id}/unlock-code`;
    expect((await api(admin.token).delete(reset)).body.code).toBe("VERIFY_DEVICE");
    expect((await api(admin.token).post(code)).body.code).toBe("VERIFY_DEVICE");
    expect((await phone.post(code)).status).toBe(201);
  });
});

test("로그인 응답에 전화번호·학교 이메일·글 수가 없다", async () => {
  const me = await createUser({ schoolEmail: "me@bu.ac.kr" });
  const login = await api().post("/api/auth/login").send({ studentId: me.user.studentId, password: "password1!" });
  expect(login.body.user).toMatchObject({ studentId: me.user.studentId, nickname: me.user.nickname });
  for (const user of [login.body.user, (await api(me.token).get("/api/auth/me")).body]) {
    for (const key of ["password", "phone", "schoolEmail", "postCount", "commentCount"]) expect(user).not.toHaveProperty(key);
  }
  // 가입을 마친 계정은 현재 비밀번호 없이 비밀번호를 바꿀 수 없다
  await User.updateOne({ _id: me.id }, { isFirstLogin: false });
  const changed = await api(me.token).patch("/api/auth/register-complete").send({ name: "x", professor: "유진호", password: "hacked123!" });
  expect(changed.status).toBe(403);
});
