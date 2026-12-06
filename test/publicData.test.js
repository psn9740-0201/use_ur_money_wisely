// 공공 API 연동 단위 테스트 (실제 네트워크·실제 키 사용 안 함: fetch를 가짜로 교체)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normDong, SPECIAL_COURSE_RE, isTargetRealm, subjectsOfText, parseFees, fetchAll, loadRegion, mergeAcademies, clearCache, PublicApiError, createLimiter } from "../lib/publicData.js";

const FAKE_GG_KEY = "GG_TEST_KEY_1234567890";
const FAKE_NEIS_KEY = "NEIS_TEST_KEY_1234567890";
const REGION = { sigun: "고양시", atpt: "J10" };

const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const okBody = (svc, rows, total = rows.length) => ({
  [svc]: [{ head: [{ list_total_count: total }, { RESULT: { CODE: "INFO-000", MESSAGE: "정상 처리되었습니다." } }] }, { row: rows }],
});
const resultBody = (code, message = "") => ({ RESULT: { CODE: code, MESSAGE: message } });

const ggRow = (over = {}) => ({
  FACLT_NM: "공감수학교습소", INDUTYPE_DIV_NM: "교습소", CRSE_CLASS_NM: "보통교과", SIGUN_NM: "고양시", EMD_NM: "마두동",
  REPRSNTV_NM: "홍길동", TELNO: "031-000-0000",
  REFINE_ROADNM_ADDR: "경기도 고양시 일산동구 일산로 243 , 2층", REFINE_WGS84_LAT: 37.6576, REFINE_WGS84_LOGT: 126.7877, ...over,
});
const neisRow = (over = {}) => ({
  ATPT_OFCDC_SC_CODE: "J10", ACA_ASNUM: "3000000001", ACA_INSTI_SC_NM: "교습소", REALM_SC_NM: "입시.검정 및 보습",
  ACA_NM: "공감수학교습소", REG_STTUS_NM: "개원", LE_CRSE_NM: "보습", TOFOR_SMTOT: 32, THCC_OTHBC_YN: "Y",
  PSNBY_THCC_CNTNT: "초등수학기본:200000, 중등수학심화:330000, 고등수학A:380000",
  FA_RDNMA: "경기도 고양시 일산동구 일산로 243", LOAD_DTM: "20231018", ...over,
});

// 서비스별로 응답을 돌려주는 가짜 fetch. 호출 URL을 기록한다.
function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const svc = url.includes("TninsttInstutM") ? "gg" : "neis";
    const h = handlers[svc];
    return typeof h === "function" ? h(url, calls.filter((u) => u.includes(svc === "gg" ? "TninsttInstutM" : "acaInsTiInfo")).length) : h;
  };
  fn.calls = calls;
  return fn;
}

beforeEach(() => clearCache());

// ── 교습비 파싱 ──
test("parseFees: 정상 형식", () => {
  assert.deepEqual(parseFees("중등영어:250000, 고등영어:300000"), [
    { name: "중등영어", fee: 250000 }, { name: "고등영어", fee: 300000 },
  ]);
});
test("parseFees: 과정명 안의 쉼표 허용, 1만 원 미만(무료·오입력) 제외, 빈 값", () => {
  assert.deepEqual(parseFees("고등영어(1,2학년):300000, 무료특강:0, 초등)그림책 읽기:150000"), [
    { name: "고등영어(1,2학년)", fee: 300000 }, { name: "초등)그림책 읽기", fee: 150000 },
  ]);
  assert.deepEqual(parseFees(" "), []);
  assert.deepEqual(parseFees(null), []);
});

// ── 정상 응답 ──
// NEIS 응답 흉내: total건을 1,000건씩 나눠 pIndex에 맞는 페이지를 돌려준다
const pIndexOf = (url) => Number(new URL(url).searchParams.get("pIndex"));
const pagedNeis = (total, { drift = 0 } = {}) => (url) => {
  const p = pIndexOf(url);
  const n = Math.max(0, Math.min(1000, total - (p - 1) * 1000) - (p === 2 ? drift : 0));
  return json(okBody("acaInsTiInfo", Array.from({ length: n }, (_, i) => ({ i: (p - 1) * 1000 + i })), total));
};
const NEIS_OPTS = (f) => ({ fetchImpl: f, source: "NEIS", baseUrl: "https://open.neis.go.kr/hub/acaInsTiInfo", service: "acaInsTiInfo", key: FAKE_NEIS_KEY, params: { ATPT_OFCDC_SC_CODE: "B10" } });

