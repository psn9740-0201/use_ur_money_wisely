// NAVER Geocoding 보완 모듈 단위 테스트 (실제 네트워크·실제 키 사용 안 함)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGeocoder, createGeocodeJobs, addressKey, parseRoadAddress, isSameBuilding, isNearbyBuilding, GeocodeLimitError } from "../lib/geocode.js";

const ID = "TEST_CLIENT_ID_123", SECRET = "TEST_CLIENT_SECRET_456";
const tmpCache = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "geo-")), "geocode-cache.json");

// 가짜 Geocoding API: 주소별 응답을 지정, 호출 기록
function fakeApi(table = {}) {
  const calls = [];
  const fn = async (url, opts) => {
    const q = new URL(url).searchParams.get("query");
    calls.push({ q, headers: opts.headers });
    const h = table[q] ?? table["*"];
    if (typeof h === "function") return h(q);
    if (typeof h === "number") return { ok: h < 400, status: h, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ status: "OK", addresses: h ?? [] }) };
  };
  fn.calls = calls;
  return fn;
}
const addr = (roadAddress, x = "127.05", y = "37.50") => ({ roadAddress, x, y });
const make = (fetchImpl, extra = {}) => createGeocoder({ clientId: ID, clientSecret: SECRET, cachePath: tmpCache(), fetchImpl, minIntervalMs: 0, ...extra });

test("주소 해석: 도로명·건물번호·시군구, 상세주소를 뗀 캐시 키", () => {
  assert.deepEqual(parseRoadAddress("서울특별시 강남구 강남대로94길 15 3층"), { road: "강남대로94길", num: "15", gu: ["강남구"] });
  assert.equal(addressKey("제주특별자치도 제주시 아란2길 56, 202호"), "제주특별자치도 제주시 아란2길 56");
  assert.equal(addressKey("제주특별자치도  제주시 아란2길 56"), "제주특별자치도 제주시 아란2길 56");
  assert.equal(parseRoadAddress("경기도 고양시 마두동 753-4"), null, "지번 주소는 해석하지 않음");
});

test("같은 건물 판정: 시도·시군구·도로명·건물번호가 모두 맞아야 함", () => {
  assert.equal(isSameBuilding("서울특별시 강남구 삼성로 212", "서울특별시 강남구 삼성로 212 은마상가"), true);
  assert.equal(isSameBuilding("서울특별시 강남구 삼성로 212", "서울특별시 강남구 삼성로 21"), false);
  assert.equal(isSameBuilding("서울특별시 중구 세종대로 110", "부산광역시 중구 세종대로 110"), false);
  assert.equal(isSameBuilding("전라북도 전주시 완산구 팔달로 1", "전북특별자치도 전주시 완산구 팔달로 1"), true);
});

test("성공 결과는 저장되고, 같은 주소(상세주소만 다른 경우 포함)는 다시 호출하지 않는다", async () => {
  const api = fakeApi({ "서울특별시 강남구 삼성로 212": [addr("서울특별시 강남구 삼성로 212 은마상가", "127.0626", "37.4993")] });
  const g = make(api);
  const r = await g.geocode("서울특별시 강남구 삼성로 212");
  assert.deepEqual([r.status, r.lat, r.lng], ["ok", 37.4993, 127.0626]);
  const again = await g.geocode("서울특별시 강남구 삼성로 212, 3층");
  assert.equal(again.cached, true);
  assert.equal(api.calls.length, 1);
  assert.deepEqual(g.lookup("서울특별시 강남구 삼성로 212 2층"), { lat: 37.4993, lng: 127.0626 });
  assert.equal(api.calls[0].headers["x-ncp-apigw-api-key"], SECRET, "인증은 요청 헤더로만");
});

test("다른 건물이 나오면(불일치) 좌표를 지정하지 않는다", async () => {
  const api = fakeApi({ "*": [addr("서울특별시 강남구 삼성로 21")] });
  const g = make(api);
  const r = await g.geocode("서울특별시 강남구 삼성로 212");
  assert.deepEqual([r.status, r.reason], ["fail", "mismatch"]);
  assert.equal(g.lookup("서울특별시 강남구 삼성로 212"), null);
});

