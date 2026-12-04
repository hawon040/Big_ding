const mongoose = require("mongoose");
const { setupDb, createUser, api, flush } = require("./helpers");
const Report = require("../models/Report");
const { cleanupResolvedReports, RETENTION_MS } = require("../utils/reportCleanup");

setupDb();

const DAY = 24 * 60 * 60 * 1000;
const makeReport = (reporter, extra = {}) => Report.create({
  reporter, targetType: "user", targetId: new mongoose.Types.ObjectId(), reason: "스팸", ...extra,
});

describe("처리 완료 신고 7일 뒤 자동 삭제", () => {
  test("처리 완료로 바꾸면 resolvedAt이 기록되고, 미처리로 되돌리면 지워진다", async () => {
    const admin = await createUser({ isAdmin: true });
    const reporter = await createUser();
    const report = await makeReport(reporter.id);

    const done = await api(admin.token).patch(`/api/reports/${report._id}`).send({ status: "resolved" });
    expect(done.status).toBe(200);
    expect(done.body.resolvedAt).toBeTruthy();

    const back = await api(admin.token).patch(`/api/reports/${report._id}`).send({ status: "pending" });
    expect(back.body.resolvedAt).toBeUndefined();
  });

  test("처리 후 7일 지난 신고만 지우고, 목록에서도 바로 빠진다", async () => {
    const reporter = await createUser();
    const now = Date.now();
    const old = await makeReport(reporter.id, { status: "resolved", resolvedAt: new Date(now - RETENTION_MS - DAY) });
    const recent = await makeReport(reporter.id, { status: "resolved", resolvedAt: new Date(now - 6 * DAY) });
    const pending = await makeReport(reporter.id, { createdAt: new Date(now - 30 * DAY) });
    // resolvedAt이 없는 예전 처리 완료 신고는 updatedAt 기준
    const legacy = await makeReport(reporter.id, { status: "resolved" });
    await Report.collection.updateOne({ _id: legacy._id }, { $set: { updatedAt: new Date(now - 8 * DAY) } });

    const res = await api(reporter.token).get("/api/reports/mine");
    expect(res.body.map((r) => r._id).sort()).toEqual([String(recent._id), String(pending._id)].sort());

    await flush();
    await cleanupResolvedReports();
    const left = (await Report.find().lean()).map((r) => String(r._id)).sort();
    expect(left).toEqual([String(recent._id), String(pending._id)].sort());
    expect(left).not.toContain(String(old._id));
  });
});
