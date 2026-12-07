// 현재 위치로 첫 화면 지역 정하기 (NAVER Reverse Geocoding) — 실제 네트워크·실제 키 사용 안 함
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGeocoder } from "../lib/geocode.js";
import { matchRegion, sidoShort } from "../lib/locate.js";

const catalog = JSON.parse(fs.readFileSync(new URL("../data/regions.json", import.meta.url), "utf8"));
const root = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

// 가짜 Reverse Geocoding 응답 (NAVER v2 gc 형식)
const revBody = (area1, area2, area3 = "") => ({
  status: { code: 0, name: "ok" },
  results: [{ name: "admcode", region: { area0: { name: "kr" }, area1: { name: area1 }, area2: { name: area2 }, area3: { name: area3 } } }],
});
function fakeReverse(handler) {
  const calls = [];
  const fn = async (url) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, coords: u.searchParams.get("coords") });
    const r = await handler(u);
    return typeof r === "number" ? new Response("{}", { status: r }) : new Response(JSON.stringify(r), { status: 200 });
  };
  fn.calls = calls;
  return fn;
}
const make = (fetchImpl, extra = {}) => createGeocoder({ clientId: "TEST_ID_0000", clientSecret: "TEST_SECRET_0000",
  cachePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "loc-")), "c.json"), fetchImpl, minIntervalMs: 0, ...extra });

test("시도 약칭: 정식 이름이 달라도 같은 시도로 맞춤", () => {
  assert.equal(sidoShort("서울특별시"), "서울");
  assert.equal(sidoShort("충청북도"), "충북");
  assert.equal(sidoShort("전북특별자치도"), "전북");
  assert.equal(sidoShort("강원특별자치도"), sidoShort("강원도"));
});

test("NAVER 행정구역 → NEIS 지역: 구가 있는 시·구를 따로 두는 시·세종·새 인천 구", () => {
  const m = (sido, sigungu) => matchRegion(catalog, { sido, sigungu });
  assert.deepEqual(m("경기도", "고양시 일산동구"), { atpt: "J10", sigun: "고양시" });   // NEIS는 '고양시' 하나
  assert.deepEqual(m("경기도", "고양시일산동구"), { atpt: "J10", sigun: "고양시" });    // 붙여 쓴 이름
  assert.deepEqual(m("서울특별시", "강남구"), { atpt: "B10", sigun: "강남구" });
  assert.deepEqual(m("부산광역시", "중구"), { atpt: "C10", sigun: "중구" });           // 같은 이름 구는 시도로 구분
  assert.deepEqual(m("충청북도", "청주시 상당구"), { atpt: "M10", sigun: "상당구" });    // NEIS가 구를 따로 둠 → 구 먼저
  assert.deepEqual(m("세종특별자치시", ""), { atpt: "I10", sigun: "세종특별자치시" });  // 지역이 하나뿐
  assert.deepEqual(m("인천광역시", "제물포구"), { atpt: "E10", sigun: "제물포구" });    // 2026년 새 구
  assert.deepEqual(m("대구광역시", "군위군"), { atpt: "D10", sigun: "군위군" });
  assert.deepEqual(m("강원특별자치도", "춘천시"), { atpt: "K10", sigun: "춘천시" });
});

test("NEIS 지역에 없으면 지어내지 않고 null", () => {
  assert.equal(matchRegion(catalog, { sido: "경기도", sigungu: "없는시" }), null);
  assert.equal(matchRegion(catalog, { sido: "도쿄도", sigungu: "신주쿠구" }), null);
  assert.equal(matchRegion(catalog, null), null);
  assert.equal(matchRegion(null, { sido: "서울특별시", sigungu: "강남구" }), null);
});

test("Reverse Geocoding: 좌표는 약 100m 단위로 보내고, 같은 위치는 다시 부르지 않음(메모리)", async () => {
  const api = fakeReverse(() => revBody("경기도", "고양시 일산동구", "마두1동"));
  const g = make(api);
  const v = await g.reverseGeocode(37.652341, 126.777812);
  assert.deepEqual(v, { sido: "경기도", sigungu: "고양시 일산동구", dong: "마두1동" });
  assert.equal(api.calls[0].path, "/map-reversegeocode/v2/gc");
  assert.equal(api.calls[0].coords, "126.778,37.652");         // 경도,위도 · 소수 셋째 자리
  await g.reverseGeocode(37.65229, 126.77791);                  // 같은 100m 칸
  assert.equal(api.calls.length, 1);
  assert.equal(g.usedToday(), 1);                               // 하루 상한은 지오코딩과 함께 셈
});