test("결과 없음은 not_found, 해석 불가 주소는 API를 호출하지 않고 unclear", async () => {
  const api = fakeApi({ "*": [] });
  const g = make(api);
  assert.equal((await g.geocode("인천광역시 연수구 없는로 999")).reason, "not_found");
  assert.equal((await g.geocode("경기도 고양시 마두동 753-4")).reason, "unclear");
  assert.equal(api.calls.length, 1);
  // 실패도 저장되어 재시도 기간(30일) 전에는 다시 호출하지 않음
  await g.geocode("인천광역시 연수구 없는로 999");
  assert.equal(api.calls.length, 1);
});

test("실패한 주소는 30일이 지나면 다시 시도한다", async () => {
  let t = Date.parse("2026-11-01T00:00:00Z");
  const api = fakeApi({ "*": [] });
  const g = make(api, { now: () => t });
  await g.geocode("인천광역시 연수구 없는로 999");
  t += 31 * 864e5;
  assert.equal(g.needsLookup("인천광역시 연수구 없는로 999"), true);
  await g.geocode("인천광역시 연수구 없는로 999");
  assert.equal(api.calls.length, 2);
});

test("같은 주소를 동시에 요청하면 API는 한 번만 호출", async () => {
  const api = fakeApi({ "*": async (q) => { await new Promise((r) => setTimeout(r, 20)); return { ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }; } });
  const g = make(api);
  const rs = await Promise.all(Array.from({ length: 5 }, () => g.geocode("서울특별시 강남구 역삼로 315")));
  assert.ok(rs.every((r) => r.status === "ok"));
  assert.equal(api.calls.length, 1);
});

test("일일 호출 상한을 넘으면 호출하지 않고 GeocodeLimitError", async () => {
  const api = fakeApi({ "*": (q) => ({ ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }) });
  const g = make(api, { dailyLimit: 2 });
  await g.geocode("서울특별시 강남구 역삼로 1");
  await g.geocode("서울특별시 강남구 역삼로 2");
  await assert.rejects(g.geocode("서울특별시 강남구 역삼로 3"), GeocodeLimitError);
  assert.equal(api.calls.length, 2);
  assert.equal(g.usedToday(), 2);
});

test("인증 오류(401)·일시 오류는 저장하지 않아 나중에 다시 시도할 수 있다", async () => {
  const auth = make(fakeApi({ "*": 401 }));
  await assert.rejects(auth.geocode("서울특별시 강남구 역삼로 1"), (e) => e.auth === true && !e.message.includes(SECRET));
  assert.equal(auth.needsLookup("서울특별시 강남구 역삼로 1"), true);

  let n = 0;
  const flaky = fakeApi({ "*": (q) => (++n === 1 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }) });
  const g = make(flaky);
  assert.equal((await g.geocode("서울특별시 강남구 역삼로 2")).status, "ok", "503 후 재시도 성공");
  assert.equal(flaky.calls.length, 2);
});

test("영구 캐시: 새 인스턴스가 파일에서 읽어 재사용하고, 파일에 인증 정보가 없다", async () => {
  const cachePath = tmpCache();
  const api = fakeApi({ "*": (q) => ({ ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }) });
  const g1 = createGeocoder({ clientId: ID, clientSecret: SECRET, cachePath, fetchImpl: api, minIntervalMs: 0 });
  await g1.geocode("인천광역시 연수구 해돋이로 107");
  g1.flush();
  const text = fs.readFileSync(cachePath, "utf8");
  assert.ok(!text.includes(SECRET) && !text.includes(ID));
  const g2 = createGeocoder({ clientId: ID, clientSecret: SECRET, cachePath, fetchImpl: api, minIntervalMs: 0 });
  assert.ok(g2.lookup("인천광역시 연수구 해돋이로 107"));
  await g2.geocode("인천광역시 연수구 해돋이로 107");
  assert.equal(api.calls.length, 1);
});

test("인증 정보가 없으면 호출하지 않고 skipped (좌표 없음 유지)", async () => {
  const api = fakeApi({});
  const g = createGeocoder({ clientId: "", clientSecret: "", cachePath: tmpCache(), fetchImpl: api });
  assert.equal((await g.geocode("서울특별시 강남구 역삼로 1")).status, "skipped");
  assert.equal(api.calls.length, 0);
});