test("fetchAll: list_total_count로 페이지 수를 계산해 끝까지 받는다 (30페이지 제한 없음)", async () => {
  const f = fakeFetch({ neis: pagedNeis(39_218) }); // 실측 경기 전체 건수
  const r = await fetchAll(NEIS_OPTS(f));
  assert.equal(r.total, 39_218);
  assert.equal(r.pages, 40);
  assert.equal(r.received, 39_218);
  assert.equal(r.complete, true);
  assert.equal(f.calls.length, 40, "필요한 40페이지만 호출");
  assert.deepEqual([...new Set(f.calls.map(pIndexOf))].sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.ok(f.calls.every((u) => /Type=json/.test(u) && /pSize=1000/.test(u)));
});

test("fetchAll: 1,000건 이하·0건이면 첫 페이지 한 번만 호출", async () => {
  const f1 = fakeFetch({ neis: pagedNeis(1000) });
  assert.equal((await fetchAll(NEIS_OPTS(f1))).received, 1000);
  assert.equal(f1.calls.length, 1);
  const f0 = fakeFetch({ neis: json(resultBody("INFO-200")) });
  const r0 = await fetchAll(NEIS_OPTS(f0));
  assert.deepEqual([r0.total, r0.received, r0.complete, f0.calls.length], [0, 0, true, 1]);
});

test("fetchAll: 받은 건수가 list_total_count와 다르면 한 번 다시 받고, 계속 다르면 complete:false", async () => {
  let round = 0;
  const f = fakeFetch({ neis: (url) => { if (pIndexOf(url) === 1) round++; return pagedNeis(2500, { drift: round === 1 ? 3 : 0 })(url); } });
  const ok = await fetchAll(NEIS_OPTS(f));
  assert.equal(ok.complete, true, "두 번째 시도에서 일치");
  assert.equal(ok.retried, true);

  const g = fakeFetch({ neis: pagedNeis(2500, { drift: 3 }) });
  const bad = await fetchAll(NEIS_OPTS(g));
  assert.equal(bad.complete, false);
  assert.equal(bad.total, 2500);
  assert.equal(bad.received, 2497);
});

test("fetchAll: 최대 조회량(maxRows)을 넘으면 받지 않고 TOO_LARGE", async () => {
  const f = fakeFetch({ neis: pagedNeis(5000) });
  await assert.rejects(fetchAll(NEIS_OPTS(f), { maxRows: 4000 }), { code: "TOO_LARGE", source: "NEIS" });
  assert.equal(f.calls.length, 1, "첫 페이지에서 총계만 확인하고 중단");
});

test("fetchAll: 동시 요청 수가 상한을 넘지 않는다", async () => {
  let active = 0, peak = 0;
  const slow = async (url) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return pagedNeis(12_000)(url);
  };
  const r = await fetchAll(NEIS_OPTS(slow), { limiter: createLimiter(3) });
  assert.equal(r.received, 12_000);
  assert.ok(peak <= 3, `동시 요청 최대 ${peak}`);
  assert.ok(peak >= 2, "병렬로 받아야 함");
});

