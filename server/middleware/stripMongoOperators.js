// NoSQL 주입 방지: 요청 본문·쿼리·경로 값에서 "$"로 시작하거나 "."이 들어간 키를 지운다.
// 예) 로그인에 { "studentId": { "$ne": null } }을 보내면 User.findOne({ studentId })가 첫 번째 사용자를
//     찾아버린다. 이 앱은 요청에서 MongoDB 연산자를 받을 일이 없으므로 들어오는 즉시 걸러낸다.
const isPlainObject = (v) => v !== null && typeof v === "object" && !Buffer.isBuffer(v);

const clean = (value, depth = 0) => {
  if (depth > 20 || !isPlainObject(value)) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = clean(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key.includes(".")) delete value[key];
    else value[key] = clean(value[key], depth + 1);
  }
  return value;
};

module.exports = function stripMongoOperators(req, _res, next) {
  if (req.body) clean(req.body);
  if (req.params) clean(req.params);
  // Express 4의 req.query는 매번 새로 만들어지는 게 아니라 한 번 파싱된 객체라서 그대로 정리하면 된다
  if (req.query) clean(req.query);
  next();
};

module.exports.clean = clean;
