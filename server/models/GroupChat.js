const mongoose = require("mongoose");

const groupChatSchema = new mongoose.Schema({
  // 이 채팅방이 속한 공강모임 게시물 (게시물 하나당 채팅방 하나). 친구끼리 직접 만든
  // 채팅방은 특정 게시물에 속하지 않으므로 없을 수 있다(sparse 인덱스로 중복 체크 예외 처리).
  post: { type: mongoose.Schema.Types.ObjectId, ref: "Post", unique: true, sparse: true },

  // 친구끼리 직접 만든 채팅방의 이름(게시물에 속한 채팅방은 게시물 제목을 대신 쓴다)
  name: { type: String },

  // 채팅방 대표 사진 (채팅 설정에서 변경 가능)
  avatar: { type: String },

  // 방을 만든 사람 = 방장. 방장은 항상 멤버에도 포함되어 있다.
  host: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },

  // 채팅방 멤버 목록
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

  // 공강모임 채팅방에서 쓰는 익명 번호 (utils/chatRooms.js). 나간 사람의 번호도 남겨 예전 메시지에 계속 쓴다.
  // 번호와 사용자를 잇는 값이라 응답에 섞여 나가지 않도록 기본 조회에서 뺀다.
  aliases: {
    type: [{ _id: false, user: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, number: Number }],
    default: undefined,
    select: false,
  },
}, { timestamps: true });

// 내 채팅방 목록 조회(members + updatedAt 정렬)에 쓰인다.
groupChatSchema.index({ members: 1, updatedAt: -1 });

module.exports = mongoose.model("GroupChat", groupChatSchema);
