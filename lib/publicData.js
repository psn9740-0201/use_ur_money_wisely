// 공공 API 연동 (서버 전용 모듈)
// - 경기데이터드림 「학원 및 교습소 현황」  https://openapi.gg.go.kr/TninsttInstutM
//     필수: KEY, Type, pIndex, pSize(≤1000) / 필터: SIGUN_NM
//     응답: FACLT_NM, INDUTYPE_DIV_NM, CRSE_CLASS_NM, SIGUN_NM, EMD_NM, REFINE_ROADNM_ADDR, REFINE_WGS84_LAT/LOGT, TELNO …
// - NEIS 「학원교습소정보」              https://open.neis.go.kr/hub/acaInsTiInfo
//     필수: KEY, Type, pIndex, pSize(≤1000), ATPT_OFCDC_SC_CODE / 필터: ADMST_ZONE_NM
//     응답: ACA_NM, ACA_ASNUM, REALM_SC_NM, LE_CRSE_NM, PSNBY_THCC_CNTNT(인당수강료), REG_STTUS_NM, FA_RDNMA, LOAD_DTM …
// 역할: NEIS = 원본(학원 목록·교습비·기준일), 경기데이터드림 = 보조(좌표·전화·교습계열만 덧붙임)
// 인증: 두 API 모두 쿼리 파라미터 KEY. 키는 이 모듈 밖으로 나가지 않으며 오류 메시지·로그에 URL을 남기지 않는다.

const GG_URL = "https://openapi.gg.go.kr/TninsttInstutM";
const NEIS_URL = "https://open.neis.go.kr/hub/acaInsTiInfo";
const PAGE_SIZE = 1000;          // 두 API 공통 최대값 (초과 시 ERROR-336)
// 한 번의 지역 조회에서 받을 수 있는 최대 건수 (안전장치).
// 실측(2026-11-28): 가장 큰 교육청 경기 39,218건, 가장 큰 시군구 수원시 3,707건. 지역 단위 조회는 이 한도에 닿지 않는다.
export const MAX_ROWS = 60_000;
const MAX_CONCURRENCY = 3;       // API(호스트)별 동시 요청 수 상한 — 여러 사용자가 동시에 조회해도 이 수를 넘지 않음
const TIMEOUT_MS = 15_000;
const RETRIES = 3;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6시간

// 학생 교과 학원만 비교 대상으로 사용 (NEIS 분야 기준, 예능·독서실·직업기술 등 제외)
export const EDU_REALMS = new Set(["입시.검정 및 보습", "국제화", "정보", "종합(대)", "인문사회(대)"]);
// 예외: 분야가 '기타(대)'여도 교습과정(LE_CRSE_NM)이 아래 중 하나면 포함 (스피치·코딩 학원). "컴퓨터(소)"처럼 괄호 표기는 떼고 비교
const ETC_REALM = "기타(대)";
const ETC_COURSES = new Set(["웅변", "화술", "컴퓨터", "로봇"]);
export function isTargetRealm(n) {
  if (EDU_REALMS.has(n.REALM_SC_NM)) return true;
  if (n.REALM_SC_NM !== ETC_REALM) return false;
  return ETC_COURSES.has(String(n.LE_CRSE_NM ?? "").replace(/\(.*?\)/g, "").trim());
}

const SUBJECT_RULES = [
  ["수학", /수학|math/i],
  ["영어", /영어|english|잉글|eng\b/i],
  ["국어", /국어|문해|독해/],
  ["과학", /과학|물리|화학|생물|지구과학|science/i],
  ["사회", /사회|역사|한국사|지리/],
  ["논술", /논술|글쓰기|작문|독서/],
  ["코딩", /코딩|컴퓨터|소프트웨어|\bsw\b|프로그래밍|정보교과|로봇/i],
  ["스피치", /웅변|화술|스피치|발표/],
  // 영어 외 외국어 (언어명이 있을 때). '실용외국어'처럼 언어가 불명확한 표기는 subjectsOf에서 따로 처리
  ["외국어", /일본어|중국어|독일어|프랑스어|스페인어|러시아어|베트남어|아랍어|이탈리아어|japanese|chinese|french|german|spanish|\bhsk\b|\bjlpt\b/i],
];
// 언어가 특정되지 않은 외국어 표기: NEIS 교습과정의 '외국어'(예: 실용외국어)만 사용.
// '어학'은 쓰지 않는다 — 탑티어학원·하이스코어학원·소프트웨어학원처럼 '…어 + 학원'과 글자로 구분되지 않음
const GENERIC_FOREIGN_RE = /외국어/;
const GRADE_RULES = [
  ["초등", /초등|초\d|유아|어린이/],
  ["중등", /중등|중\d|중학/],
  ["고등", /고등|고\d|고교|수능|입시/],
  ["성인", /성인|일반인|직장인|토익|공무원/],
];

