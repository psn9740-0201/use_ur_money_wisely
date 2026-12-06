// 화면 표시 규칙 (public/js/display.js) — 브라우저 없이 오프라인 검증
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { mergeAcademies } from "../lib/publicData.js";

const sandbox = { window: {}, AbortController, setTimeout, clearTimeout }; // 브라우저 전역 중 timeoutFetch가 쓰는 것
vm.runInNewContext(fs.readFileSync(new URL("../public/js/display.js", import.meta.url), "utf8"), sandbox);
const D = sandbox.window.Display;
const arr = (x) => [...x]; // vm 안에서 만든 배열을 현재 환경의 배열로 (deepEqual 비교용)
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/goyang-subject-regression.json", import.meta.url), "utf8")).rows;
const byName = Object.fromEntries(mergeAcademies(fixture, []).map((a) => [a.name, a]));

test("토글 '교습비 확인 가능한 곳만 보기' 기본값은 OFF (코드·HTML 모두)", () => {
  assert.equal(D.ONLY_FEE_DEFAULT, false);
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const input = html.match(/<input[^>]*id="onlyFeeToggle"[^>]*>/)[0];
  assert.doesNotMatch(input, /checked/);
  assert.match(html, /교습비 확인 가능한 곳만 보기/);
});

test("교습비 없는 곳: 배지 없음, NEIS 학원 정보조회 링크(새 탭) 있음", () => {
  const a = byName["이음스피치학원"]; // 2026-12-06 고양시 실제 데이터: 교습비 빈칸
  assert.equal(a.feeItems.length, 0);
  assert.equal(D.feeBadgeText(a), null);
  const html = D.noFeeDetailHtml();
  assert.match(html, /교습비가 공개 데이터에 없어요\./);
  assert.match(html, /href="https:\/\/hakwon\.neis\.go\.kr" target="_blank" rel="noopener noreferrer">NEIS 학원 정보조회에서 확인하기/);
});

test("구미진국어교습소: THCC_OTHBC_YN=N이어도 금액이 있으면 '교습비 정보 있음'", () => {
  const raw = fixture.find((r) => r.ACA_NM.trim() === "구미진국어교습소");
  assert.equal(raw.THCC_OTHBC_YN, "N");
  const a = byName["구미진국어교습소"];
  assert.ok(a.feeItems.length > 0);
  assert.equal(D.feeBadgeText(a), "가격 정보 있음");
});

test("교습소만 '교습소 · 소규모', 학원은 표시 없음", () => {
  assert.equal(D.typeNote({ type: "교습소" }), "교습소 · 소규모");
  assert.equal(D.typeNote({ type: "학원" }), "");
});

test("정렬: 교습비 있는 곳 먼저 → 거리순 / 낮은 순이면 교습비 있는 곳만 가격순, 없는 곳은 맨 뒤 거리순", () => {
  const f = (name, fee, distance) => ({ name, fee, distance, lat: 1, items: fee == null ? [] : [{ fee }] });
  const list = [f("미등록가까움", null, 0.1), f("비쌈먼곳", 400000, 3), f("쌈중간", 150000, 1), f("미등록먼곳", null, 2), f("중간가까움", 250000, 0.5)];
  assert.deepEqual(arr(D.sortAcademies(list, "distance").map((a) => a.name)), ["중간가까움", "쌈중간", "비쌈먼곳", "미등록가까움", "미등록먼곳"]);
  assert.deepEqual(arr(D.sortAcademies(list, "monthly").map((a) => a.name)), ["쌈중간", "중간가까움", "비쌈먼곳", "미등록가까움", "미등록먼곳"]);
  assert.deepEqual(arr(D.sortAcademies(list, "monthlyDesc").map((a) => a.name)), ["비쌈먼곳", "중간가까움", "쌈중간", "미등록가까움", "미등록먼곳"]);
});

test("배너 3줄과 시세 문구 표본 수", () => {
  assert.deepEqual(arr(D.bannerLines({ region: "고양시", total: 2299, withFee: 421, stale: 264 })), [
    "고양시 전체에서 학원·교습소 2,299곳 중 421곳의 가격이 공개돼 있어요",
    "규모가 큰 학원은 가격이 공개 자료에 없는 경우가 많아요",
    "가격이 공개된 421곳 중 264곳은 1년 넘게 바뀌지 않은 자료예요",
  ]);
  assert.equal(D.statsWithBasis({ n: 85, text: "교습소 보통 20만~34만 원 · 가운데 가격 25.4만 원" }), "가격 공개 85곳 기준 · 교습소 보통 20만~34만 원 · 가운데 가격 25.4만 원");
  assert.equal(D.statsWithBasis({ n: 5, text: "가격 공개 5곳" }), "가격 공개 5곳", "10곳 미만은 중복 없이");
});

test("전화번호: 지금국어교습소(NEIS FA_TELNO=\"null\" 문자열) → 버튼 없음, 미등록 안내와 네이버 지도 링크", () => {
  const raw = fixture.find((r) => r.ACA_NM.trim() === "지금국어교습소");
  assert.equal(raw.FA_TELNO, "null", "2026-12-06 고양시 실제 응답");
  const a = byName["지금국어교습소"];
  assert.equal(a.tel, null, "서버 정리 단계에서 null");
  assert.equal(D.cleanTel("null"), null);
  for (const v of [null, undefined, "", "  ", "undefined", "NULL", "-", "없음"]) assert.equal(D.cleanTel(v), null, String(v));
  assert.equal(D.cleanTel(" 031-123-4567 "), "031-123-4567");
  const html = D.noTelHtml("지금국어교습소");
  assert.match(html, /전화번호 미등록 · <a href="https:\/\/map\.naver\.com\/p\/search\/%EC%A7%80%EA%B8%88%EA%B5%AD%EC%96%B4%EA%B5%90%EC%8A%B5%EC%86%8C" target="_blank" rel="noopener noreferrer">지도 앱에서 찾아보기<\/a>/);
  assert.doesNotMatch(html, /null|undefined/);
});