test("지역 작업: 필요한 주소만 중복 없이 변환하고 진행 상황을 집계", async () => {
  const api = fakeApi({
    "서울특별시 강남구 역삼로 1": [addr("서울특별시 강남구 역삼로 1")],
    "서울특별시 강남구 역삼로 2": [addr("서울특별시 강남구 역삼로 99")], // 불일치
    "*": [],
  });
  const g = make(api);
  await g.geocode("서울특별시 강남구 역삼로 1"); // 이미 저장된 주소
  const jobs = createGeocodeJobs(g);
  const addrs = ["서울특별시 강남구 역삼로 1", "서울특별시 강남구 역삼로 2", "서울특별시 강남구 역삼로 2, 3층", "서울특별시 강남구 역삼로 3"];
  const s0 = jobs.start("B10:강남구", addrs);
  assert.equal(s0.state, "running");
  assert.equal(s0.total, 2, "저장된 주소·중복 주소 제외");
  assert.equal(jobs.start("B10:강남구", addrs).state, "running", "진행 중이면 새로 시작하지 않음");
  while (jobs.status("B10:강남구").state === "running") await new Promise((r) => setTimeout(r, 5));
  const s = jobs.status("B10:강남구");
  assert.deepEqual([s.state, s.done, s.ok, s.fail], ["done", 2, 0, 2]);
  assert.equal(api.calls.length, 3, "처음 1건 + 작업 2건");
});

test("지역 작업: 일일 상한에 걸리면 limited로 멈춘다", async () => {
  const api = fakeApi({ "*": (q) => ({ ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }) });
  const g = make(api, { dailyLimit: 1 });
  const jobs = createGeocodeJobs(g);
  jobs.start("E10:연수구", ["인천광역시 연수구 해돋이로 1", "인천광역시 연수구 해돋이로 2", "인천광역시 연수구 해돋이로 3"]);
  while (jobs.status("E10:연수구").state === "running") await new Promise((r) => setTimeout(r, 5));
  const s = jobs.status("E10:연수구");
  assert.equal(s.state, "limited");
  assert.equal(s.ok, 1);
  assert.equal(api.calls.length, 1);
});

test("일일 상한 다음 날: 같은 지역을 다시 열면 남은 주소만 이어서 변환한다 (한국 시간 자정 기준)", async () => {
  const cachePath = tmpCache();
  const api = fakeApi({ "*": (q) => ({ ok: true, status: 200, json: async () => ({ addresses: [addr(q)] }) }) });
  const addrs = ["인천광역시 연수구 해돋이로 1", "인천광역시 연수구 해돋이로 2", "인천광역시 연수구 해돋이로 3"];
  let clock = Date.parse("2026-12-06T14:00:00Z"); // 한국 12-06 23:00
  const g1 = createGeocoder({ clientId: ID, clientSecret: SECRET, cachePath, fetchImpl: api, minIntervalMs: 0, dailyLimit: 1, now: () => clock });
  const jobs1 = createGeocodeJobs(g1);
  jobs1.start("E10:연수구", addrs);
  while (jobs1.status("E10:연수구").state === "running") await new Promise((r) => setTimeout(r, 5));
  assert.equal(jobs1.status("E10:연수구").state, "limited");
  assert.equal(api.calls.length, 1);
  // 같은 날 다시 열면 호출 없이 바로 limited
  jobs1.start("E10:연수구", addrs);
  while (jobs1.status("E10:연수구").state === "running") await new Promise((r) => setTimeout(r, 5));
  assert.equal(api.calls.length, 1, "같은 날에는 더 호출하지 않음");
  g1.flush();
  // 한국 자정이 지나면(12-07 00:30 KST = 12-06 15:30 UTC) 사용량이 새로 시작되고, 서버를 다시 켜도 파일 캐시로 이어 간다
  clock = Date.parse("2026-12-06T15:30:00Z");
  const g2 = createGeocoder({ clientId: ID, clientSecret: SECRET, cachePath, fetchImpl: api, minIntervalMs: 0, dailyLimit: 5, now: () => clock });
  assert.equal(g2.usedToday(), 0, "UTC로는 아직 12-06이지만 한국 날짜가 바뀌어 0");
  const jobs2 = createGeocodeJobs(g2);
  const st = jobs2.start("E10:연수구", addrs);
  assert.equal(st.total, 2, "이미 변환한 1곳은 빼고 남은 2곳만");
  while (jobs2.status("E10:연수구").state === "running") await new Promise((r) => setTimeout(r, 5));
  assert.equal(jobs2.status("E10:연수구").state, "done");
  assert.equal(api.calls.length, 3, "전체 호출 = 첫날 1 + 다음 날 2 (중복 없음)");
});