// ── 공공 API 오류 ──
// code: 공공 API 결과 코드(ERROR-290 등) 또는 NETWORK / TIMEOUT / HTTP_5xx
export class PublicApiError extends Error {
  constructor(source, code, message) {
    super(message);
    this.name = "PublicApiError";
    this.source = source;
    this.code = code;
  }
}

// 결과 코드 → 사용자용 문구 (키·URL은 포함하지 않음)
const CODE_MESSAGES = {
  "ERROR-290": "인증키가 유효하지 않아요.",
  "INFO-300": "인증키 사용이 제한됐어요.",
  "ERROR-300": "필수 요청값이 빠졌어요.",
  "ERROR-310": "요청한 서비스를 찾을 수 없어요.",
  "ERROR-336": "한 번에 요청할 수 있는 건수를 넘었어요.",
  "ERROR-337": "오늘 호출 한도를 넘었어요.",
  "ERROR-500": "공공 API 서버에 오류가 있어요.",
  "ERROR-600": "공공 API 데이터베이스에 연결하지 못했어요.",
  "ERROR-601": "공공 API 처리 중 오류가 났어요.",
};
const RETRYABLE = new Set(["NETWORK", "TIMEOUT", "HTTP_5XX", "ERROR-500", "ERROR-600", "ERROR-601"]);