test("메타 첫 항목은 서비스 과목명(최대 2개): '국어 · 교습소 · 소규모'", () => {
  assert.equal(D.metaLine(byName["지금국어교습소"]), "국어 · 교습소 · 소규모");
  assert.equal(D.metaLine({ subjects: ["수학", "영어", "국어"], type: "학원" }), "수학·영어");
  assert.equal(D.metaLine({ subjects: [], type: "교습소" }), "과목 정보 없음 · 교습소 · 소규모");
});

test("최근 검색 마두동: 저장된 수(2,274) 대신 동 목록에서 다시 계산(278)", () => {
  const raw = JSON.parse(fs.readFileSync(new URL("../data/dongs.json", import.meta.url), "utf8"));
  const i = Object.fromEntries(raw.fields.map((f, n) => [f, n]));
  const dongs = raw.items.map((v) => ({ atpt: v[i.atpt], sigun: v[i.sigun], gu: v[i.gu], dong: v[i.dong], edu: v[i.edu] }));
  const offices = [{ code: "J10", name: "경기", regions: [{ sigun: "고양시", edu: 2274 }] }];
  const landmarks = [{ name: "고양시 일산동구 마두동", atpt: "J10", sigun: "고양시" }];
  const old = { type: "landmark", name: "고양시 일산동구 마두동", label: "마두동", sub: "경기 고양시 일산동구 · 학원 2,274곳" };
  assert.equal(D.recentSub(old, { dongs, offices, landmarks }), "경기 고양시 일산동구 · 학원 278곳");
  assert.equal(D.recentSub({ type: "region", atpt: "J10", sigun: "고양시", sub: "옛값" }, { dongs, offices, landmarks }), "경기 · 학원 2,274곳");
});

test("성인 전용: '어학(성인)'·대상 성인뿐 → 기본 제외, '성인'을 고르면 표시", () => {
  assert.equal(D.isAdultOnly({ course: "어학(성인)", grades: ["성인"] }), true);
  assert.equal(D.isAdultOnly({ course: "컴퓨터(소)", grades: ["성인"] }), true);
  assert.equal(D.isAdultOnly({ course: "어학(성인)", grades: ["초등", "성인"] }), false, "초·중·고 대상이 있으면 일반");
  assert.equal(D.isAdultOnly({ course: "보습", grades: [] }), false);
  assert.equal(D.showAdult(new Set(["성인"])), true);
  assert.equal(D.showAdult(new Set()), false);
});

test("비교 화면: 대표 가격은 정규 과정 중앙값, 안내는 고정 3줄 (+갱신일 차이 1년 초과 시 1줄)", () => {
  // 고양덕은링키영어교습소 형태: 특강은 제외
  const p = D.repPrice([{ fee: 62000 }, { fee: 197000 }, { fee: 238000 }, { fee: 600000, special: true }]);
  assert.deepEqual([p.rep, p.lo, p.hi, p.n], [197000, 62000, 238000, 3]);
  assert.equal(D.repPrice([]), null);
  assert.equal(D.compareNotes(["2026-07-26", "2026-07-26"]).length, 3);
  assert.equal(D.compareNotes(["2024-04-07", "2026-07-26"])[3], "학원끼리 교육청 자료 날짜가 1년 넘게 차이 나요.");
  assert.doesNotMatch(D.compareNotes([]).join(" "), /습니다|입니다/);
});

test("좌표 준비 중 안내: 남은 학원 수, 한도 도달 시 '내일 이어서'", () => {
  assert.equal(D.geoPendingText({ pending: 0 }), "");
  assert.equal(D.geoPendingText(null), "");
  assert.equal(D.geoPendingText({ pending: 266, job: { state: "running" } }), "위치 정보를 준비 중인 학원 266곳이 있어요");
  assert.equal(D.geoPendingText({ pending: 1203, job: { state: "limited" } }), "위치 정보를 준비 중인 학원 1,203곳이 있어요 · 오늘 변환 한도에 도달해 내일 이어서 준비해요");
});

