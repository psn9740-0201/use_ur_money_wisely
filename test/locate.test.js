// 현재 위치로 첫 화면 지역 정하기 (NAVER Reverse Geocoding) — 실제 네트워크·실제 키 사용 안 함
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createGeocoder, pickNearbyAddresses } from "../lib/geocode.js";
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
  assert.equal(g.usedTodayReverse(), 1);                        // 현 위치 몫으로 셈
  assert.equal(g.usedToday(), 0);                               // 주소 변환 몫은 그대로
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

test("화면: 처음 열 때 이용자의 현 위치 기준 — 허용했으면 바로, 처음이면 먼저 보여 주고 권한을 물음, 거부했으면 다시 묻지 않음", () => {
  const app = root("public/js/app.js");
  const start = app.slice(app.indexOf("async function startArea()"), app.indexOf("async function startArea()") + 1600);
  assert.match(start, /navigator\.permissions\?\.query\(\{ name: "geolocation" \}\)/);
  assert.match(start, /perm === "denied"\) return fallback\(\)/);                          // 거부: 다시 묻지 않음
  assert.match(start, /perm === "granted"\) return useMyLocation\(\{ auto: true, onFail: fallback \}\)/);
  assert.match(start, /await fallback\(\);\s+\/\/ 먼저 보여 주고\s+useMyLocation\(\{ auto: true, ask: true \}\)/); // 처음: 화면 먼저, 그다음 권한
  assert.match(app, /store\.set\(LS_LAST_AREA, \{ atpt: region\.atpt, sigun: region\.sigun \}\)/); // 좌표 저장 안 함
  assert.match(app, /if \(auto && seq !== areaSeq\) \{ msg\.textContent = ""; return; \}/); // 늦게 온 결과가 사용자가 고른 지역을 덮지 않음
  assert.match(app, /lat=\$\{here\.lat\.toFixed\(3\)\}&lng=\$\{here\.lng\.toFixed\(3\)\}/);
  assert.match(app, /\$\("#welcomeLocate"\)\.addEventListener\("click", \(\) => useMyLocation\(\)\)/);
  assert.match(root("public/index.html"), /id="welcomeLocate"[^>]*>📍 내 위치로 보기</);
});

test("하루 몫 분리: 주소 변환이 상한을 다 써도 현 위치 찾기는 동작, 현 위치도 자기 상한에서 멈춤", async () => {
  const api = fakeReverse((u) => (u.pathname.includes("reverse") ? revBody("서울특별시", "양천구")
    : { status: "OK", addresses: [{ roadAddress: "서울특별시 양천구 목동동로 1", x: "126.87", y: "37.52" }] }));
  const g = make(api, { dailyLimit: 1, reverseDailyLimit: 2 });
  await g.geocode("서울특별시 양천구 목동동로 1");
  await assert.rejects(g.geocode("서울특별시 양천구 목동동로 3"), (e) => e.code === "DAILY_LIMIT"); // 주소 몫 소진
  assert.ok(await g.reverseGeocode(37.52, 126.87));             // 현 위치는 됨
  await g.reverseGeocode(37.53, 126.88);
  await assert.rejects(g.reverseGeocode(37.54, 126.89), (e) => e.code === "DAILY_LIMIT"); // 자기 상한(2)
  assert.equal(api.calls.filter((c) => c.path.includes("reverse")).length, 2);
});

// 서버리스: 반경 근처만 좌표 변환
const ac = (id, roadAddress, lat = null, lng = null, fee = false) => ({ id, roadAddress, lat, lng, feeItems: fee ? [{ fee: 100000 }] : [] });
test("반경 근처만: 같은 도로·가까운 번지의 좌표로 위치를 어림해 반경+1km 안만, 가까운 순", () => {
  const center = { lat: 37.6523, lng: 126.7778 };
  const list = [
    ac(1, "경기도 고양시 일산동구 중앙로 1200", 37.6530, 126.7780),        // 좌표 있음(마두 근처)
    ac(2, "경기도 고양시 일산동구 중앙로 1202"),                           // → 1200번 위치로 어림: 가까움
    ac(3, "경기도 고양시 덕양구 화중로 100", 37.6350, 126.8320),            // 좌표 있음(약 5km)
    ac(4, "경기도 고양시 덕양구 화중로 104"),                              // → 멀어서 제외
    ac(5, "경기도 고양시 일산서구 모르는로 5", null, null, true),           // 어림 불가 + 교습비 공개 → 뒤에 포함
    ac(6, "경기도 고양시 일산서구 모르는로 7"),                             // 어림 불가 + 교습비 없음 → 제외
    ac(7, "경기도 고양시 일산동구 중앙로 1202 3층"),                        // 같은 건물 → 한 번만
  ];
  const r = pickNearbyAddresses(list, { center, radiusKm: 2 });
  assert.deepEqual(r.todo, ["경기도 고양시 일산동구 중앙로 1202", "경기도 고양시 일산서구 모르는로 5"]);
  assert.equal(r.deferred, 2);
  // 반경을 넓히면 먼 곳도 포함
  assert.ok(pickNearbyAddresses(list, { center, radiusKm: 5 }).todo.includes("경기도 고양시 덕양구 화중로 104"));
  // 기준 위치가 없으면(지역 전체) 교습비 공개 학원만, 최대 개수 지킴
  assert.deepEqual(pickNearbyAddresses(list, {}).todo, ["경기도 고양시 일산서구 모르는로 5"]);
  assert.equal(pickNearbyAddresses(list, { center, radiusKm: 5, max: 1 }).todo.length, 1);
  // 이미 변환한(캐시) 주소는 고르지 않음
  assert.deepEqual(pickNearbyAddresses(list, { center, radiusKm: 2, needsLookup: (k) => !k.includes("1202") }).todo, ["경기도 고양시 일산서구 모르는로 5"]);
});

test("서버: 서버리스에서는 반경 근처만 변환하고, 현 위치 하루 상한을 따로 둠", () => {
  const s = root("server.js");
  assert.match(s, /const GEOCODE_NEARBY = SERVERLESS \|\| process\.env\.GEOCODE_SCOPE === "nearby"/);
  assert.match(s, /nearby = pickNearbyAddresses\(academies, \{ center, radiusKm,/);
  assert.match(s, /geoJobs\.start\(regionKey, nearby\.todo\)/);
  assert.match(s, /reverseDailyLimit: Number\(process\.env\.LOCATE_DAILY_LIMIT\) > 0 \? Number\(process\.env\.LOCATE_DAILY_LIMIT\) : 300/);
});

test("화면: 시군구 좌표가 대부분 없으면 '가장 가까운 시군구'로 추측하지 않음, 자동 실패는 안내, 기준 위치를 서버에 보냄", () => {
  const app = root("public/js/app.js");
  assert.match(app, /regions\.filter\(\(r\) => r\.lat != null\)\.length \/ regions\.length < 0\.9\) return null/);
  assert.match(app, /auto \? Display\.USER_MSG\.geoAutoFail : Display\.USER_MSG\.geoNoRegion/);
  assert.match(app, /qs\.set\("lat", state\.center\.lat\.toFixed\(3\)\)/);
  assert.match(app, /function refreshNearby\(\)/);
});