// ── 공통 호출: 한 페이지 ──
async function fetchPage({ fetchImpl = fetch, source, baseUrl, service, key, params, pIndex }) {
  const qs = new URLSearchParams({ KEY: key, Type: "json", pIndex: String(pIndex), pSize: String(PAGE_SIZE), ...params });
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetchImpl(`${baseUrl}?${qs}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status >= 500) throw new PublicApiError(source, "HTTP_5XX", `공공 API 서버 오류 (HTTP ${res.status})`);
      if (!res.ok) throw new PublicApiError(source, `HTTP_${res.status}`, `공공 API 요청 실패 (HTTP ${res.status})`);
      let body;
      try { body = JSON.parse(await res.text()); }
      catch { throw new PublicApiError(source, "BAD_RESPONSE", "공공 API 응답 형식이 올바르지 않아요."); }

      // 오류·데이터 없음: { RESULT: { CODE, MESSAGE } }
      if (body?.RESULT?.CODE) {
        if (body.RESULT.CODE === "INFO-200") return { total: 0, rows: [] };
        throw new PublicApiError(source, body.RESULT.CODE, CODE_MESSAGES[body.RESULT.CODE] || "공공 API에서 오류가 났어요.");
      }
      // 정상: { [service]: [ { head: [ {list_total_count}, {RESULT} ] }, { row: [...] } ] }
      const block = body?.[service];
      const head = block?.[0]?.head ?? [];
      const code = head.find((h) => h.RESULT)?.RESULT?.CODE;
      if (code && code !== "INFO-000") throw new PublicApiError(source, code, CODE_MESSAGES[code] || "공공 API에서 오류가 났어요.");
      const total = Number(head.find((h) => "list_total_count" in h)?.list_total_count ?? 0);
      return { total, rows: block?.[1]?.row ?? [] };
    } catch (err) {
      lastErr = err instanceof PublicApiError ? err
        : err?.name === "TimeoutError" || err?.name === "AbortError"
          ? new PublicApiError(source, "TIMEOUT", "공공 API 응답이 늦어요. 잠시 후 다시 시도해 주세요.")
          : new PublicApiError(source, "NETWORK", "공공 API 서버에 연결하지 못했어요.");
      if (!RETRYABLE.has(lastErr.code) || attempt === RETRIES) throw lastErr;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

// ── 동시 호출 제한 (API별 세마포어) ──
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  const run = (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
  run.stats = () => ({ active, queued: queue.length });
  return run;
}
const limiters = new Map(); // baseUrl → limiter (모듈 전체에서 공유)
const limiterFor = (baseUrl) => {
  if (!limiters.has(baseUrl)) limiters.set(baseUrl, createLimiter(MAX_CONCURRENCY));
  return limiters.get(baseUrl);
};

// ── 공통 호출: 전체 페이지 ──
// 1) 첫 페이지의 list_total_count로 필요한 페이지 수를 계산한다.
// 2) 나머지 페이지는 API별 동시 요청 상한(MAX_CONCURRENCY) 안에서 받는다.
// 3) 받은 건수가 list_total_count와 다르면(조회 중 원본 변경 등) 한 번 다시 받고,
//    그래도 다르면 complete:false로 표시해 호출 측이 알 수 있게 한다.
// 4) list_total_count가 MAX_ROWS를 넘으면 받지 않고 TOO_LARGE 오류를 낸다.
export async function fetchAll(opts, { maxRows = MAX_ROWS, limiter = limiterFor(opts.baseUrl) } = {}) {
  const attempt = async () => {
    const first = await limiter(() => fetchPage({ ...opts, pIndex: 1 }));
    const total = first.total;
    if (total > maxRows) {
      throw new PublicApiError(opts.source, "TOO_LARGE",
        `조회 건수(${total.toLocaleString("ko-KR")}건)가 한 번에 받을 수 있는 최대치(${maxRows.toLocaleString("ko-KR")}건)를 넘어요. 지역을 더 좁혀 주세요.`);
    }
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => limiter(() => fetchPage({ ...opts, pIndex: i + 2 }))),
    );
    const rows = [first, ...rest].flatMap((p) => p.rows);
    return { rows, total, pages };
  };

  let r = await attempt();
  let retried = false;
  if (r.rows.length !== r.total) { retried = true; r = await attempt(); }
  return { ...r, received: r.rows.length, complete: r.rows.length === r.total, retried };
}

// ── 파싱 유틸 ──
const normName = (s) => String(s ?? "").replace(/\(.*?\)|\s/g, "").toLowerCase();
const clean = (s) => (typeof s === "string" && s.trim() ? s.trim() : null);
// 전화번호: 빈 값·"null"/"undefined" 문자열·숫자 없는 값은 null (화면 public/js/display.js cleanTel과 같은 규칙)
// "null" 같은 글자나 "000-0000-0000"처럼 0으로만 된 자리 채움 번호는 미등록(null)
export const cleanTel = (s) => { const t = clean(s); return !t || /^(null|undefined|none|-|없음)$/i.test(t) || !/\d/.test(t) || /^0+$/.test(t.replace(/\D/g, "")) ? null : t; };

// "중등영어:250000, 고등영어:300000" → [{ name, fee }]  (과정명 안의 쉼표도 허용)
export function parseFees(text) {
  const s = clean(text);
  if (!s) return [];
  const out = [];
  const re = /:\s*(\d+)\s*(?:,|$)/g;
  let last = 0, m;
  while ((m = re.exec(s))) {
    const name = s.slice(last, m.index).trim().replace(/^,\s*/, "");
    const fee = Number(m[1]);
    if (name && fee >= 10_000) out.push({ name, fee }); // 0원·1원 같은 무료특강/오입력 제외
    last = re.lastIndex;
  }
  return out;
}

// 특강·단기 과정: '특강', '방학', '캠프', 'N주'(예: 1주, 2주반 — '주2회'는 제외)
// 정규 월 교습비가 아니므로 대표 가격·범위·정렬·지역 통계에서 뺀다
export const SPECIAL_COURSE_RE = /특강|방학|캠프|\d+\s*주(?!\s*\d*\s*회)/;

function tagsFrom(rules, text) {
  return rules.filter(([, re]) => re.test(text)).map(([tag]) => tag);
}

// 과목 판정 (문자열 하나 단위): '독서'·'독해'는 같은 문자열에 영어가 있으면 영어 수업으로 보고 국어·논술로 판정하지 않는다
// 예) "영어독해" → 영어 / "초등독해" → 국어 / "독서논술" → 논술
// '외국어'·'중국어'는 글자 안에 '국어'가 있지만 국어가 아니므로, 국어 판정에서만 지운다
const ENGLISH_RE = SUBJECT_RULES.find(([tag]) => tag === "영어")[1];
const NOT_KOREAN_RE = /외국어|중국어/g;
export function subjectsOfText(text) {
  let s = String(text ?? "");
  if (ENGLISH_RE.test(s)) s = s.replace(/독서|독해/g, " ");
  const forKorean = s.replace(NOT_KOREAN_RE, " ");
  return SUBJECT_RULES.filter(([tag, re]) => re.test(tag === "국어" ? forKorean : s)).map(([tag]) => tag);
}
// 과목 = 교습과정명에서 찾은 과목 ∪ 학원명에서 찾은 과목 (교습과정 · 과정 목록 항목 · 교습비 과정명 · 학원명을 각각 판정)
export function subjectsOf(n, fees = parseFees(n.PSNBY_THCC_CNTNT)) {
  const parts = [n.LE_CRSE_NM, ...String(n.LE_CRSE_LIST_NM ?? "").split(","), ...fees.map((f) => f.name), n.ACA_NM];
  const texts = parts.filter((p) => p && p.trim());
  const found = new Set(texts.flatMap(subjectsOfText));
  // 언어가 불명확한 외국어 표기(실용외국어 등)는 영어 과목이 없는 학원에서만 '외국어'로 판정
  // (NEIS는 영어 학원도 '실용외국어'로 분류하므로, 영어 학원까지 외국어로 묶지 않기 위함)
  if (!found.has("영어") && texts.some((t) => GENERIC_FOREIGN_RE.test(t))) found.add("외국어");
  return SUBJECT_RULES.map(([tag]) => tag).filter((t) => found.has(t)); // 규칙 순서로 정렬
}

// YYYYMMDD → YYYY-MM-DD
function ymd(s) {
  const v = clean(s);
  return v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null;
}

// 이름+주소 기반 안정적 숫자 ID (새로고침해도 같은 학원은 같은 ID)
function stableId(...parts) {
  let h = 2166136261;
  for (const ch of parts.join("|")) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

// ── 결합: NEIS = 원본, 경기데이터드림 = 보조 ──
// 학원 목록·이름·등록번호·주소·교습비·기준일은 NEIS 값만 사용한다.
// 경기데이터드림은 같은 학원으로 확인될 때만 좌표·전화번호·교습계열을 덧붙인다 (없으면 null).
const addrKey = (s) => String(s ?? "").replace(/\s/g, "").split(",")[0];

// 동 이름 정규화: '마두동 ', '풍동 1', '풍동1가', '마두1동' → '마두동'·'풍동'
export function normDong(s) {
  return String(s ?? "").replace(/\s+/g, "").replace(/\d+가$/, "").replace(/\d+/g, "");
}
// NEIS 상세주소 괄호 속 동: ", 408호(향동동)" / ", 3층 (마두동, 현대프라자)" / " 5층(3-1호)(마두동)" → 동
// 괄호가 여러 개일 수 있어 모든 괄호 항목 중 '…동/가/리/읍/면'으로 끝나는 첫 항목을 쓴다
const neisDong = (n) => {
  const items = [...String(n.FA_RDNDA ?? "").matchAll(/\(([^)]+)\)/g)].flatMap((m) => m[1].split(","));
  return items.map(normDong).find((d) => /[가-힣](동|가|리|읍|면)$/.test(d)) ?? "";
};
// 경기데이터드림 동: EMD_NM, 비어 있으면 지번주소의 '…동'
const ggDong = (g) => normDong(g.EMD_NM)
  || normDong(String(g.REFINE_LOTNO_ADDR ?? "").split(" ").find((t) => /^[가-힣]+\d*가?$/.test(t) && /(동|\d가|리)$/.test(t)));

// 같은 학원 판정: 이름이 같고, 도로명주소가 같거나 동이 같을 때만 (이름만 같고 다른 곳에 있는 학원 방지)
export function findGgMatch(n, ggByName) {
  const cands = ggByName.get(normName(n.ACA_NM)) ?? [];
  const a = addrKey(n.FA_RDNMA);
  const sameRoad = (g) => Boolean(a) && addrKey(g.REFINE_ROADNM_ADDR).startsWith(a);
  const nd = neisDong(n);
  const ok = cands.filter((g) => sameRoad(g) || (nd && ggDong(g) === nd));
  if (ok.length <= 1) return ok[0] ?? null;
  // 같은 동에 동명 학원이 여러 곳이면 도로명주소로 구분, 안 되면 붙이지 않는다
  return ok.find(sameRoad) ?? null;
}

export function mergeAcademies(neisRows, ggRows) {
  const ggByName = new Map();
  for (const g of ggRows) {
    const k = normName(g.FACLT_NM);
    if (!ggByName.has(k)) ggByName.set(k, []);
    ggByName.get(k).push(g);
  }

  const out = [];
  for (const n of neisRows) {
    if (n.REG_STTUS_NM && n.REG_STTUS_NM !== "개원") continue;
    if (!isTargetRealm(n)) continue;

    const g = findGgMatch(n, ggByName);
    const lat = Number(g?.REFINE_WGS84_LAT), lng = Number(g?.REFINE_WGS84_LOGT);
    const hasLoc = Boolean(g) && Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;

    const fees = parseFees(n.PSNBY_THCC_CNTNT);
    const feeItems = fees.map((f) => ({ ...f, grades: tagsFrom(GRADE_RULES, f.name), special: SPECIAL_COURSE_RE.test(f.name) }));
    const regularFees = feeItems.filter((f) => !f.special).map((f) => f.fee);
    const name = clean(n.ACA_NM) ?? "이름 없음";
    const text = [name, n.LE_CRSE_NM, n.LE_CRSE_LIST_NM, ...fees.map((f) => f.name)].filter(Boolean).join(" "); // 학년 판정용
    const subjects = subjectsOf(n, fees);
    const roadAddr = clean(n.FA_RDNMA);
    const address = roadAddr ? [roadAddr, clean(n.FA_RDNDA)?.replace(/^,\s*/, "")].filter(Boolean).join(" ") : "주소 정보 없음";

    out.push({
      // ── NEIS (원본) ──
      id: stableId(n.ATPT_OFCDC_SC_CODE ?? "", n.ACA_ASNUM ?? name), // 교육청 + 학원등록번호 기반
      regNo: clean(n.ACA_ASNUM),
      name,
      type: clean(n.ACA_INSTI_SC_NM),          // 학원 / 교습소
      realm: clean(n.REALM_SC_NM),             // 분야
      course: clean(n.LE_CRSE_NM),             // 교습과정
      address,
      roadAddress: roadAddr,                   // NEIS 도로명주소(상세 제외) — Geocoding 보완에 사용
      subjects,
      grades: [...new Set([...feeItems.flatMap((f) => f.grades), ...tagsFrom(GRADE_RULES, text)])],
      feeItems,                                // 비어 있으면 교습비 데이터 없음
      monthlyFeeMin: regularFees.length ? Math.min(...regularFees) : null, // 정규 과정 기준 (특강·단기 제외)
      monthlyFeeMax: regularFees.length ? Math.max(...regularFees) : null,
      // 정원: 0 또는 10,000명 이상(원격 학원 등 오입력)은 '정보 없음'
      capacity: Number.isFinite(n.TOFOR_SMTOT) && n.TOFOR_SMTOT > 0 && n.TOFOR_SMTOT < 10_000 ? n.TOFOR_SMTOT : null,
      feeDisclosed: n.THCC_OTHBC_YN === "Y",
      feeUpdatedAt: ymd(n.LOAD_DTM),           // NEIS 데이터 수정일 (교습비 기준일)
      // ── 경기데이터드림 (보조) ──
      lat: hasLoc ? lat : null,
      lng: hasLoc ? lng : null,
      locSource: hasLoc ? "경기데이터드림" : null, // 좌표 출처 (서버에서 Geocoding으로 보완되면 "NAVER Geocoding")
      tel: cleanTel(n.FA_TELNO) ?? cleanTel(g?.TELNO), // NEIS가 "null" 문자열을 보내는 경우가 있음
      supplement: g ? { source: "경기데이터드림", category: clean(g.CRSE_CLASS_NM), emd: clean(g.EMD_NM) } : null,
    });
  }
  return out;
}

// ── 지역 단위 로드 + 캐시 ──
const AUX_FAIL_TTL_MS = 5 * 60 * 1000;   // 보조 API 실패·건수 불일치 시에는 5분 뒤 다시 시도
const CACHE_MAX_REGIONS = 40;            // 메모리 보호: 최근 조회한 지역만 보관 (오래된 것부터 제거)
const cache = new Map();    // key → { data, fetchedAt, ttl } (Map 순서 = 최근 사용 순)
const inflight = new Map(); // 동시 요청 합치기

// 경기데이터드림은 경기도 데이터만 제공하므로 경기도교육청(J10) 지역에서만 보조 정보를 붙인다.
export const GG_ATPT = "J10";

export function clearCache() { cache.clear(); inflight.clear(); }

function cachePut(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > CACHE_MAX_REGIONS) cache.delete(cache.keys().next().value);
}

/**
 * NEIS가 실패하면 오류. 경기데이터드림(보조)만 실패하면 NEIS 데이터는 그대로 주고 auxError로 알린다.
 * @param {{ sigun: string, atpt: string }} region  예: { sigun: "고양시", atpt: "J10" } / { sigun: "강남구", atpt: "B10" }
 * @param {{ ggKey: string, neisKey: string, fetchImpl?: typeof fetch, now?: () => number }} deps
 */
export async function loadRegion(region, { ggKey, neisKey, fetchImpl = fetch, now = Date.now }) {
  if (!neisKey) throw new PublicApiError("server", "NO_KEY", "서버에 NEIS 인증키가 설정되지 않았어요.");
  const key = `${region.atpt}:${region.sigun}`;
  const hit = cache.get(key);
  if (hit && now() - hit.fetchedAt < hit.ttl) {
    cachePut(key, hit); // 최근 사용으로 갱신
    return { ...hit.data, fetchedAt: hit.fetchedAt, stale: false, cached: true };
  }

  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      const ggApplicable = region.atpt === GG_ATPT;
      const [neisRes, ggRes] = await Promise.allSettled([
        fetchAll({ fetchImpl, source: "NEIS", baseUrl: NEIS_URL, service: "acaInsTiInfo", key: neisKey, params: { ATPT_OFCDC_SC_CODE: region.atpt, ADMST_ZONE_NM: region.sigun } }),
        !ggApplicable ? Promise.resolve(null)
          : ggKey
            ? fetchAll({ fetchImpl, source: "경기데이터드림", baseUrl: GG_URL, service: "TninsttInstutM", key: ggKey, params: { SIGUN_NM: region.sigun } })
            : Promise.reject(new PublicApiError("server", "NO_KEY", "서버에 경기데이터드림 인증키가 설정되지 않았어요.")),
      ]);
      if (neisRes.status === "rejected") throw neisRes.reason; // 원본 실패 = 전체 실패

      const neis = neisRes.value;
      const gg = ggRes.status === "fulfilled" ? ggRes.value : null;
      const auxError = ggRes.status === "rejected"
        ? `${ggRes.reason?.source ?? "경기데이터드림"}: ${ggRes.reason?.message ?? "오류"}` : null;
      const academies = mergeAcademies(neis.rows, gg?.rows ?? []);
      const data = {
        academies,
        auxError,
        sources: {
          neisRows: neis.received,
          neis: { total: neis.total, received: neis.received, pages: neis.pages, complete: neis.complete, retried: neis.retried },
          ggApplicable,
          ggRows: gg ? gg.received : null,
          withFee: academies.filter((a) => a.feeItems.length).length,
          withLocation: academies.filter((a) => a.lat != null).length,
        },
      };
      const ttl = auxError || !neis.complete ? AUX_FAIL_TTL_MS : CACHE_TTL_MS;
      cachePut(key, { data, fetchedAt: now(), ttl });
      return data;
    })().finally(() => inflight.delete(key)));
  }

  try {
    const data = await inflight.get(key);
    return { ...data, fetchedAt: cache.get(key).fetchedAt, stale: false, cached: false };
  } catch (err) {
    // 원본(NEIS) 갱신 실패 시 이전 데이터가 있으면 '오래된 데이터'로 표시해 제공
    if (hit) return { ...hit.data, fetchedAt: hit.fetchedAt, stale: true, staleReason: err.message, cached: true };
    throw err;
  }
}


export function findCachedAcademy(id) {
  for (const { data } of cache.values()) {
    const a = data.academies.find((x) => x.id === id);
    if (a) return a;
  }
  return null;
}