test("loadRegion: NEIS가 원본, 경기데이터드림은 좌표·전화만 보조로 붙는다", async () => {
  const f = fakeFetch({
    neis: json(okBody("acaInsTiInfo", [
      neisRow({ ACA_ASNUM: "3000000001", ACA_INSTI_SC_NM: "교습소", REALM_SC_NM: "입시.검정 및 보습" }),
      neisRow({ ACA_ASNUM: "3000000002", ACA_NM: "피아노학원", REALM_SC_NM: "예능(대)" }),           // 교과 아님 → 제외
      neisRow({ ACA_ASNUM: "3000000003", ACA_NM: "위치없는영어학원", REALM_SC_NM: "국제화", PSNBY_THCC_CNTNT: " " }), // 경기 매칭 없음
    ])),
    gg: json(okBody("TninsttInstutM", [
      ggRow({ FACLT_NM: "공감수학교습소", INDUTYPE_DIV_NM: "학원(경기값)" }),
      ggRow({ FACLT_NM: "경기에만있는학원" }),   // NEIS에 없음 → 목록에 넣지 않음
    ])),
  });
  const r = await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f, now: () => 1_000 });

  assert.equal(r.stale, false);
  assert.equal(r.fetchedAt, 1_000);
  assert.equal(r.auxError, null);
  assert.deepEqual(r.academies.map((a) => a.name).sort(), ["공감수학교습소", "위치없는영어학원"]);
  assert.deepEqual(r.sources, {
    neisRows: 3, neis: { total: 3, received: 3, pages: 1, complete: true, retried: false },
    ggApplicable: true, ggRows: 2, withFee: 1, withLocation: 1,
  });

  const a = r.academies.find((x) => x.name === "공감수학교습소");
  assert.equal(a.type, "교습소", "학원 구분은 NEIS 값");
  assert.equal(a.regNo, "3000000001");
  assert.equal(a.address.startsWith("경기도 고양시 일산동구 일산로 243"), true, "주소는 NEIS 값");
  assert.equal(a.monthlyFeeMin, 200000);
  assert.equal(a.monthlyFeeMax, 380000);
  assert.equal(a.feeUpdatedAt, "2023-10-18");
  assert.deepEqual(a.subjects, ["수학"]);
  assert.deepEqual([...a.grades].sort(), ["고등", "중등", "초등"]);
  assert.equal("hoursPerWeek" in a, false, "NEIS가 제공하지 않는 교습시간 필드는 만들지 않음");
  assert.equal(mergeAcademies([neisRow({ TOFOR_SMTOT: 2439756 })], [])[0].capacity, null, "정원 10,000 이상은 정보 없음");
  assert.equal(mergeAcademies([neisRow({ TOFOR_SMTOT: 9999 })], [])[0].capacity, 9999);
  assert.equal(mergeAcademies([neisRow({ TOFOR_SMTOT: 0 })], [])[0].capacity, null);
  assert.equal(a.lat, 37.6576, "좌표는 경기데이터드림 보조값");
  assert.equal(a.tel, "031-000-0000");
  assert.equal(a.supplement.source, "경기데이터드림");
  assert.equal(JSON.stringify(r.academies).includes("홍길동"), false, "대표자 개인정보는 응답에 넣지 않는다");

  const noLoc = r.academies.find((x) => x.name === "위치없는영어학원");
  assert.equal(noLoc.lat, null);
  assert.equal(noLoc.supplement, null);
  assert.deepEqual(noLoc.feeItems, []);
  assert.equal(noLoc.monthlyFeeMin, null);

  // 필수 파라미터 확인
  assert.ok(f.calls.some((u) => u.includes("acaInsTiInfo") && u.includes("ATPT_OFCDC_SC_CODE=J10") && u.includes("ADMST_ZONE_NM=")));
  assert.ok(f.calls.some((u) => u.includes("TninsttInstutM") && u.includes("SIGUN_NM=")));
});

test("mergeAcademies: 동명 학원은 도로명주소로 구분하고, 구분이 안 되면 위치를 붙이지 않는다", () => {
  const neis = [neisRow({ ACA_NM: "수학학원", FA_RDNMA: "경기도 고양시 B로 2" })];
  const gg = [ggRow({ FACLT_NM: "수학학원", REFINE_ROADNM_ADDR: "경기도 고양시 A로 1 , 1층", REFINE_WGS84_LAT: 1, REFINE_WGS84_LOGT: 1 }),
              ggRow({ FACLT_NM: "수학학원", REFINE_ROADNM_ADDR: "경기도 고양시 B로 2 , 3층", REFINE_WGS84_LAT: 2, REFINE_WGS84_LOGT: 2 })];
  assert.equal(mergeAcademies(neis, gg)[0].lat, 2);
  const unknown = [neisRow({ ACA_NM: "수학학원", FA_RDNMA: "경기도 고양시 C로 3" })];
  assert.equal(mergeAcademies(unknown, gg)[0].lat, null);
});

test("경기데이터드림(보조)만 실패하면 NEIS 데이터는 제공하고 auxError로 알린다", async () => {
  const f = fakeFetch({ neis: json(okBody("acaInsTiInfo", [neisRow()])), gg: json(resultBody("ERROR-290")) });
  const r = await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f });
  assert.equal(r.academies.length, 1);
  assert.equal(r.academies[0].monthlyFeeMin, 200000);
  assert.equal(r.academies[0].lat, null);
  assert.match(r.auxError, /경기데이터드림.*인증키/);
  assert.ok(!r.auxError.includes(FAKE_GG_KEY));
});