test("Reverse Geocoding 결과는 캐시 파일에 쓰지 않음", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loc-file-"));
  const file = path.join(dir, "c.json");
  const g = createGeocoder({ clientId: "TEST_ID_0000", clientSecret: "TEST_SECRET_0000", cachePath: file, minIntervalMs: 0,
    fetchImpl: fakeReverse(() => revBody("서울특별시", "강남구", "대치1동")) });
  await g.reverseGeocode(37.4999, 127.0581);
  g.flush();
  const saved = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  assert.doesNotMatch(saved, /127\.058|37\.500|대치1동|강남구/); // 사용량 숫자만 남고 위치·지역 이름은 없음
});

test("Reverse Geocoding: 결과 없음(바다 등)은 null, 키·꺼짐이면 호출 0건", async () => {
  const api = fakeReverse(() => ({ status: { code: 3, name: "no results" }, results: [] }));
  assert.equal(await make(api).reverseGeocode(35.0, 125.0), null);
  const off = fakeReverse(() => revBody("서울특별시", "강남구"));
  const g = createGeocoder({ clientId: "", clientSecret: "", cachePath: path.join(os.tmpdir(), "none.json"), fetchImpl: off });
  assert.equal(await g.reverseGeocode(37.5, 127.0), null);
  assert.equal(off.calls.length, 0);
});

test("Reverse Geocoding이 콘솔에서 꺼져 401이어도 주소 지오코딩은 막지 않음 (인증 차단을 따로 셈)", async () => {
  let t = Date.parse("2026-12-07T00:00:00Z");
  const api = fakeReverse((u) => (u.pathname.includes("reverse") ? 401
    : { status: "OK", addresses: [{ roadAddress: "경기도 고양시 일산동구 강석로 1", x: "126.77", y: "37.65" }] }));
  const g = make(api, { now: () => t });
  await assert.rejects(g.reverseGeocode(37.65, 126.77), (e) => e.auth && /Reverse Geocoding/.test(e.message));
  await assert.rejects(g.reverseGeocode(37.70, 126.80));        // 10분 동안은 부르지 않음
  assert.equal(api.calls.filter((c) => c.path.includes("reverse")).length, 1);
  const r = await g.geocode("경기도 고양시 일산동구 강석로 1"); // 주소 지오코딩은 정상
  assert.equal(r.status, "ok");
});

test("서버 /api/locate: 국내 범위 검사·IP별 횟수 제한·위치를 로그에 남기지 않음", () => {
  const s = root("server.js");
  const route = s.slice(s.indexOf('app.get("/api/locate"'), s.indexOf('app.get("/api/geocode/status"'));
  assert.ok(route.length > 100);
  assert.match(route, /lat >= 33 && lat <= 38\.7 && lng >= 124\.5 && lng <= 132/);
  assert.match(route, /locateAllowed\(req\.ip\)/);
  assert.match(route, /matchRegion\(REGION_CATALOG, place\)/);
  assert.match(route, /no-store/);
  // 로그에는 오류 종류만 — 위도·경도 변수를 찍지 않음
  for (const line of route.split("\n").filter((l) => /console\./.test(l))) assert.doesNotMatch(line, /\blat\b|\blng\b|req\.query/);
});

test("화면: 권한을 이미 허용한 경우만 자동, 처음 온 사람은 버튼으로, 마지막 지역은 이름만 저장", () => {
  const app = root("public/js/app.js");
  const start = app.slice(app.indexOf("async function startArea()"), app.indexOf("async function startArea()") + 1400);
  assert.match(start, /navigator\.permissions\?\.query\(\{ name: "geolocation" \}\)/);
  assert.match(start, /=== "granted"/);
  assert.match(start, /useMyLocation\(\{ auto: true, onFail: fallback \}\)/);
  assert.doesNotMatch(start, /getCurrentPosition/);              // 시작할 때 권한 창을 직접 띄우지 않음
  assert.match(app, /store\.set\(LS_LAST_AREA, \{ atpt: region\.atpt, sigun: region\.sigun \}\)/); // 좌표 저장 안 함
  assert.match(app, /if \(auto && seq !== areaSeq\) return;/);    // 늦게 온 결과가 사용자가 고른 지역을 덮지 않음
  assert.match(app, /lat=\$\{here\.lat\.toFixed\(3\)\}&lng=\$\{here\.lng\.toFixed\(3\)\}/);
  assert.match(app, /\$\("#welcomeLocate"\)\.addEventListener\("click", \(\) => useMyLocation\(\)\)/);
  assert.match(root("public/index.html"), /id="welcomeLocate"[^>]*>📍 내 위치로 보기</);
});
