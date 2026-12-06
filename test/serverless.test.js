// 서버리스(Vercel) 대비: 읽기 전용 폴더에서도 멈추지 않고, 좌표는 고른 지역만 (외부 호출 없음)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createPlanLimiter } from "../lib/planGuard.js";
import { createGeocoder } from "../lib/geocode.js";
import { createRegionCenters } from "../lib/regionCenters.js";

// 부모가 파일이라 폴더를 만들 수 없는 경로 = 쓰기 불가능한 곳
const UNWRITABLE = "/dev/null/hakwon-bee/x.json";
const CATALOG = { offices: [{ code: "J10", name: "경기", fullName: "경기도", regions: [{ sigun: "고양시" }, { sigun: "성남시" }] }] };

test("AI 플랜 사용 기록: 파일에 못 써도 요청을 실패시키지 않고 메모리에서 셈", () => {
  const lim = createPlanLimiter({ filePath: UNWRITABLE, perDay: 2 });
  assert.doesNotThrow(() => lim.record("1.2.3.4"));
  lim.record("1.2.3.4");
  assert.equal(lim.check("1.2.3.4").ok, false); // 하루 2회 넘으면 막힘 (메모리 기준)
});

test("지오코딩 캐시: 파일에 못 써도 서버가 멈추지 않음", async () => {
  const g = createGeocoder({ clientId: "TEST_ID_0000", clientSecret: "TEST_SECRET_0000", cachePath: UNWRITABLE, minIntervalMs: 0,
    fetchImpl: async () => new Response(JSON.stringify({ status: "OK", addresses: [{ roadAddress: "경기도 고양시 일산동구 강석로 123", x: "126.77", y: "37.65" }] }), { status: 200 }) });
  const r = await g.geocode("경기도 고양시 일산동구 강석로 123");
  assert.equal(r.status, "ok");
  assert.doesNotThrow(() => g.flush());
  assert.equal((await g.geocode("경기도 고양시 일산동구 강석로 123")).cached, true); // 메모리 캐시로 다시 부르지 않음
});

test("시군구 좌표 하나만: 고른 지역만 1~2건, 이후 캐시, 지오코딩 꺼짐이면 호출 0건", async () => {
  const calls = [];
  const rc = createRegionCenters({ filePath: UNWRITABLE, geocodePlace: async (q) => { calls.push(q); return q === "경기도 고양시" ? { lat: 37.65, lng: 126.83 } : null; } });
  assert.deepEqual({ ...(await rc.ensureOne(CATALOG, "J10", "고양시")) }, { lat: 37.65, lng: 126.83 });
  assert.deepEqual(calls, ["경기도 고양시"]);                          // 다른 지역·시도는 부르지 않음
  await rc.ensureOne(CATALOG, "J10", "고양시");
  assert.equal(calls.length, 1);                                      // 두 번째는 캐시
  assert.equal(await rc.ensureOne(CATALOG, "J10", "성남시", { enabled: false }), null);
  assert.equal(calls.length, 1);                                      // 꺼짐이면 호출 없음 (실패로도 기록하지 않음)
  assert.equal(await rc.ensureOne(CATALOG, "J10", "없는시"), null);   // 목록에 없는 지역은 부르지 않음
  assert.equal(calls.length, 1);
});

test("서버: Vercel에서는 /tmp에 저장, 전국 좌표 일괄 생성 안 함, 지역 좌표를 학원 데이터와 함께 전달", () => {
  const src = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(src, /process\.env\.DATA_DIR \|\| \(SERVERLESS \? "\/tmp\/hakwon-bee"/);
  assert.match(src, /if \(miss\.length && SERVERLESS\)/);
  assert.match(src, /regionCenters\.ensureOne\(REGION_CATALOG, atpt, sigun, \{ enabled: geocoder\.enabled \}\)/);
  assert.match(src, /center: center \?\? undefined/);
  assert.match(src, /SERVERLESS \? 500 : 5000/);
  for (const f of ["geocode-cache.json", "region-centers.json", "plan-usage.json"]) assert.match(src, new RegExp(`path\\.join\\(RUNTIME_DIR, "${f}"\\)`));
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /state\.centerPending = !c;/);
  assert.match(app, /if \(state\.centerPending && body\.center/);
});