test("경기도(J10) 외 지역은 경기데이터드림을 호출하지 않고 NEIS만 사용한다", async () => {
  const f = fakeFetch({ neis: json(okBody("acaInsTiInfo", [neisRow({ ATPT_OFCDC_SC_CODE: "B10", FA_RDNMA: "서울특별시 강남구 테헤란로 1" })])) });
  const r = await loadRegion({ atpt: "B10", sigun: "강남구" }, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f });
  assert.equal(f.calls.some((u) => u.includes("TninsttInstutM")), false);
  assert.ok(f.calls.every((u) => u.includes("ATPT_OFCDC_SC_CODE=B10")));
  assert.equal(r.academies.length, 1, "좌표가 없어도 NEIS 학원은 그대로 남는다");
  assert.equal(r.academies[0].lat, null);
  assert.equal(r.auxError, null, "적용 대상이 아니므로 오류가 아님");
  assert.equal(r.sources.ggApplicable, false);
  assert.equal(r.sources.neis.complete, true);
});

test("경기데이터드림 키가 없어도 NEIS만으로 동작한다", async () => {
  const f = fakeFetch({ neis: json(okBody("acaInsTiInfo", [neisRow()])) });
  const r = await loadRegion(REGION, { ggKey: "", neisKey: FAKE_NEIS_KEY, fetchImpl: f });
  assert.equal(r.academies.length, 1);
  assert.ok(r.auxError);
  assert.equal(f.calls.some((u) => u.includes("TninsttInstutM")), false);
});

// ── 데이터 없음 ──
test("INFO-200(해당 데이터 없음)은 오류가 아니라 0건", async () => {
  const f = fakeFetch({ gg: json(resultBody("INFO-200", "해당하는 데이터가 없습니다.")), neis: json(resultBody("INFO-200")) });
  const r = await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f });
  assert.deepEqual(r.academies, []);
  assert.equal(r.sources.ggRows, 0);
});

// ── 오류 응답 ──
test("NEIS(원본) ERROR-290(인증키 오류): 재시도 없이 실패, 메시지에 키가 없다", async () => {
  const f = fakeFetch({ neis: json(resultBody("ERROR-290", "인증키가 유효하지 않습니다.")), gg: json(okBody("TninsttInstutM", [])) });
  await assert.rejects(
    loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f }),
    (err) => {
      assert.ok(err instanceof PublicApiError);
      assert.equal(err.code, "ERROR-290");
      assert.equal(err.source, "NEIS");
      assert.ok(!err.message.includes(FAKE_NEIS_KEY) && !String(err.stack).includes(FAKE_NEIS_KEY));
      return true;
    },
  );
  assert.equal(f.calls.filter((u) => u.includes("acaInsTiInfo")).length, 1);
});

test("ERROR-337(호출 한도 초과) 등 결과 코드를 그대로 구분한다", async () => {
  const f = fakeFetch({ gg: json(okBody("TninsttInstutM", [])), neis: json(resultBody("ERROR-337")) });
  await assert.rejects(loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f }), { code: "ERROR-337", source: "NEIS" });
});

test("네트워크 오류는 재시도 후 성공하면 정상 처리", async () => {
  const f = fakeFetch({
    neis: (url, n) => { if (n === 1) throw new TypeError("fetch failed"); return json(okBody("acaInsTiInfo", [neisRow()])); },
    gg: json(okBody("TninsttInstutM", [ggRow()])),
  });
  const r = await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f });
  assert.equal(r.academies.length, 1);
});

test("시간 초과가 계속되면 TIMEOUT 오류", async () => {
  const f = fakeFetch({
    neis: () => { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; },
    gg: json(okBody("TninsttInstutM", [])),
  });
  await assert.rejects(loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f }), { code: "TIMEOUT", source: "NEIS" });
  assert.equal(f.calls.filter((u) => u.includes("acaInsTiInfo")).length, 4); // 1회 + 재시도 3회 
});

