const { setupDb, createUser, api, unlocked, createPost, flush, User, Post } = require("./helpers");
const Notification = require("../models/Notification");

setupDb();

describe("POST /api/posts", () => {
  test("글 작성 성공: 주제·태그 정규화·모집 정보, 작성자 postCount 증가", async () => {
    const { token, id } = await createUser();
    const post = await createPost(token, {
      board: "study",
      topics: JSON.stringify(["ml", "python"]),
      tags: JSON.stringify(["#Deep Learning", "python", "PYTHON"]),
      recruit: JSON.stringify({ capacity: 4 }),
    });
    expect(post.topics).toEqual(["ml", "python"]);
    expect(post.tags).toEqual(["deeplearning", "python"]);
    expect(post.recruit).toEqual({ status: "open", capacity: 4, current: 1 });
    expect((await User.findById(id)).postCount).toBe(1);
  });

  test("공강모임 게시판도 모집 인원을 정하고 참여·참여 취소할 수 있다", async () => {
    const author = await createUser();
    const other = await createUser();
    const post = await createPost(author.token, { board: "meeting", recruit: JSON.stringify({ capacity: 2 }) });
    expect(post.recruit).toEqual({ status: "open", capacity: 2, current: 1 });
    const joined = await api(other.token).post(`/api/posts/${post._id}/recruit/join`);
    expect(joined.status).toBe(200);
    expect((await Post.findById(post._id)).recruit).toMatchObject({ status: "closed", current: 2 }); // 정원이 차면 자동 마감
    expect((await api(other.token).delete(`/api/posts/${post._id}/recruit/join`)).status).toBe(200);
    expect((await Post.findById(post._id)).recruit).toMatchObject({ status: "open", current: 1 });
  });

  test("인증 없으면 401", async () => {
    const res = await api().post("/api/posts").send({ board: "free", title: "t", content: "c" });
    expect(res.status).toBe(401);
  });

  test.each([
    ["알 수 없는 게시판", { board: "nope" }],
    ["주제 4개", { topics: JSON.stringify(["python", "sql", "ml", "dl"]) }],
    ["알 수 없는 주제", { topics: JSON.stringify(["cooking"]) }],
    ["제목 101자", { title: "가".repeat(101) }],
    ["태그 11개", { tags: JSON.stringify(Array.from({ length: 11 }, (_, i) => `t${i}`)) }],
    ["자유게시판에 모집 정보", { recruit: JSON.stringify({ capacity: 3 }) }],
    ["모집 인원 1명", { board: "study", recruit: JSON.stringify({ capacity: 1 }) }],
  ])("잘못된 입력은 400: %s", async (_, body) => {
    const { token } = await createUser();
    const res = await api(token).post("/api/posts").send({
      board: "free", title: "제목", content: "본문", topics: JSON.stringify(["python"]), ...body,
    });
    expect(res.status).toBe(400);
  });

  test.each(["free", "question", "study", "competition", "career"])("주제 없이 %s 게시판 글 작성은 허용", async (board) => {
    const { token } = await createUser();
    const res = await api(token).post("/api/posts").send({ board, title: "t", content: "c" });
    expect(res.status).toBe(201);
    expect(res.body.topics).toEqual([]);
  });
});

