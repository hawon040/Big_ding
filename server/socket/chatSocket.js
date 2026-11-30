const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const Message = require("../models/Message");
const User = require("../models/User");
const { filterProfanity } = require("../middleware/profanityFilter");

// userId -> 연결된 소켓 수. 한 사람이 여러 탭/화면에서 동시에 연결할 수 있어서 수를 센다.
// 이벤트는 사용자별 방(user_<id>)으로 보내므로 연결된 소켓 모두가 받는다.
const onlineUsers = new Map();
const userRoom = (userId) => `user_${userId}`;
let ioInstance = null;

// 나와 상대방 중 한쪽이라도 상대를 차단했다면 채팅을 주고받을 수 없다.
const isBlockedPair = async (userId, friendId) => {
  const [me, friend] = await Promise.all([
    User.findById(userId).select("blockedUsers"),
    User.findById(friendId).select("blockedUsers"),
  ]);
  if (!me || !friend) return true;
  return (
    me.blockedUsers.some((id) => id.toString() === friendId) ||
    friend.blockedUsers.some((id) => id.toString() === userId)
  );
};

const initSocket = (server) => {
  const io = new Server(server, {
  // Express CORS와 동일한 이유로, 특정 origin 하나만 허용하면 다른 기기/IP로 접속했을 때
  // 소켓 연결(및 실시간 채팅/알림)이 막힐 수 있어 요청 origin을 그대로 허용한다.
  cors: {
    origin: true,
    credentials: true,
  },
});
  ioInstance = io;

  // JWT 인증
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      socket.user = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
      next();
    } catch {
      next(new Error("인증 실패"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.user.id;
    socket.join(userRoom(userId));
    const connections = (onlineUsers.get(userId) || 0) + 1;
    onlineUsers.set(userId, connections);
    if (connections === 1) io.emit("online_users", Array.from(onlineUsers.keys()));

    console.log(`🟢 ${userId} 접속`);

    // 1:1 채팅 메시지 전송
    socket.on("send_message", async ({ toId, content, image }) => {
      if (await isBlockedPair(userId, toId)) {
        socket.emit("message_error", { message: "차단된 상대와는 채팅할 수 없습니다." });
        return;
      }
      const filtered = content ? filterProfanity(content) : "";

      // DB 저장
      const msg = await Message.create({ from: userId, to: toId, content: filtered, image });
      await msg.populate("from", "nickname avatar studentId");

      // 수신자에게 실시간 전달
      io.to(userRoom(toId)).emit("receive_message", msg);

      // 발신자에게도 echo
      socket.emit("message_sent", msg);
    });

    // 게시글 실시간 댓글 알림
    socket.on("join_post", (postId) => {
      socket.join(`post_${postId}`);
    });

    socket.on("leave_post", (postId) => {
      socket.leave(`post_${postId}`);
    });

    socket.on("disconnect", () => {
      const left = (onlineUsers.get(userId) || 1) - 1;
      if (left > 0) {
        onlineUsers.set(userId, left);
      } else {
        onlineUsers.delete(userId);
        io.emit("online_users", Array.from(onlineUsers.keys()));
      }
      console.log(`🔴 ${userId} 접속 종료`);
    });
  });

  return io;
};

// 다른 라우터(REST)에서 특정 사용자가 온라인이면 실시간 이벤트를 보낼 때 쓴다.
const emitToUser = (userId, event, payload) => {
  if (ioInstance) ioInstance.to(userRoom(String(userId))).emit(event, payload);
};

module.exports = initSocket;
module.exports.emitToUser = emitToUser;