test("JSON이 아닌 응답(점검 페이지 등)은 BAD_RESPONSE 오류", async () => {
  const bad = { ok: true, status: 200, text: async () => "<html>점검 중</html>" };
  const f = fakeFetch({ neis: bad, gg: json(okBody("TninsttInstutM", [])) });
  await assert.rejects(loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: f }), { code: "BAD_RESPONSE" });
});

test("갱신 실패 시 이전 데이터를 stale 로 표시해 제공한다", async () => {
  let t = 0;
  const now = () => t;
  const good = fakeFetch({ gg: json(okBody("TninsttInstutM", [ggRow()])), neis: json(okBody("acaInsTiInfo", [neisRow()])) });
  await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: good, now });

  t = 7 * 60 * 60 * 1000; // 캐시 만료(6시간) 이후
  const fail = fakeFetch({ neis: json(resultBody("ERROR-290")), gg: json(okBody("TninsttInstutM", [])) });
  const r = await loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: FAKE_NEIS_KEY, fetchImpl: fail, now });
  assert.equal(r.stale, true);
  assert.equal(r.fetchedAt, 0, "조회 시각은 마지막 성공 시각");
  assert.equal(r.academies.length, 1);
});

test("NEIS 인증키가 없으면 외부 호출 없이 NO_KEY", async () => {
  const f = fakeFetch({});
  await assert.rejects(loadRegion(REGION, { ggKey: FAKE_GG_KEY, neisKey: "", fetchImpl: f }), { code: "NO_KEY" });
  assert.equal(f.calls.length, 0);
});

test("수집 필터: 기존 분야 + '기타(대)' 중 웅변·화술·컴퓨터·로봇 과정만 포함", () => {
  assert.equal(isTargetRealm(neisRow()), true);
  for (const c of ["웅변", "화술", "컴퓨터(소)", "로봇"]) assert.equal(isTargetRealm(neisRow({ REALM_SC_NM: "기타(대)", LE_CRSE_NM: c })), true, c);
  for (const c of ["바둑", "기타(소)", "연극", null]) assert.equal(isTargetRealm(neisRow({ REALM_SC_NM: "기타(대)", LE_CRSE_NM: c })), false, String(c));
  assert.equal(isTargetRealm(neisRow({ REALM_SC_NM: "예능(대)", LE_CRSE_NM: "웅변" })), false, "기타(대) 외 분야는 예외 없음");
});

test("과목 판정: 교습과정명 우선, 매칭이 없을 때만 학원명", () => {
  const [speech] = mergeAcademies([neisRow({ ACA_NM: "이음스피치학원", REALM_SC_NM: "기타(대)", LE_CRSE_NM: "웅변", LE_CRSE_LIST_NM: "웅변,", PSNBY_THCC_CNTNT: " " })], []);
  assert.deepEqual(speech.subjects, ["스피치"]);
  const [robot] = mergeAcademies([neisRow({ ACA_NM: "꿈나무학원", REALM_SC_NM: "기타(대)", LE_CRSE_NM: "로봇", PSNBY_THCC_CNTNT: " " })], []);
  assert.deepEqual(robot.subjects, ["코딩"]);
  // 교습과정 과목 ∪ 학원명 과목
  const [both] = mergeAcademies([neisRow({ ACA_NM: "영어나라학원" })], []);
  assert.deepEqual(both.subjects, ["수학", "영어"]);
});

test("독서·독해: 같은 문자열에 영어가 있으면 영어로만, 단독이면 국어·논술", () => {
  assert.deepEqual(subjectsOfText("영어독해"), ["영어"]);
  assert.deepEqual(subjectsOfText("영어독서반"), ["영어"]);
  assert.deepEqual(subjectsOfText("초등독해"), ["국어"]);
  assert.deepEqual(subjectsOfText("독서논술"), ["논술"]);
  assert.deepEqual(subjectsOfText("독서"), ["논술"]);
  assert.deepEqual(subjectsOfText("실용외국어(유아/초·중·고)"), []);
  assert.deepEqual(subjectsOfText("외국어·국어 종합반"), ["국어"], "외국어와 국어가 함께 있으면 국어 유지");
  // 문자열 단위로 판정: 다른 과정의 '영어'가 '초등독해'를 영어로 바꾸지 않음
  const [a] = mergeAcademies([neisRow({ ACA_NM: "바른학원", PSNBY_THCC_CNTNT: "초등독해:150000, 중등영어:200000" })], []);
  assert.deepEqual(a.subjects, ["영어", "국어"]);
});