describe("GET /api/posts", () => {
  test("cursor/limit를 보내면 {items, nextCursor}로 페이지네이션", async () => {
    const { token } = await createUser();
    for (let i = 0; i < 5; i++) await createPost(token, { title: `글${i}` });
    const first = await api(token).get("/api/posts?board=all&limit=2");
    expect(first.status).toBe(200);
    expect(first.body.items.map((p) => p.title)).toEqual(["글4", "글3"]);
    expect(first.body.items[0]).toMatchObject({ likeCount: 0, isLiked: false, contentPreview: "본문" });
    const second = await api(token).get(`/api/posts?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.items.map((p) => p.title)).toEqual(["글2", "글1"]);
    const third = await api(token).get(`/api/posts?limit=2&cursor=${second.body.nextCursor}`);
    expect(third.body.items.map((p) => p.title)).toEqual(["글0"]);
    expect(third.body.nextCursor).toBeNull();
  });

  test("게시판 필터와 잘못된 커서", async () => {
    const { token } = await createUser();
    await createPost(token, { board: "career", title: "취업글" });
    await createPost(token, { board: "free", title: "자유글" });
    const res = await api(token).get("/api/posts?board=career&cursor=");
    expect(res.body.items.map((p) => p.title)).toEqual(["취업글"]);
    expect((await api(token).get("/api/posts?cursor=garbage")).status).toBe(400);
    expect((await api(token).get("/api/posts?board=nope&limit=5")).status).toBe(400);
  });

  test("기존 클라이언트용 응답(배열 + 임베드 형태 comments)은 그대로", async () => {
    const { token } = await createUser();
    const post = await createPost(token);
    await api(token).post(`/api/posts/${post._id}/comments`).send({ content: "댓글" });
    const res = await api(token).get("/api/posts");
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body[0].comments[0]).toMatchObject({ content: "댓글", parentComment: null });
    expect(res.body[0].comments[0].author.nickname).toBeDefined();
  });

  test("삭제된 글은 빠지고, 차단해도 목록은 바뀌지 않는다 (사라진 글로 글쓴이를 알 수 있다)", async () => {
    const a = await createUser();
    const b = await createUser();
    await createPost(b.token, { title: "B의 글" });
    const mine = await createPost(a.token, { title: "지울 글" });
    await unlocked(a).delete(`/api/posts/${mine._id}`);
    await api(a.token).post(`/api/users/${b.id}/block`);
    for (const p of [a, b]) {
      const res = await api(p.token).get("/api/posts?limit=20");
      expect(res.body.items.map((x) => x.title)).toEqual(["B의 글"]);
    }
  });
});

describe("GET /api/posts/:id", () => {
  test("조회수는 사용자별 하루 1회. 내 글도 똑같이 오르고, 인증한 뒤에는 내 글은 오르지 않는다", async () => {
    const author = await createUser();
    const reader = await createUser();
    const post = await createPost(author.token);
    // 인증했으면 이미 내 글인 것을 아는 상태라 올리지 않는다
    expect((await unlocked(author).get(`/api/posts/${post._id}`)).body.viewCount).toBe(0);
    const first = await api(reader.token).get(`/api/posts/${post._id}`);
    expect(first.status).toBe(200);
    expect(first.body.viewCount).toBe(1);
    const again = await api(reader.token).get(`/api/posts/${post._id}`);
    expect(again.body.viewCount).toBe(1);
    // 인증 전에 내 글만 안 오르면 내 글인 것이 드러난다
    expect((await api(author.token).get(`/api/posts/${post._id}`)).body.viewCount).toBe(2);
    expect(again.body).toMatchObject({ isMine: false, content: "본문" });
  });

  test("나만 보기 글은 403, 삭제된 글·잘못된 id는 404", async () => {
    const author = await createUser();
    const other = await createUser();
    const priv = await createPost(author.token, { visibility: "private" });
    expect((await api(other.token).get(`/api/posts/${priv._id}`)).status).toBe(403);
    await unlocked(author).delete(`/api/posts/${priv._id}`);
    expect((await api(author.token).get(`/api/posts/${priv._id}`)).status).toBe(404);
    expect((await api(author.token).get("/api/posts/not-an-id")).status).toBe(404);
  });
});

describe("PATCH / DELETE /api/posts/:id", () => {
  test("작성자가 아니면 403, 작성자는 수정 가능", async () => {
    const author = await createUser();
    const other = await createUser();
    const post = await createPost(author.token);
    expect((await unlocked(other).patch(`/api/posts/${post._id}`).send({ title: "x" })).status).toBe(403);
    expect((await unlocked(other).delete(`/api/posts/${post._id}`)).status).toBe(403);
    const res = await unlocked(author).patch(`/api/posts/${post._id}`).send({ title: "수정", topics: ["sql"] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: "수정", topics: ["sql"] });
    expect((await unlocked(author).patch(`/api/posts/${post._id}`).send({ topics: [] })).status).toBe(400);
  });

  test("삭제는 소프트 삭제이고 작성자 postCount 감소", async () => {
    const author = await createUser();
    const post = await createPost(author.token);
    expect((await unlocked(author).delete(`/api/posts/${post._id}`)).status).toBe(200);
    const doc = await Post.findById(post._id);
    expect(doc.isDeleted).toBe(true);
    expect((await User.findById(author.id)).postCount).toBe(0);
  });
});

describe("좋아요·스크랩", () => {
  test("좋아요 토글/취소와 카운트, 1시간 내 좋아요 알림 묶기", async () => {
    const author = await createUser();
    const a = await createUser();
    const b = await createUser();
    const post = await createPost(author.token);

    const liked = await api(a.token).post(`/api/posts/${post._id}/like`);
    expect(liked.body).toMatchObject({ likeCount: 1, isLiked: true, likes: 1 });
    await api(b.token).post(`/api/posts/${post._id}/like`);
    await flush();

    const notes = await Notification.find({ recipient: author.id, type: "like" });
    expect(notes).toHaveLength(1);
    expect(notes[0].actorCount).toBe(2);

    const unliked = await api(a.token).delete(`/api/posts/${post._id}/like`);
    expect(unliked.body).toMatchObject({ likeCount: 1, isLiked: false });
    // 이미 취소된 상태에서 다시 취소해도 카운트는 그대로
    expect((await api(a.token).delete(`/api/posts/${post._id}/like`)).body.likeCount).toBe(1);
    // 기존 클라이언트: 같은 POST 다시 누르면 취소(토글)
    expect((await api(b.token).post(`/api/posts/${post._id}/like`)).body.likeCount).toBe(0);
  });

  test("싫어요를 누르면 좋아요가 취소되고 likeCount도 줄어든다", async () => {
    const author = await createUser();
    const a = await createUser();
    const post = await createPost(author.token);
    await api(a.token).post(`/api/posts/${post._id}/like`);
    const res = await api(a.token).post(`/api/posts/${post._id}/dislike`);
    expect(res.body).toMatchObject({ likeCount: 0, dislikes: 1, isLiked: false });
  });

  test("스크랩은 글 scrapCount와 내 scrapCount를 함께 갱신", async () => {
    const author = await createUser();
    const a = await createUser();
    const post = await createPost(author.token);
    const res = await api(a.token).post(`/api/posts/${post._id}/scrap`);
    expect(res.body).toMatchObject({ scrapCount: 1, isScrapped: true });
    expect((await User.findById(a.id)).scrapCount).toBe(1);
    await api(a.token).delete(`/api/posts/${post._id}/scrap`);
    expect((await User.findById(a.id)).scrapCount).toBe(0);
    expect((await Post.findById(post._id)).scrapCount).toBe(0);
  });

  test("scrapCount가 실제 스크랩 인원과 어긋나 있어도 누르면 배열 길이로 바로잡힌다 (음수 방지)", async () => {
    const author = await createUser();
    const a = await createUser();
    const post = await createPost(author.token);
    await Post.updateOne({ _id: post._id }, { $set: { scrapCount: -1 } });
    const on = await api(a.token).post(`/api/posts/${post._id}/scrap`);
    expect(on.body).toMatchObject({ scrapCount: 1, isScrapped: true });
    const off = await api(a.token).delete(`/api/posts/${post._id}/scrap`);
    expect(off.body).toMatchObject({ scrapCount: 0, isScrapped: false });
    expect((await User.findById(a.id)).scrapCount).toBe(0);
  });

  test("글 수정으로 투표 추가·수정(같은 선택지는 득표 유지)·삭제", async () => {
    const author = await createUser();
    const voter = await createUser();
    const post = await createPost(author.token);
    const url = `/api/posts/${post._id}`;

    expect((await unlocked(author).patch(url).send({ poll: { question: "점심?", options: ["밥", "면"] } })).status).toBe(200);
    await api(voter.token).post(`${url}/poll/vote`).send({ optionIndex: 0 });

    await unlocked(author).patch(url).send({ poll: { question: "점심 메뉴?", options: ["밥", "빵", "국"] } });
    let detail = (await api(author.token).get(url)).body;
    expect(detail.poll.question).toBe("점심 메뉴?");
    expect(detail.poll.options.map((o) => [o.text, o.count])).toEqual([["밥", 1], ["빵", 0], ["국", 0]]);

    expect((await unlocked(author).patch(url).send({ poll: { question: "q", options: ["하나"] } })).status).toBe(400);

    expect((await unlocked(author).patch(url).send({ poll: null })).status).toBe(200);
    detail = (await api(author.token).get(url)).body;
    expect(detail.poll).toBeNull();
  });

  test("강의평가 별점은 글 수정으로 바꿀 수 있고, 범위 밖·다른 게시판은 400", async () => {
    const author = await createUser();
    const lecture = await createPost(author.token, { board: "lecture", rating: "3", content: "가".repeat(30) });
    const url = `/api/posts/${lecture._id}`;
    expect((await unlocked(author).patch(url).send({ rating: 4.5 })).status).toBe(200);
    expect((await api(author.token).get(url)).body.rating).toBe(4.5);
    expect((await unlocked(author).patch(url).send({ rating: 6 })).status).toBe(400);
    expect((await unlocked(author).patch(url).send({ rating: 2.3 })).status).toBe(400);
    const free = await createPost(author.token);
    expect((await unlocked(author).patch(`/api/posts/${free._id}`).send({ rating: 3 })).status).toBe(400);
    expect((await unlocked(author).patch(`/api/posts/${free._id}`).send({ lectureGrade: "기초교과군" })).status).toBe(400);

    // 교과군·강의명(제목)·교수(태그)도 함께 바꿀 수 있다
    const changed = await unlocked(author).patch(url).send({ lectureGrade: "심화교과군", title: "인공지능", tags: ["심화교과군", "홍진근"] });
    expect(changed.status).toBe(200);
    const detail = (await api(author.token).get(url)).body;
    expect(detail).toMatchObject({ lectureGrade: "심화교과군", title: "인공지능", tags: ["심화교과군", "홍진근"] });
  });

  test("없는 글 404, 볼 수 없는 글 403", async () => {
    const author = await createUser();
    const a = await createUser();
    const post = await createPost(author.token, { visibility: "private" });
    expect((await api(a.token).post(`/api/posts/${post._id}/like`)).status).toBe(403);
    expect((await api(a.token).post("/api/posts/64b000000000000000000000/scrap")).status).toBe(404);
  });
});

describe("PATCH /api/posts/:id/recruit", () => {
  test("작성자만 모집 상태를 바꿀 수 있고 인원 검증", async () => {
    const author = await createUser();
    const other = await createUser();
    const post = await createPost(author.token, { board: "study", recruit: JSON.stringify({ capacity: 4 }) });
    expect((await unlocked(other).patch(`/api/posts/${post._id}/recruit`).send({ status: "closed" })).status).toBe(403);
    expect((await unlocked(author).patch(`/api/posts/${post._id}/recruit`).send({ current: 5 })).status).toBe(400);
    const res = await unlocked(author).patch(`/api/posts/${post._id}/recruit`).send({ status: "closed", current: 4 });
    expect(res.body.recruit).toEqual({ status: "closed", capacity: 4, current: 4 });
    const free = await createPost(author.token);
    expect((await unlocked(author).patch(`/api/posts/${free._id}/recruit`).send({ status: "closed" })).status).toBe(400);
  });

  test("스터디 모집글은 관심 주제가 겹치는 사용자에게 알림 (설정 끈 사람 제외)", async () => {
    const author = await createUser();
    const fan = await createUser({ interests: ["ml", "sql", "r"] });
    await createUser({ interests: ["ml", "sql", "r"], notificationSettings: { studyRecruit: false } });
    await createUser({ interests: ["tableau", "sql", "r"] });
    await createPost(author.token, { board: "study", topics: JSON.stringify(["ml"]), recruit: JSON.stringify({ capacity: 3 }) });
    await flush();
    const notes = await Notification.find({ type: "study_recruit" });
    expect(notes.map((n) => String(n.recipient))).toEqual([fan.id]);
  });
});

describe("투표·강의평가 응답", () => {
  test("투표는 득표 수와 내 선택만 내려주고 투표자 id는 숨긴다", async () => {
    const author = await createUser();
    const voter = await createUser();
    const post = await createPost(author.token, { poll: JSON.stringify({ question: "점심?", options: ["김밥", "라면"] }) });

    expect((await api(voter.token).post(`/api/posts/${post._id}/poll/vote`).send({ optionIndex: 1 })).status).toBe(200);

    const mine = (await api(voter.token).get(`/api/posts/${post._id}`)).body.poll;
    expect(mine).toEqual({
      question: "점심?",
      options: [{ text: "김밥", count: 0, voted: false }, { text: "라면", count: 1, voted: true }],
      totalVotes: 1,
    });
    const others = (await api(author.token).get(`/api/posts/${post._id}`)).body.poll;
    expect(others.options.map((o) => o.voted)).toEqual([false, false]);
    expect(JSON.stringify(others)).not.toContain(voter.id);
  });

  test("강의평가 글의 별점·교과군이 목록과 상세에 포함된다", async () => {
    const { token } = await createUser();
    const post = await createPost(token, { board: "lecture", title: "자료구조론", content: "가".repeat(25), rating: "4.5", lectureGrade: "핵심교과군" });
    const detail = (await api(token).get(`/api/posts/${post._id}`)).body;
    expect(detail.rating).toBe(4.5);
    expect(detail.lectureGrade).toBe("핵심교과군");
    const list = (await api(token).get("/api/posts?board=lecture&limit=10")).body;
    expect(list.items[0].rating).toBe(4.5);
  });
});