test("주소 정규화: '숫자 번길' 사이 공백을 없애 같은 키로 본다", () => {
  assert.equal(addressKey("경기도 수원시 권선구 권선로 908번길 51"), "경기도 수원시 권선구 권선로908번길 51");
  assert.equal(addressKey("경기도 수원시 권선구 권선로908번길 51"), "경기도 수원시 권선구 권선로908번길 51");
  assert.deepEqual(parseRoadAddress("경기도 수원시 권선구 권선로 908번길 51"), { road: "권선로908번길", num: "51", gu: ["수원시", "권선구"] });
  assert.equal(addressKey("서울특별시 강남구 일산로 24 길동빌딩"), "서울특별시 강남구 일산로 24", "건물명 '길…'은 붙이지 않음");
});

test("인접 건물 판정: 같은 도로·같은 쪽, 본번 차이 2 이내, 부번 없음", () => {
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 강남구 역삼로 517"), true);
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 강남구 역삼로 518"), false, "반대편(홀짝 다름)");
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 강남구 역삼로 515"), false, "차이 4");
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 강남구 역삼로 519"), false, "정확 일치는 isSameBuilding 담당");
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 강남구 역삼로 517-1"), false, "부번 있음");
  assert.equal(isNearbyBuilding("서울특별시 강남구 역삼로 519", "서울특별시 서초구 역삼로 517"), false, "다른 구");
});

test("정확 일치가 없으면 인접 건물을 approx로 채택, 정확 일치가 있으면 그것을 우선", async () => {
  const g = make(fakeApi({ "*": [addr("서울특별시 강남구 역삼로 517", "127.1", "37.5")] }));
  const r = await g.geocode("서울특별시 강남구 역삼로 519");
  assert.deepEqual([r.status, r.approx, r.matched], ["ok", true, "서울특별시 강남구 역삼로 517"]);
  const g2 = make(fakeApi({ "*": [addr("서울특별시 강남구 역삼로 517"), addr("서울특별시 강남구 역삼로 519", "127.2", "37.6")] }));
  const r2 = await g2.geocode("서울특별시 강남구 역삼로 519");
  assert.deepEqual([r2.status, r2.approx, r2.lng], ["ok", undefined, 127.2]);
});

test("인증 실패(401) 뒤에는 대기 중이던 주소도 NAVER를 부르지 않고 바로 실패 (Vercel에서 329건 연속 401 사례)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "geo-auth-"));
  let t = Date.parse("2026-12-07T00:00:00Z"), calls = 0;
  const g = createGeocoder({ clientId: "TEST_ID_0000", clientSecret: "TEST_SECRET_0000", cachePath: path.join(dir, "c.json"), minIntervalMs: 0, now: () => t,
    fetchImpl: async () => { calls++; return new Response("{}", { status: 401 }); } });
  const addrs = Array.from({ length: 20 }, (_, i) => `경기도 고양시 일산동구 강석로 ${i + 1}`);
  const results = await Promise.allSettled(addrs.map((a) => g.geocode(a)));
  assert.ok(results.every((r) => r.status === "rejected" && r.reason.auth));
  // 첫 401이 오기 전에 이미 보낸 동시 요청까지만 나가고, 나머지 대기 주소는 부르지 않음
  assert.ok(calls <= 5, `호출 ${calls}건`);
  assert.equal(g.usedToday(), calls);  // 하루 상한도 그만큼만 씀
  const before = calls;
  t += 11 * 60_000;                    // 10분 지나면 다시 시도
  await assert.rejects(g.geocode(addrs[0]));
  assert.equal(calls, before + 1);
});
