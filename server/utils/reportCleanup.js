// 처리 완료된 신고는 처리 후 7일이 지나면 지운다.
// Render 무료 인스턴스는 잠들면 타이머가 멈추므로 두 가지로 돌린다:
//  1) 서버가 깨어 있는 동안 1시간마다 (index.js)
//  2) 신고 목록을 불러올 때 마지막 정리가 1시간보다 오래됐으면 (JobState로 한 번만 실행)
// 목록 조회는 정리 전이라도 notExpiredFilter로 기한이 지난 신고를 빼고 보여준다.
const Report = require("../models/Report");
const { claimJob } = require("./popularity");

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const JOB_KEY = "reportCleanup";

// 기한이 지난 처리 완료 신고 조건. resolvedAt이 없는 예전 신고는 마지막 수정 시각(처리 시점)으로 본다.
const expiredFilter = (now = Date.now()) => {
  const cutoff = new Date(now - RETENTION_MS);
  return {
    status: "resolved",
    $or: [
      { resolvedAt: { $lte: cutoff } },
      { resolvedAt: { $exists: false }, updatedAt: { $lte: cutoff } },
    ],
  };
};

// 목록 조회용: 기한이 지난 처리 완료 신고를 빼는 조건
const notExpiredFilter = (now = Date.now()) => ({ $nor: [expiredFilter(now)] });

const cleanupResolvedReports = async () => {
  const { deletedCount } = await Report.deleteMany(expiredFilter());
  if (deletedCount) console.log(`🧹 처리 완료 후 7일 지난 신고 ${deletedCount}건 삭제`);
  return deletedCount;
};

// 마지막 정리가 1시간 넘게 지났으면 백그라운드로 정리한다. 요청은 기다리지 않는다.
const maybeCleanupResolvedReports = () => {
  claimJob(JOB_KEY, CLEANUP_INTERVAL_MS)
    .then((claimed) => (claimed ? cleanupResolvedReports() : null))
    .catch((err) => {
      if (err?.code !== 11000) console.error("신고 정리 실패:", err.message);
    });
};

// 서버가 깨어 있는 동안 주기적으로 정리한다 (index.js에서 한 번 호출)
const startReportCleanupTimer = () => {
  maybeCleanupResolvedReports();
  const timer = setInterval(maybeCleanupResolvedReports, CLEANUP_INTERVAL_MS);
  timer.unref();
  return timer;
};

module.exports = {
  RETENTION_MS,
  expiredFilter,
  notExpiredFilter,
  cleanupResolvedReports,
  maybeCleanupResolvedReports,
  startReportCleanupTimer,
};
