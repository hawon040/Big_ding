// 커뮤니티 글 2중 암호화 저장: DB에는 암호문만 남고, 누구나 읽을 때는 서버가 풀어서 내려준다
const crypto = require("crypto");
const mongoose = require("mongoose");
const { setupDb, createUser, api, unlocked, createPost, Post } = require("./helpers");
const { encryptSecureBody, decryptSecureBody } = require("../utils/postCrypto");
const Report = require("../models/Report");

setupDb();

const TEXT = "비밀 본문: 시험 족보 공유";
const newKey = () => crypto.randomBytes(32).toString("base64");
const rawPost = (id) =>
  mongoose.connection.db.collection("posts").findOne({ _id: new mongoose.Types.ObjectId(String(id)) });

beforeEach(() => { process.env.POST_ENCRYPTION_KEY = newKey(); });
afterEach(() => {
  delete process.env.POST_ENCRYPTION_KEY;
  delete process.env.POST_ENCRYPTION_KEY_PREVIOUS;
});

describe("저장과 조회", () => {
  test("DB에는 평문이 없고, 다른 사람이 목록·상세에서 인증 없이 읽는다", async () => {
    const author = await createUser();
    const reader = await createUser();
    const post = await createPost(author.token, {
      content: TEXT,
      poll: JSON.stringify({ question: "몇 시?", options: ["1시", "2시"] }),
    });
    expect(post.content).toBe(TEXT);
    expect(post.secureBody).toBeUndefined();

    const raw = await rawPost(post._id);
    expect(raw).toMatchObject({ content: "", images: [], secureBody: { v: 1, kid: expect.any(String) } });
    expect(JSON.stringify(raw)).not.toContain("족보");

    const detail = (await api(reader.token).get(`/api/posts/${post._id}`)).body;
    expect(detail).toMatchObject({ content: TEXT, poll: { question: "몇 시?" } });
    const list = (await api(reader.token).get("/api/posts?board=all&cursor=")).body;
    expect(list.items[0].contentPreview).toBe(TEXT);
    const legacy = (await api(reader.token).get("/api/posts")).body;
    expect(legacy[0].content).toBe(TEXT);
    [detail, list, legacy].forEach((body) => expect(JSON.stringify(body)).not.toContain(raw.secureBody.data));
  });

  test("전용 키가 없을 때 '보안 글'로 저장된 기존 글도 그대로 읽힌다", async () => {
    delete process.env.POST_ENCRYPTION_KEY;
    const author = await createUser();
    const reader = await createUser();
    const _id = new mongoose.Types.ObjectId();
    await Post.create({
      _id, author: author.id, board: "free", title: "예전 보안 글", isSecure: true,
      secureBody: encryptSecureBody(_id, { content: TEXT, images: ["https://img.test/1.jpg"] }),
    });
    process.env.POST_ENCRYPTION_KEY = newKey(); // 나중에 전용 키를 넣어도 읽힌다
    const detail = (await api(reader.token).get(`/api/posts/${_id}`)).body;
    expect(detail).toMatchObject({ content: TEXT, images: ["https://img.test/1.jpg"], thumbnail: "https://img.test/1.jpg" });
  });

  test("전용 키가 없으면 새 글은 평문으로 저장한다", async () => {
    delete process.env.POST_ENCRYPTION_KEY;
    const { token } = await createUser();
    const post = await createPost(token, { content: "공개 본문" });
    expect(await rawPost(post._id)).toMatchObject({ content: "공개 본문", isSecure: false });
  });

  test("수정하면 다시 암호화되고, 전용 키가 없어도 암호화된 글이 평문으로 바뀌지 않는다", async () => {
    const me = await createUser();
    const { token } = me;
    delete process.env.POST_ENCRYPTION_KEY;
    const plain = await createPost(token, { content: "원래 평문" });
    process.env.POST_ENCRYPTION_KEY = newKey();
    await unlocked(me).patch(`/api/posts/${plain._id}`).send({ title: "제목만" });
    let raw = await rawPost(plain._id);
    expect(raw.content).toBe("");
    expect(decryptSecureBody(raw._id, raw.secureBody).content).toBe("원래 평문");

    process.env.POST_ENCRYPTION_KEY_PREVIOUS = process.env.POST_ENCRYPTION_KEY;
    delete process.env.POST_ENCRYPTION_KEY;
    const res = await unlocked(me).patch(`/api/posts/${plain._id}`).send({ content: "고친 본문" });
    expect(res.body.content).toBe("고친 본문");
    raw = await rawPost(plain._id);
    expect(raw.isSecure).toBe(true);
    expect(JSON.stringify(raw)).not.toContain("고친 본문");
  });

  test("키를 잃어도 목록은 열리고, 수정이 원문을 덮어쓰지 않는다", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const me = await createUser();
    const { token } = me;
    const post = await createPost(token, { content: TEXT });
    const before = await rawPost(post._id);
    process.env.POST_ENCRYPTION_KEY = newKey();
    const list = await api(token).get("/api/posts?board=all&cursor=");
    expect(list.status).toBe(200);
    expect(list.body.items[0].contentPreview).toBe("내용을 불러오지 못했어요.");
    expect((await unlocked(me).patch(`/api/posts/${post._id}`).send({ title: "x" })).status).toBe(500);
    expect((await rawPost(post._id)).secureBody).toEqual(before.secureBody);
    error.mockRestore();
  });
});

describe("암호문", () => {
  test("다른 글로 옮기거나 변조하면 열리지 않는다", () => {
    const a = new mongoose.Types.ObjectId();
    const sealed = encryptSecureBody(a, { content: "x", images: [] });
    expect(() => decryptSecureBody(new mongoose.Types.ObjectId(), sealed)).toThrow();
    expect(() => decryptSecureBody(a, { ...sealed, data: sealed.data.slice(0, -4) + "AAAA" })).toThrow();
  });
});

describe("관리자", () => {
  test("신고된 글의 내용을 확인할 수 있고, 삭제 로그에는 평문이 남지 않는다", async () => {
    const author = await createUser();
    const admin = await createUser({ isAdmin: true });
    const post = await createPost(author.token, { content: TEXT });
    const report = await Report.create({ reporter: admin.id, targetType: "post", targetId: post._id, reason: "기타" });
    const target = await api(admin.token).get(`/api/reports/${report._id}/target`);
    expect(target.body.post.content).toBe(TEXT);
    expect(target.body.post.secureBody).toBeUndefined();
    expect((await api(admin.token).get("/api/admin/posts")).body.posts[0].content).toBe(TEXT);

    await unlocked(author).delete(`/api/posts/${post._id}`);
    const log = await mongoose.connection.db.collection("adminactionlogs").findOne({ actionType: "deletePost" });
    expect(JSON.stringify(log)).not.toContain("족보");
    expect(String(log.postId)).toBe(post._id);
  });
});