test("휴대폰(600px 이하): 비교는 카드로 쌓고 표는 숨김, 필터 칩은 줄바꿈 (스타일 규칙 확인)", () => {
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  const blocks = [...css.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
  assert.match(blocks, /\.cmp-scroll \{ display: none; \}/);
  assert.match(blocks, /\.cmp-cards \{ display: grid;/);
  assert.match(blocks, /\.filter-bar \{ flex-wrap: wrap; overflow: visible;/);
  assert.match(css, /\.cmp-cards \{ display: none; \}/, "넓은 화면에서는 카드 숨김");
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /class="cmp-cards"/);
  assert.match(app, /ROWS\.map\(\(r\) => `<div class="cmp-card-row/, "카드도 표와 같은 비교 항목(ROWS)을 사용");
});

test("비교함 바: 휴대폰에서는 오른쪽 아래 작은 버튼(이름 칩 숨김), 바가 있으면 목록 아래 여백 (스타일 규칙 확인)", () => {
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  const phone = [...css.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
  assert.match(phone, /\.compare-tray \{ left: auto; right: 16px; bottom: 16px; transform: none;/);
  assert.match(phone, /\.compare-tray \.tray-item \{ display: none; \}/);
  assert.match(phone, /\.compare-tray \.tray-hint \{ display: none; \}/, "1곳일 때도 바가 넓어지지 않게");
  assert.match(css, /body\.has-tray \.strip \{ padding-bottom: 104px; \}/);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /classList\.toggle\("has-tray", list\.length > 0\)/);
  assert.match(app, /비교하기 <span class="tray-n">\$\{list\.length\}<\/span>/);
});

test("크기 조절 범위: 오른쪽 패널(340~760px, 지도 360px 이상, 높이 50~100%)과 '월 교습비' 박스", () => {
  const stage = { stageW: 1440, stageH: 835 };
  const p = (w, h) => { const c = D.clampPanel({ w, h }, stage); return [c.w, c.h]; };
  assert.deepEqual(p(100, 100), [340, 418], "최소: 너비 340, 높이 화면의 50%");
  assert.deepEqual(p(2000, 2000), [760, 835], "최대: 너비 760, 높이 화면 전체");
  assert.deepEqual(p(500, 600), [500, 600]);
  assert.deepEqual(p(null, null), [null, null], "기본 크기");
  assert.equal(D.clampPanel({ w: 2000 }, { stageW: 1000, stageH: 700 }).w, 640, "지도는 최소 360px 남김");
  const hero = (w, h, maxW = 320, minH = 96) => { const c = D.clampHero({ w, h }, { maxW, minH }); return [c.w, c.h]; };
  assert.deepEqual(hero(50, 10), [200, 96], "최소: 너비 200, 높이는 내용 높이 (글자 겹침 방지)");
  assert.deepEqual(hero(900, 900), [320, 360], "최대: 칸 너비, 높이 360");
  assert.deepEqual(hero(250, 200), [250, 200]);
  assert.deepEqual(hero(300, 100, 180, 420), [180, 420], "칸이 좁거나 내용이 길면 그 값을 따름");
});

test("오류 문구: 개발자용·영어 원문은 사용자 문구로 바꾸고, 서버의 한국어 안내는 그대로", () => {
  const M = D.USER_MSG;
  assert.equal(D.safeMessage("공공 API 응답 시간이 초과되었습니다."), "공공 API 응답 시간이 초과되었습니다.");
  assert.equal(D.safeMessage("오늘 AI 플랜은 10번까지 만들 수 있어요. 내일 다시 이용해 주세요.", M.plan), "오늘 AI 플랜은 10번까지 만들 수 있어요. 내일 다시 이용해 주세요.");
  for (const dev of ["Failed to fetch", "TypeError: x is undefined", "서버에 연결할 수 없습니다. `npm start`로 서버를 실행한 뒤 http://localhost:3000 으로 접속해 주세요.",
    "네이버 지도 인증에 실패했습니다. NCP 콘솔에서 Maps 애플리케이션의 Web 서비스 URL에 http://localhost:3000 이 등록되어 있는지 확인해 주세요.",
    "공공 API 서버 오류 (HTTP 502)", "", null, "Internal Server Error"]) {
    assert.equal(D.safeMessage(dev, M.data), M.data, String(dev));
  }
  assert.equal(D.isNetworkError(new TypeError("Failed to fetch")), true);
  assert.equal(D.isNetworkError(new Error("오늘 한도")), false);
  assert.equal(D.OFFICE_NAMES.J10, "경기");
  for (const m of Object.values(M)) assert.doesNotMatch(m, /npm|localhost|NCP|HTTP|Failed|습니다/, m);
});

test("화면 코드에 개발자용 오류 문구가 남아 있지 않다 (npm start·NCP 콘솔·err.message 직접 표시)", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /npm start/);
  // 지도 오류의 자세한 원인(NCP 콘솔 안내 등)은 console.warn으로만, 화면에는 사용자 문구만
  const fn = app.slice(app.indexOf("function showMapError"), app.indexOf("window.navermap_authFailure"));
  assert.match(fn, /console\.warn\("\[지도\]", detail\)/);
  assert.doesNotMatch(fn, /esc\(detail\)|\$\{detail\}/, "detail을 화면에 넣지 않음");
  assert.match(app, /el\.innerHTML = `<strong>지도를 불러오지 못했어요<\/strong><span>\$\{esc\(Display\.USER_MSG\.map\)\}<\/span>`/);
  assert.doesNotMatch(app, /textContent = `\$\{err\.message\}/, "오류 원문을 화면에 직접 쓰지 않음");
});

test("제한 시간: 응답이 없으면 TimeoutError, 바깥에서 취소하면 AbortError, 제때 오면 그대로", async () => {
  const never = (url, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  await assert.rejects(D.timeoutFetch("/x", { timeoutMs: 30, fetchImpl: never }), (e) => e.name === "TimeoutError");
  const ctrl = new AbortController();
  const p = D.timeoutFetch("/x", { timeoutMs: 5000, fetchImpl: never, signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.equal(await D.timeoutFetch("/x", { timeoutMs: 1000, fetchImpl: async () => "ok" }), "ok");
  assert.equal(D.TIMEOUTS.data, 30000);
  assert.equal(D.TIMEOUTS.plan, 45000);
});

test("장소 검색: 연결 끊김·서버 오류는 기억하지 않고(retry) 다시 시도, 결과·없음만 기억", () => {
  assert.equal(D.placeOutcome({ error: new TypeError("Failed to fetch") }), "retry");
  assert.equal(D.placeOutcome({ ok: false, body: { status: "error" } }), "retry");
  assert.equal(D.placeOutcome({ ok: true, body: { status: "ok", lat: 1 } }), "ok");
  assert.equal(D.placeOutcome({ ok: true, body: { status: "none" } }), "none");
  assert.match(D.USER_MSG.placeRetry, /인터넷 연결을 확인하고 다시 Enter/);
});

test("비교함·관심 학원: 현재 지역에 없는 학원 구분과 안내", () => {
  const { present, missing } = D.splitByPresence([1, 2, 999], (id) => id < 100);
  assert.deepEqual([[...present], [...missing]], [[1, 2], [999]]);
  assert.equal(D.otherRegionFavText([]), "");
  assert.equal(D.otherRegionFavText(["성남테스트수학학원"]), "다른 지역 관심 학원 1곳(성남테스트수학학원)은 그 지역을 열면 볼 수 있어요. 마이페이지에서 전체 목록을 확인할 수 있어요.");
  assert.match(D.otherRegionFavText(["가", "나", "다", "라"]), /4곳\(가, 나 외 2곳\)/);
});

test("출처 한 줄: 교육부·한국교육학술정보원 NEIS, 경기데이터드림, NAVER, 신고 금액 면책", () => {
  for (const w of ["교육부", "한국교육학술정보원", "NEIS", "경기데이터드림", "NAVER", "교육청에 알린 금액"]) assert.match(D.SOURCE_TEXT, new RegExp(w));
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /<p class="source-note" id="sourceNote"><\/p>/);
});

test("배너: 주소로 위치를 못 찾은 학원 한 줄 (0곳이면 없음)", () => {
  assert.equal(D.geoFailedText(0), "");
  assert.equal(D.geoFailedText(6), "주소로 위치를 찾지 못한 학원 6곳은 지도에는 없고 목록에만 있어요");
});

test("ⓘ 패널 숫자는 배너와 같은 기준 (성인 전용 제외 안내)", () => {
  const t = D.dataCountText({ total: 2284, withFee: 420, withLoc: 2280, adultHidden: 15 });
  assert.match(t, /^NEIS 교과 학원 2,284곳 중 교습비 확인 420곳 · 위치 확인 2,280곳/);
  assert.match(t, /위치 정보 없음 4곳/);
  assert.match(t, /성인 전용 15곳은 학년에서 '성인'을 고르면 보여요$/);
  assert.doesNotMatch(D.dataCountText({ total: 10, withFee: 1, withLoc: 10 }), /성인|위치 정보 없음/);
});

test("위치 권한: 요청 전 쓰임새 안내, 거부하면 검색·권한 켜는 방법 안내", () => {
  assert.match(D.USER_MSG.geoNotice, /저장하지 않아요/);
  assert.match(D.USER_MSG.geoDenied, /지역 이름으로 검색/);
  assert.match(D.USER_MSG.geoDenied, /위치 권한을 켜/);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const geo = app.slice(app.indexOf("function useMyLocation"), app.indexOf("getCurrentPosition"));
  assert.match(geo, /USER_MSG\.geoNotice/); // 권한 창 전에 안내
});

test("마이페이지 저장 정보 지우기: app.js가 쓰는 저장 키와 같음", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  for (const k of Object.values(D.STORAGE_KEYS)) assert.ok(app.includes(`"${k}"`), k);
  assert.match(app, /data-clear-store="recent"/);
  assert.match(app, /data-clear-store="all"/);
});

test("결과 0곳 '필터 초기화' 버튼, AI 플랜 입력 화면 참고용 안내", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /data-action="reset-filters">필터 초기화</);
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="planRef">AI가 만든 참고용 추천이에요/);
});

test("사용자에게 보이는 문구는 '~해요'체 (콘솔 로그·AI 지시문 제외)", () => {
  const files = ["../public/js/app.js", "../public/js/display.js", "../public/index.html", "../lib/publicData.js", "../lib/planRoute.js", "../lib/geocode.js", "../server.js"];
  const bad = [];
  for (const f of files) {
    let src = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    // AI 지시문(모델에게만 보내는 프롬프트)은 사용자에게 보이지 않으므로 제외 (줄 번호는 유지)
    src = src.replace(/const INSTRUCTIONS = `[\s\S]*?`;/, (m) => m.replace(/[^\n]/g, ""));
    src.split("\n").forEach((line, i) => {
      if (!/니다/.test(line)) return; // 습니다·입니다·됩니다 모두
      if (/^\s*\/\/|console\.(log|warn|error)|showMapError\(|new Error\(|'~습니다'|습니다\/g/.test(line)) return; // 개발자용
      bad.push(`${f.slice(3)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

test("상단 관심 학원·비교함 숫자는 지금 지역에 있는 학원만 센다", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function updateNavCounts"), app.indexOf("// ── ⑤ 교습비 비교"));
  assert.match(fn, /splitByPresence\(\[\.\.\.state\.favorites\.keys\(\)\]/);
  assert.match(fn, /set\(\$\("#navFavCount"\), favHere\)/);
  assert.doesNotMatch(fn, /set\(\$\("#navFavCount"\), state\.favorites\.size\)/);
});

test("모바일: 한국어 단어 단위 줄바꿈, 좁은 화면 탭 한 줄, 작은 버튼 누르는 영역 확장", () => {
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  assert.match(css, /body \{ word-break: keep-all; overflow-wrap: break-word; \}/);
  const m600 = css.slice(css.lastIndexOf("@media (max-width: 600px)"));
  assert.match(m600, /\.nav-link \{ flex: 1 0 auto;/);        // 여유 있으면 고르게 채움
  assert.match(m600, /\.nav-links \{[^}]*overflow-x: auto/);  // 아주 좁으면 옆으로 밀기
  for (const sel of [".link-btn::before", ".no-tel a::before", ".fchip-x::before", ".card-cmp::before"]) assert.ok(css.includes(sel), sel);
  // .card-cmp는 absolute 위치라 relative로 덮어쓰면 안 됨
  assert.doesNotMatch(css, /\.card-cmp[^{]*\{ position: relative; \}/);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /가운데\\u00a0가격 \$\{man\(s\.median\)\}\\u00a0원/);
});

test("데스크톱: 비교 표 긴 이름 줄바꿈, 비교함 바가 오른쪽 패널을 덮지 않음, 검색창 포커스 표시", () => {
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.cmp-col-head \.name \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /@media \(min-width: 861px\) \{ \.compare-tray \{ max-width: calc\(100% - 96px\); \} \}/);
  assert.match(css, /\.search-card:focus-within \{ outline: 2px solid var\(--primary\)/);
});

test("키보드: 모달 Tab 가두기 위치 계산", () => {
  assert.equal(D.trapIndex(4, 5, false), 0);   // 마지막에서 Tab → 처음
  assert.equal(D.trapIndex(0, 5, true), 4);    // 처음에서 Shift+Tab → 마지막
  assert.equal(D.trapIndex(2, 5, false), -1);  // 중간은 브라우저 기본 이동
  assert.equal(D.trapIndex(-1, 5, false), 0);  // 모달 밖에 있으면 안으로
  assert.equal(D.trapIndex(-1, 5, true), 4);
  assert.equal(D.trapIndex(0, 0, false), -1);  // 포커스 갈 곳이 없으면 그대로
});

test("키보드·화면 읽기: 슬라이더 단위, 카드 버튼 이름에 학원명", () => {
  assert.equal(D.feeValueText(20, 110), "20만 원");
  assert.equal(D.feeValueText(110, 110), "제한 없음");
  assert.equal(D.cmpBtnLabel("가나학원", false), "가나학원 비교함에 담기");
  assert.equal(D.cmpBtnLabel("가나학원", true), "가나학원 비교함에서 빼기");
  assert.equal(D.favBtnLabel("가나학원", true), "가나학원 관심 학원 해제");
});

test("키보드: 포커스 이동·복귀, Esc 닫기, 건너뛰기, 칩 해제 버튼 (코드 확인)", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  // 1) 비교 모달: 열면 안으로, Tab 가두기, 닫으면 복귀
  assert.match(app, /focusLater\(\$\('#compareModal \[data-close="compareModal"\]'\)\)/);
  assert.match(app, /Display\.trapIndex\(items\.indexOf\(document\.activeElement\)/);
  assert.match(app, /restoreFocus\("compare"/);
  // 2) 상세: 카드 Enter → '← 목록', 열려 있는 동안 뒤 목록 inert, 닫으면 카드로
  assert.match(app, /focusLater\(\$\("#detail \.detail-back"\)\)/);
  assert.match(app, /\$\("\.strip"\)\.inert = open;/);
  // 3) Esc 한 번에 맨 위 하나만: 필터 창 → 비교 → 상세 → AI 플랜 → 마이페이지
  const esc = app.slice(app.indexOf("// Esc: 맨 위에 열린 것"), app.indexOf("// 비교 화면(모달)이 열려 있으면 Tab"));
  const order = ["popover", "compareModal", "sheet-open", "planPanel", "closeMyPanel"].map((k) => esc.indexOf(k));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), order.join(","));
  // 4) 검색 Esc는 포커스 유지 (blur 하지 않음)
  assert.doesNotMatch(app, /closeSearchPanel\(\); searchInput\.blur\(\);/);
  // 5) 칩 ✕는 별도 버튼
  assert.match(app, /x\.className = "fchip-x"/);
  assert.doesNotMatch(app, /<span class="x" data-clear/);
  assert.match(css, /\.fchip-x \{/);
  // 6) 건너뛰기 링크가 body 맨 앞
  assert.match(html, /<body>\s*<a class="skip-link" id="skipLink" href="#resultList">학원 목록으로 건너뛰기<\/a>/);
  // 7) 크기 조절 손잡이 포커스 테두리
  assert.match(css, /\.rs-handle:focus-visible \{ outline: 2px solid/);
  // 8) 화면 읽기 정보
  assert.match(app, /setAttribute\("aria-current", "page"\)/);
  assert.match(app, /aria-expanded/);
  assert.match(html, /id="planPanel" class="overlay-panel" hidden role="dialog"/);
  assert.match(html, /id="myPanel" class="overlay-panel" hidden role="dialog"/);
});

test("키보드: 칩 ✕로 필터를 지우면 포커스가 그 칩으로", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /if \(byKeyboard\) focusLater\(chipOfClear\);/);
});

test("비교 화면 '전체 비우기': 담긴 학원이 있을 때만 보이고, 확인 후 모두 비움", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="cmpClearAll" hidden>전체 비우기</);
  assert.match(app, /\$\("#cmpClearAll"\)\.hidden = state\.compare\.length === 0;/);
  const fn = app.slice(app.indexOf("function clearCompare"), app.indexOf("function toggleCompare"));
  assert.match(fn, /confirm\(/);                       // 실수로 누르지 않게 확인
  assert.match(fn, /state\.compare = \[\];/);
  assert.match(fn, /store\.set\(LS_CMP, state\.compare\)/); // 새로고침해도 비어 있게
  assert.match(fn, /updateNavCounts\(\);/);
});

test("'만' 표기: 소수점 0 없이 목록·시세 같은 형식", () => {
  assert.equal(D.manText(198750), "19.9만");
  assert.equal(D.manText(209960), "21만");   // 예전에는 "21.0만"
  assert.equal(D.manText(250000), "25만");
  assert.equal(D.manText(63000), "6.3만");
});

test("AI 플랜: 과목 필터가 '전체'면 질문 속 과목 하나로 시세·후보 계산", () => {
  const S = ["수학", "영어", "국어", "과학", "사회", "논술", "코딩", "스피치", "외국어"];
  assert.equal(D.subjectFromNote("중학생 수학 학원 2곳 골라주세요, 예산 50만 원", S), "수학");
  assert.equal(D.subjectFromNote("수학이랑 영어 하나씩", S), null);   // 두 과목이면 기존대로(전체)
  assert.equal(D.subjectFromNote("가까운 곳 2곳", S), null);
  assert.equal(D.subjectFromNote("외국어 학원 찾아줘", S), "외국어");  // '외국어' 안의 '국어'는 국어 아님
  assert.equal(D.subjectFromNote("중국어 학원", S), null);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /priceStats\(statsList, subjects\)/);
  assert.match(app, /subjects: \[\.\.\.subjects\]/);
});

test("시세는 교습비 범위 필터 전 목록, 토글 ON에서 '특강만 신고' 제외 (코드 확인)", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /const statsBase = \(\) => \(feeRangeLabel\(\) \? computeWith\(\{ applyRange: false \}\) : currentList\);/);
  assert.match(app, /priceStats\(statsList\)\) \+ \(feeRangeLabel\(\) \? " · 가격 조건과 상관없이 계산" : ""\)/);
  assert.match(app, /if \(state\.onlyFee\) \{ hiddenSpecial\+\+; continue; \}/);
  // 팁은 한 줄에 한 문장
  assert.match(app, /plan\.tips\.flatMap\(/);
});

test("이용자 점검 ① 첫 방문 안내와 검색창 표시", () => {
  assert.equal(D.WELCOME_STEPS.length, 3);
  assert.deepEqual([...D.WELCOME_STEPS.map(([t]) => t)], ["동네 찾기", "과목 고르기", "가격 보기"]);
  assert.match(D.WELCOME_NOTE, /교습소는 개인이 운영하는 작은 공부방/);
  assert.equal(D.STORAGE_KEYS.welcome, "hb.welcome.v1"); // '저장한 정보 모두 지우기'로 다시 보이게
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /<span class="search-hint" aria-hidden="true">동네·학원 검색<\/span>/);
  assert.match(html, /id="welcomeCard" role="note"[^>]*hidden/);
});

test("이용자 점검 ② 교습비 기본값은 '제한 없음' (초기·필터 초기화 모두)", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(app, /budget: BUDGET_UNLIMITED,/);
  assert.doesNotMatch(app, /state\.budget = 50;/);
  assert.match(html, /id="budgetRange" min="10" max="110" step="5" value="110"/);
});

test("이용자 점검 ③ 어려운 말 대신 쉬운 말 (화면 문구에 옛 용어 없음)", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  // 주석(줄 전체·줄 끝)은 화면에 나오지 않으므로 제외
  const shown = app.split("\n").filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s\/\/ .*$/, "")).join("\n");
  for (const old of ["교습비 미등록", "과정 중앙값", "정보 갱신일", "1년 넘게 갱신 안 됨", "공개 이후 갱신 없음", "교육청에 신고된 금액", "교습비 필터 전 기준"]) {
    assert.ok(!shown.includes(old), old);
  }
  assert.match(D.STATS_TIP, /가운데 절반\(25~75%\)/);
});

test("이용자 점검 ④ 다른 지역의 학원 이름: 지도 검색으로 보내지 않고 안내", () => {
  assert.equal(D.looksLikeAcademyName("이음스피치학원"), true);
  assert.equal(D.looksLikeAcademyName("리딩씨드영어교습소"), true);
  assert.equal(D.looksLikeAcademyName("서현동"), false);
  assert.equal(D.looksLikeAcademyName("분당구 정자일로 95"), false);
  assert.match(D.academyNotHereText("이음스피치학원", "경기 성남시"), /지금 보고 있는 경기 성남시에 없어요.*동네를 먼저 검색해 주세요/);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /!placeCache\.has\(q\) && !Display\.looksLikeAcademyName\(q\)/); // Enter도 지오코딩하지 않음
});

test("이용자 점검 ⑤ 배너는 '시군구 전체', 목록 제목은 '반경 안'으로 범위 구분", () => {
  assert.equal(D.scopeTitle({ view: "explore", scope: "radius", radiusText: "2km", sigun: "고양시" }), "반경 2km 안 학원");
  assert.equal(D.scopeTitle({ view: "explore", scope: "area", radiusText: "2km", sigun: "고양시" }), "고양시 전체 학원");
  assert.equal(D.scopeTitle({ view: "favorites", scope: "radius", radiusText: "2km", sigun: "고양시" }), "관심 학원");
  assert.match(D.bannerLines({ region: "고양시", total: 10, withFee: 3, stale: 1 })[0], /^고양시 전체에서/);
});

test("기록 안내: '~해요'체, 실제 확인 결과와 같은 내용", () => {
  const all = [...D.STORAGE_NOTE_LINES, D.STORAGE_NOTE_SHORT, D.FAV_FIRST_TIP].join(" ");
  assert.doesNotMatch(all, /니다/);
  assert.match(D.STORAGE_NOTE_LINES.join(" "), /새로고침하거나 브라우저를 껐다 켜도 그대로/);
  assert.match(D.STORAGE_NOTE_LINES.join(" "), /다른 기기·다른 브라우저·시크릿 창에서는 보이지 않/);
  assert.match(D.STORAGE_NOTE_LINES.join(" "), /사이트 데이터를 지우면 함께 지워/);
  assert.equal(D.STORAGE_NOTE_SHORT, "기록은 이 브라우저에만 저장돼요");
  assert.equal(D.FAV_FIRST_TIP, "관심 학원은 이 브라우저에만 저장돼요. 다른 기기에서 보려면 마이페이지에서 내보내기를 해 주세요.");
});

test("관심 학원 저장 → 새로고침(다시 읽기) → 그대로", () => {
  // app.js의 저장 방식과 같게: localStorage에 JSON 문자열로 저장하고 새로 읽는다
  const fakeStorage = new Map();
  const set = (k, v) => fakeStorage.set(k, JSON.stringify(v));
  const get = (k, fb) => { try { return JSON.parse(fakeStorage.get(k)) ?? fb; } catch { return fb; } };
  const favs = [{ id: 1001, name: "리딩씨드영어교습소", address: "경기도 고양시" }, { id: 1002, name: "지금국어교습소", address: "경기도 고양시" }];
  set(D.STORAGE_KEYS.favorites, favs);
  const reloaded = new Map(get(D.STORAGE_KEYS.favorites, []).map((f) => [f.id, f])); // 새로고침 뒤 앱 시작 시 읽는 방식
  assert.deepEqual([...reloaded.values()], favs);
});

test("내보내기 → 저장소 비우기 → 가져오기 → 같은 목록", () => {
  const favs = [{ id: 1001, name: "리딩씨드영어교습소", address: "경기도 고양시" }, { id: 1002, name: "지금국어교습소", address: "경기도 고양시" }];
  const file = D.exportFavoritesCsv(favs);
  const empty = [];                                   // 저장소를 비운 상태
  const imported = D.parseFavoritesFile(file);
  const { list, added } = D.mergeFavorites(empty, imported);
  assert.deepEqual(JSON.parse(JSON.stringify(list)), favs);
  assert.equal(added, 2);
  assert.equal(D.favFileName("2026-12-06T00:00:00Z"), "학원Bee-관심학원-20261206.csv");
});

test("가져오기: 기존 목록과 합치고 같은 학원은 한 번만", () => {
  const mine = [{ id: 1, name: "가학원", address: "" }, { id: 2, name: "나교습소", address: "" }];
  const file = D.parseFavoritesFile(D.exportFavoritesCsv([{ id: 2, name: "나교습소", address: "" }, { id: 3, name: "다학원", address: "" }]));
  const { list, added } = D.mergeFavorites(mine, file);
  assert.deepEqual([...list.map((f) => f.id)], [1, 2, 3]);
  assert.equal(added, 1);
});

test("가져오기: 잘못된 파일은 null ('가져올 수 없는 파일이에요' 안내)", () => {
  assert.equal(D.parseFavoritesFile("이건 JSON이 아님"), null);
  assert.equal(D.parseFavoritesFile(JSON.stringify({ type: "다른앱", favorites: [] })), null);
  assert.equal(D.parseFavoritesFile(JSON.stringify([{ id: 1, name: "가" }])), null);            // 형식 표시 없음
  assert.equal(D.parseFavoritesFile("이름,주소\n가학원,서울"), null);                              // 학원 Bee 머리글이 아닌 CSV
  assert.equal(D.parseFavoritesFile("학원ID,학원명,주소\nabc,,서울"), null);                       // 올바른 학원 0곳
  assert.equal(D.parseFavoritesFile(JSON.stringify({ type: D.FAV_FILE_TYPE, favorites: [{ id: "abc", name: "" }] })), null); // 올바른 학원 0곳
  assert.equal(D.parseFavoritesFile(JSON.stringify({ type: D.FAV_FILE_TYPE, favorites: Array.from({ length: 501 }, (_, i) => ({ id: i + 1, name: "가" })) })), null);
  // 일부만 잘못됐으면 올바른 것만
  assert.deepEqual([...D.parseFavoritesFile(JSON.stringify({ type: D.FAV_FILE_TYPE, favorites: [{ id: 5, name: "가학원" }, { id: -1, name: "x" }] })).map((f) => f.id)].slice(), [5]);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /가져올 수 없는 파일이에요/);
});

test("처음 찜 알림은 한 번만", () => {
  assert.equal(D.showFavFirstTip(false, true), true);   // 처음 등록
  assert.equal(D.showFavFirstTip(true, true), false);   // 이미 봄
  assert.equal(D.showFavFirstTip(false, false), false); // 해제할 때는 아님
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function toggleFav"), app.indexOf("store.set(LS_FAV, [...state.favorites.values()]);"));
  assert.match(fn, /Display\.showFavFirstTip\(store\.get\(LS_FAVTIP, false\), true\)/);
  assert.match(fn, /store\.set\(LS_FAVTIP, true\)/);
});

test("안내 위치: 마이페이지 상단 박스, 관심 학원 탭·비교 화면 한 줄, 내보내기·가져오기 버튼", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const my = app.slice(app.indexOf("function renderMyPage"), app.indexOf("// ── 네비게이션 ──"));
  assert.ok(my.indexOf('id="storageNote"') < my.indexOf('class="my-stats"'), "안내 박스가 맨 위");
  assert.match(my, /data-fav-file="export"[^>]*>관심 학원 내보내기\(CSV 파일\)</);
  assert.match(my, /data-fav-file="import">가져오기</);
  assert.match(app, /const storageNote = state\.view === "favorites" \? storageLineHtml\("li"\) : "";/);
  assert.equal((app.match(/\$\{storageLine\}/g) || []).length, 2); // 비교 화면: 빈 화면·표 모두
});

test("관심 학원 CSV: 엑셀용 BOM·머리글, 쉼표·따옴표·수식 기호 안전하게, 다시 읽으면 같은 값", () => {
  const favs = [
    { id: 11, name: "가나 \"우리\" 학원", address: "서울시 강남구 대치동, 3층" },
    { id: 12, name: "=SUM(A1)교습소", address: "+82 주소" },
    { id: 13, name: "평범한학원", address: "" },
  ];
  const csv = D.exportFavoritesCsv(favs);
  assert.ok(csv.startsWith("\uFEFF학원ID,학원명,주소\r\n"));          // 엑셀에서 한글이 깨지지 않게
  assert.match(csv, /11,"가나 ""우리"" 학원","서울시 강남구 대치동, 3층"/);  // 따옴표·쉼표 처리
  assert.match(csv, /12,'=SUM\(A1\)교습소,'\+82 주소/);                 // 수식으로 실행되지 않게 ' 붙임
  assert.deepEqual(JSON.parse(JSON.stringify(D.parseFavoritesFile(csv))), favs); // 가져오면 원래 값
});

test("가져오기: 예전에 내보낸 .json 파일도 그대로 읽음", () => {
  const old = JSON.stringify({ type: D.FAV_FILE_TYPE, version: 1, favorites: [{ id: 7, name: "가학원", address: "고양" }] });
  assert.deepEqual([...D.parseFavoritesFile(old).map((f) => f.id)], [7]);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /accept: "\.csv,text\/csv,\.json,application\/json"/);
  assert.match(app, /Display\.exportFavoritesCsv\(favs\)/);
  assert.doesNotMatch(app, /Display\.exportFavorites\(/);
});

test("시나리오 1) 비교 화면은 목록에서 고른 과목·학년(1개)으로 열림", () => {
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function openCompare"), app.indexOf("renderCompare();", app.indexOf("function openCompare")));
  assert.match(fn, /state\.cmpSubject = state\.subjects\.size === 1 \? \[\.\.\.state\.subjects\]\[0\] : null;/);
  assert.match(fn, /state\.cmpGrade = state\.grades\.size === 1 \? \[\.\.\.state\.grades\]\[0\] : "";/);
});

test("시나리오 2·3) 주소로 지역 찾기, 다른 지역 관심 학원을 지역별로 묶기", () => {
  const offices = [
    { code: "J10", name: "경기", fullName: "경기도", regions: [{ sigun: "성남시" }, { sigun: "고양시" }] },
    { code: "B10", name: "서울", fullName: "서울특별시", regions: [{ sigun: "강남구" }] },
    { code: "S10", name: "경남", fullName: "경상남도", regions: [{ sigun: "창원시(폐지)" }] },
  ];
  assert.deepEqual({ ...D.regionFromAddress("경기도 성남시 분당구 서현로 1", offices) }, { atpt: "J10", sigun: "성남시" });
  assert.deepEqual({ ...D.regionFromAddress("서울특별시 강남구 영동대로 230", offices) }, { atpt: "B10", sigun: "강남구" });
  assert.equal(D.regionFromAddress("부산광역시 해운대구", offices), null);
  assert.equal(D.regionFromAddress("", offices), null);
  const favs = [{ id: 1, address: "경기도 성남시 분당구" }, { id: 2, address: "경기도 성남시 분당구" }, { id: 3, address: "서울특별시 강남구" }, { id: 4, address: "경기도 고양시" }];
  const regs = D.favRegions(favs, (id) => id === 4, offices).map((r) => `${r.sigun}:${r.count}`);
  assert.deepEqual([...regs], ["성남시:2", "강남구:1"]); // 지금 지역(고양)에 있는 4번은 제외, 많은 순
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /title = "이 동네에는 관심 학원이 없어요";/);
  assert.match(app, /data-fav-open="\$\{f\.id\}"/);
  assert.match(app, /pendingPickId = id; \/\/ 지역을 불러온 뒤 선택/);
});

test("시나리오 4) 0으로만 된 전화번호는 미등록", () => {
  for (const t of ["000-0000-0000", "00-000-0000", "0000", "(000) 000-0000"]) assert.equal(D.cleanTel(t), null, t);
  assert.equal(D.cleanTel("02-000-1234"), "02-000-1234"); // 0이 아닌 숫자가 있으면 그대로
  assert.equal(D.cleanTel("031-902-0508"), "031-902-0508");
});

test("시나리오 5) 특강만 신고한 곳의 배지", () => {
  assert.equal(D.feeBadgeText({ specialOnly: true, feeItems: [{ fee: 250000, special: true }] }), "방학·특강 가격만 있음");
  assert.equal(D.feeBadgeText({ feeItems: [{ fee: 250000 }] }), "가격 정보 있음");
  assert.equal(D.feeBadgeText({ feeItems: [] }), null);
});

test("시나리오 6) 휴대폰 안내 카드는 단계 이름만 (설명·교습소 뜻 숨김)", () => {
  const css = fs.readFileSync(new URL("../public/css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.welcome-desc, \.welcome-note \{ display: none; \}/);
  const app = fs.readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  assert.match(app, /<span class="welcome-desc">\$\{esc\(d\)\}<\/span>/);
});
