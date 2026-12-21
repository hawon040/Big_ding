const { setupDb, createUser, api, unlocked, createPost } = require("./helpers");
const chatSocket = require("../socket/chatSocket");
const GroupChat = require("../models/GroupChat");
const GroupMessage = require("../models/GroupMessage");

// 실제 Cloudinary로 올리지 않도록 막는다.
jest.mock("../config/cloudinary", () => ({
  uploadImage: jest.fn(async (buffer, folder) => ({ secure_url: `https://img.test/${folder}/${buffer.length}.jpg` })),
}));

setupDb();

const png = Buffer.from("89504e470d0a1a0a", "hex");

describe("단체채팅 설정 변경 안내 메시지", () => {
  test("이름·사진을 바꾸면 시스템 메시지가 남고, 같은 이름으로 저장하면 남지 않는다", async () => {
    const a = await createUser({ nickname: "방장" });
    const b = await createUser();
    const c = await createUser();
    const room = await GroupChat.create({ host: a.id, members: [a.id, b.id, c.id] });
    const systemTexts = async () =>
      (await GroupMessage.find({ groupChat: room._id, type: "system" }).sort({ _id: 1 })).map((m) => m.content);

    expect((await api(a.token).patch(`/api/group-chats/${room._id}/name`).send({ name: "스터디방" })).status).toBe(200);
    expect(await systemTexts()).toEqual(["방장님이 채팅방 이름을 '스터디방'(으)로 변경했습니다"]);

    await api(a.token).patch(`/api/group-chats/${room._id}/name`).send({ name: "스터디방" });
    expect(await systemTexts()).toHaveLength(1);

    const avatar = await api(a.token).patch(`/api/group-chats/${room._id}/avatar`)
      .attach("image", png, { filename: "a.png", contentType: "image/png" });
    expect(avatar.status).toBe(200);
    expect(await systemTexts()).toEqual([
      "방장님이 채팅방 이름을 '스터디방'(으)로 변경했습니다",
      "방장님이 채팅방 사진을 변경했습니다",
    ]);
  });
});