test("회귀: 고양시 실제 NEIS 행으로 과목 판정", () => {
  const { rows } = JSON.parse(fs.readFileSync(new URL("./fixtures/goyang-subject-regression.json", import.meta.url), "utf8"));
  const subj = Object.fromEntries(mergeAcademies(rows, []).map((a) => [a.name, a.subjects]));
  const has = (name, ...tags) => tags.forEach((t) => assert.ok(subj[name]?.includes(t), `${name} → ${t} (실제: ${JSON.stringify(subj[name])})`));
  has("탑스터디준영어학원", "영어");
  has("YBM잉글루마일스톤영어수학학원", "영어", "수학");
  has("해법영어큰마을학원", "영어");
  assert.deepEqual(subj["이음스피치학원"], ["스피치"]);
  has("스페이스수학학원", "코딩"); // 교습과정 '컴퓨터(소)'
  // '외국어'는 국어가 아님
  const lacks = (name, tag) => assert.ok(subj[name] && !subj[name].includes(tag), `${name} → ${tag} 없어야 함 (실제: ${JSON.stringify(subj[name])})`);
  lacks("YBM잉글루마일스톤영어수학학원", "국어");   // 과정 목록 '실용외국어(유아/초·중·고)'
  lacks("코팬랭귀지랩일본어교습소", "국어");        // 교습과정 '실용외국어'만 있음
  has("구미진국어교습소", "국어");                  // 실제 국어 학원 (중등국어·고등국어)
  // 외국어 과목
  has("코팬랭귀지랩일본어교습소", "외국어");        // 일본어
  lacks("해법영어큰마을학원", "외국어");            // '실용외국어'지만 영어 학원 → 영어만
});

test("외국어: 언어명은 항상, '실용외국어'는 영어가 없을 때만, '어학'은 판정에 쓰지 않음", () => {
  const subj = (over) => mergeAcademies([neisRow({ PSNBY_THCC_CNTNT: " ", LE_CRSE_NM: null, ...over })], [])[0].subjects;
  assert.deepEqual(subj({ ACA_NM: "북경중국어교습소" }), ["외국어"], "'중국어'의 '국어'는 국어 아님");
  assert.deepEqual(subj({ ACA_NM: "정상어학원", LE_CRSE_NM: "실용외국어(유아/초·중·고)" }), ["외국어"]);
  assert.deepEqual(subj({ ACA_NM: "해법영어학원", LE_CRSE_NM: "실용외국어(유아/초·중·고)" }), ["영어"]);
  assert.deepEqual(subj({ ACA_NM: "영어중국어학원" }), ["영어", "외국어"], "영어와 다른 언어를 함께 가르치면 둘 다");
  assert.deepEqual(subj({ ACA_NM: "감탄국어학원" }), ["국어"], "'국어학원'의 '어학'은 외국어 아님");
  assert.deepEqual(subj({ ACA_NM: "탑티어학원" }), [], "'…어 + 학원'은 외국어 아님");
  assert.deepEqual(subj({ ACA_NM: "명문소프트웨어학원", LE_CRSE_NM: "컴퓨터(소)" }), ["코딩"]);
});

test("특강·단기 과정 구분: 특강·방학·캠프·N주 (주N회는 정규)", () => {
  for (const n of ["고등특강", "초등방학특강A", "영어캠프", "중등논술(1주)", "초등논술(1주반)", "2주 완성"]) assert.ok(SPECIAL_COURSE_RE.test(n), n);
  for (const n of ["초등영어 주2회", "중등수학(주3회)", "고등수학1", "주5회반", "1:1 퍼스널"]) assert.ok(!SPECIAL_COURSE_RE.test(n), n);
  const [a] = mergeAcademies([neisRow({ PSNBY_THCC_CNTNT: "중등수학:300000, 겨울방학특강:600000" })], []);
  assert.deepEqual(a.feeItems.map((f) => f.special), [false, true]);
  assert.equal(a.monthlyFeeMax, 300000, "대표 범위는 정규 과정만");
});