describe("공강모임 익명 채팅방", () => {
  const setup = async () => {
    const host = await createUser({ nickname: "모임장닉" });
    const guest = await createUser({ nickname: "참여자닉" });
    const post = await createPost(host.token, { board: "meeting", title: "공강 밥", recruit: JSON.stringify({ capacity: 4 }) });
    const join = (p) => api(p.token).post(`/api/posts/${post._id}/recruit/join`);
    return { host, guest, post, join };
  };
  const rooms = async (p) => (await api(p.token).get("/api/group-chats")).body;
  const expectHidden = (body, people) => {
    const json = JSON.stringify(body);
    people.forEach(({ id, user }) => [id, user.nickname, user.studentId].forEach((x) => expect(json).not.toContain(x)));
  };

  test("참여하면 방에 들어가고 취소하면 나온다. 혼자 있는 방은 목록에 없다", async () => {
    const { host, guest, post, join } = await setup();
    expect(await rooms(host)).toEqual([]);
    expect((await join(guest)).status).toBe(200);
    expect(await rooms(host)).toHaveLength(1);
    expect(await rooms(guest)).toHaveLength(1);
    // 채팅방은 보이는데 글에는 "참여하기"로 뜨면 글쓴이인 게 드러나므로, 인증 전에는 글쓴이도 참여자처럼 보인다
    const detail = async (client) => (await client.get(`/api/posts/${post._id}`)).body;
    for (const p of [host, guest]) expect(await detail(api(p.token))).toMatchObject({ isMine: false, isJoined: true });
    expect(await detail(unlocked(host))).toMatchObject({ isMine: true, isJoined: false });
    await api(guest.token).delete(`/api/posts/${post._id}/recruit/join`);
    expect(await rooms(guest)).toEqual([]);
    // 글쓴이는 자기 모임에서 빠질 수 없다
    expect((await api(host.token).delete(`/api/posts/${post._id}/recruit/join`)).status).toBe(400);
  });

  test("멤버·메시지·안내 문구·실시간 알림 모두 익명 번호로만 보이고 번호는 바뀌지 않는다", async () => {
    const { host, guest, join } = await setup();
    const third = await createUser({ nickname: "셋째닉" });
    await join(guest);
    await join(third);
    const [room] = await rooms(host);
    expect(room).toMatchObject({ isAnonymous: true, post: { title: "공강 밥" } });
    expect(room.host).toBeUndefined();
    expect(room.members).toHaveLength(3);
    room.members.forEach((m) => expect(m.nickname).toMatch(/^익명 \d+$/));
    expect(new Set(room.members.map((m) => m.nickname)).size).toBe(3);

    const emit = jest.spyOn(chatSocket, "emitToUser");
    const url = `/api/group-chats/${room._id}`;
    await api(host.token).post(`${url}/messages`).send({ content: "안녕하세요" });
    await api(host.token).patch(`${url}/name`).send({ name: "밥모임" });
    await api(third.token).post(`${url}/leave`);
    emit.mockRestore();

    const seen = (await api(guest.token).get(`${url}/messages`)).body;
    const [hello, renamed, left] = seen;
    expect(hello.sender._id).toMatch(/^anon-\d+$/);
    expect(renamed.content).toBe(`${hello.sender.nickname}님이 채팅방 이름을 '밥모임'(으)로 변경했습니다`);
    expect(left.content).toBe(`${left.sender.nickname}님이 채팅방을 나갔습니다`);
    expect(left.sender.nickname).not.toBe(hello.sender.nickname);
    expectHidden([await rooms(guest), seen], [host, third]);

    // 보는 사람 본인만 실제 id로 구분된다
    const mine = (await api(host.token).get(`${url}/messages`)).body[0];
    expect(mine.sender).toEqual({ _id: host.id, nickname: hello.sender.nickname });
  });

  test("방장이 누구인지 알 수 없고, 삭제는 본인 인증을 한 방장만 할 수 있다", async () => {
    const { host, guest, join } = await setup();
    await join(guest);
    const [room] = await rooms(host);
    const url = `/api/group-chats/${room._id}`;
    const [asHost, asGuest] = [await api(host.token).delete(url), await api(guest.token).delete(url)];
    expect([asHost.status, asHost.body]).toEqual([asGuest.status, asGuest.body]);
    expect(asHost.status).toBe(403);
    expect((await api(host.token).post(`${url}/invite`).send({ memberIds: [guest.id] })).status).toBe(400);
    expect((await unlocked(guest).delete(url)).status).toBe(403);
    expect((await unlocked(host).delete(url)).status).toBe(200);
    expect(await GroupChat.countDocuments()).toBe(0);
  });

  test("동시에 열어도 번호가 겹치거나 두 개 생기지 않는다", async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => createUser()));
    const post = await createPost(people[0].token, { board: "meeting", recruit: JSON.stringify({ capacity: 10 }) });
    await GroupChat.updateOne({ post: post._id }, { members: people.map((p) => p.id) });
    await Promise.all(people.map(rooms));
    const { aliases } = await GroupChat.findOne({ post: post._id }).select("aliases");
    expect(aliases).toHaveLength(6);
    expect(new Set(aliases.map((a) => a.number)).size).toBe(6);
    expect((await GroupChat.findOne({ post: post._id })).aliases).toBeUndefined();
  });

  test("친구끼리 만든 단체방은 그대로 닉네임이 보인다", async () => {
    const [a, b, c] = [await createUser({ nickname: "에이" }), await createUser(), await createUser()];
    await GroupChat.create({ host: a.id, members: [a.id, b.id, c.id] });
    const [room] = await rooms(b);
    expect(room.host.nickname).toBe("에이");
    expect(room.members.map((m) => m._id)).toEqual([a.id, b.id, c.id]);
  });
});