test("경기데이터드림 좌표: 이름이 같아도 동이 다르면 쓰지 않는다 (매쓰토리수학교습소 → 향동동은 NEIS 주소로)", () => {
  // 2026-12-06 실제 값: NEIS는 덕양구 향기로(향동동), 경기데이터드림은 일산동구 강송로(마두동)
  const neis = neisRow({ ACA_NM: "매쓰토리수학교습소", FA_RDNMA: "경기도 고양시 덕양구 향기로 123", FA_RDNDA: " 408호(향동동)" });
  const gg = { FACLT_NM: "매쓰토리수학교습소", EMD_NM: "마두동 ", REFINE_ROADNM_ADDR: "경기도 고양시 일산동구 강송로 170 , 307호 (마두동, 현대프라자)",
    REFINE_LOTNO_ADDR: "경기도 고양시 일산동구 마두동 781-1번지 현대프라자 307호", REFINE_WGS84_LAT: 37.6539133873, REFINE_WGS84_LOGT: 126.784278732, TELNO: "031-000-0000" };
  const [a] = mergeAcademies([neis], [gg]);
  assert.equal(a.lat, null, "마두동 좌표를 붙이지 않음");
  assert.equal(a.locSource, null);
  assert.equal(a.roadAddress, "경기도 고양시 덕양구 향기로 123", "NEIS 도로명주소로 지오코딩 대상");
  assert.equal(a.supplement, null, "다른 곳의 전화·분류도 붙이지 않음");
});

test("경기데이터드림 좌표: 동 표기 정규화('풍동 1', '풍동1가', '마두1동') 후 같으면 사용", () => {
  assert.deepEqual(["풍동 1", "풍동1가", "마두1동", "마두동 "].map(normDong), ["풍동", "풍동", "마두동", "마두동"]);
  const neis = neisRow({ ACA_NM: "북경중국어교습소", FA_RDNMA: "경기도 고양시 일산동구 풍동로 1", FA_RDNDA: ", 2층 (풍동)" });
  const gg = { FACLT_NM: "북경중국어교습소", EMD_NM: "풍동 1", REFINE_ROADNM_ADDR: "경기도 고양시 일산동구 다른길 9", REFINE_WGS84_LAT: 37.67, REFINE_WGS84_LOGT: 126.79 };
  assert.equal(mergeAcademies([neis], [gg])[0].lat, 37.67);
  // 동 정보가 없어도 도로명주소가 같으면 사용
  const neis2 = neisRow({ ACA_NM: "A교습소", FA_RDNMA: "경기도 고양시 일산동구 강송로 170", FA_RDNDA: ", 3-1호" });
  const gg2 = { FACLT_NM: "A교습소", EMD_NM: "마두동", REFINE_ROADNM_ADDR: "경기도 고양시 일산동구 강송로 170 , 3-1호", REFINE_WGS84_LAT: 37.65, REFINE_WGS84_LOGT: 126.78 };
  assert.equal(mergeAcademies([neis2], [gg2])[0].lat, 37.65);
});

test("NEIS 동 찾기: 괄호가 여러 개여도 동을 찾는다 ('(3-1호)(마두동)', '(반틈)(지축동)')", () => {
  const gg = (emd) => ({ FACLT_NM: "B교습소", EMD_NM: emd, REFINE_ROADNM_ADDR: "경기도 고양시 다른로 1", REFINE_WGS84_LAT: 37.6, REFINE_WGS84_LOGT: 126.7 });
  const row = (rdnda) => neisRow({ ACA_NM: "B교습소", FA_RDNMA: "경기도 고양시 일산동구 일산로 229", FA_RDNDA: rdnda });
  assert.equal(mergeAcademies([row(" 5층 일부(3-1호)(마두동)")], [gg("마두동")])[0].lat, 37.6, "보리수학교습소: 같은 마두동");
  assert.equal(mergeAcademies([row(" 301호 일부(반틈)(지축동)")], [gg("마두동")])[0].lat, null, "초이스수학교습소: 지축동 ≠ 마두동");
});

test("서버도 0으로만 된 전화번호(000-0000-0000)는 미등록(null)으로 정리", async () => {
  const { cleanTel } = await import("../lib/publicData.js");
  assert.equal(cleanTel("000-0000-0000"), null);   // 강남구 18곳에서 실제로 보인 값
  assert.equal(cleanTel("00-000-0000"), null);
  assert.equal(cleanTel("null"), null);
  assert.equal(cleanTel("031-902-0508"), "031-902-0508");
});
