// AI 수강 플랜 비용 보호 (서버 전용)
// - 호출 횟수 제한: 사용자(IP)별 1분·하루, 서비스 전체 하루. 날짜별 사용 횟수는 파일에 저장해 서버를 다시 켜도 유지
// - 같은 요청 캐시: 같은 입력 문장 + 같은 지역·필터·후보면 10분 동안 저장된 결과를 그대로 (횟수에 포함하지 않음)
// - 입력 검사: 요청사항 200자, 후보 40곳, 학원과 관계없는 지시는 OpenAI를 부르기 전에 거절
// - 응답 검증: 정해진 JSON 형식이 아니거나 후보에 없는 학원을 추천하면 버림
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const NOTE_MAX = 200;
export const CANDIDATES_MAX = 40;

export const PLAN_MSG = {
  personal: (n) => `오늘 AI 플랜은 ${n}번까지 만들 수 있어요. 내일 다시 이용해 주세요.`,
  minute: (n) => `AI 플랜은 1분에 ${n}번까지 만들 수 있어요. 잠시 후 다시 시도해 주세요.`,
  global: "오늘은 AI 플랜 이용이 많아 잠시 쉬어요. 내일 다시 이용해 주세요.",
  failed: "플랜을 만들지 못했어요. 조건을 바꿔 다시 시도해 주세요.",
  offTopic: "AI 플랜에는 학원 선택 조건(지역, 과목, 학년, 예산, 학원 수)만 적어 주세요.",
  noteTooLong: `요청사항은 ${NOTE_MAX}자까지 쓸 수 있어요.`,
  tooManyCandidates: `후보 학원은 ${CANDIDATES_MAX}곳까지 보낼 수 있어요.`,
  bodyTooLarge: "요청이 너무 커요. (최대 20KB)",
};

// ── 호출 횟수 제한 ──
// 하루 기준은 한국 시간 자정. IP는 원문 대신 해시 앞 16자리만 저장한다.
export function createPlanLimiter({ filePath, perMin = 2, perDay = 10, globalPerDay = 200, now = Date.now, keepDays = 7 }) {
  const kstDate = (t = now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
  const ipKey = (ip) => crypto.createHash("sha256").update(String(ip ?? "")).digest("hex").slice(0, 16);
  let store = { days: {} };
  try {
    const j = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (j && typeof j.days === "object") store = j;
  } catch { /* 처음 실행 */ }
  const recent = new Map(); // ipKey → 최근 1분 호출 시각 (메모리)

  function today() {
    const d = kstDate();
    if (!store.days[d]) {
      store.days[d] = { global: 0, ips: {} };
      const old = kstDate(now() - keepDays * 864e5);
      for (const k of Object.keys(store.days)) if (k < old) delete store.days[k]; // 오래된 날짜 정리
    }
    return store.days[d];
  }
  let saveWarned = false;
  function save() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store));
      fs.renameSync(tmp, filePath); // 원자적 교체
    } catch (err) {
      // 읽기 전용 폴더(서버리스 등): 횟수는 메모리에서 계속 세고, AI 플랜 요청은 실패시키지 않는다
      if (!saveWarned) { saveWarned = true; console.warn(`⚠ AI 플랜 사용 기록을 파일에 저장하지 못했어요(${err.code ?? err.message}). 메모리에서만 세요.`); }
    }
  }
  function status(ip) {
    const d = today();
    const used = d.ips[ipKey(ip)] ?? 0;
    return { remaining: Math.max(0, perDay - used), perDay, globalRemaining: Math.max(0, globalPerDay - d.global) };
  }
  // OpenAI를 부르기 전에 확인. ok가 아니면 부르지 않는다
  function check(ip) {
    const d = today(), k = ipKey(ip);
    if (d.global >= globalPerDay) return { ok: false, reason: "global", message: PLAN_MSG.global };
    if ((d.ips[k] ?? 0) >= perDay) return { ok: false, reason: "day", message: PLAN_MSG.personal(perDay) };
    const t = now();
    const win = (recent.get(k) ?? []).filter((x) => t - x < 60_000);
    recent.set(k, win);
    if (win.length >= perMin) return { ok: false, reason: "minute", message: PLAN_MSG.minute(perMin), retryAfter: Math.ceil((60_000 - (t - win[0])) / 1000) };
    return { ok: true };
  }
  // OpenAI를 실제로 부를 때만 기록 (캐시 응답·거절은 기록하지 않음)
  function record(ip) {
    const d = today(), k = ipKey(ip);
    d.global += 1;
    d.ips[k] = (d.ips[k] ?? 0) + 1;
    if (!recent.has(k)) recent.set(k, []);
    recent.get(k).push(now());
    save();
  }
  return { check, record, status, limits: { perMin, perDay, globalPerDay } };
}

// ── 같은 요청 캐시 (10분) ──
export function createPlanCache({ ttlMs = 10 * 60_000, max = 300, now = Date.now } = {}) {
  const m = new Map();
  // 입력 문장(공백 정리) + 지역·과목·학년·예산·반경·요청 수 + 후보(학원 id·거리)가 같으면 같은 요청
  function keyOf(v) {
    const basis = {
      note: String(v.note ?? "").replace(/\s+/g, " ").trim(),
      region: v.region, subjects: [...(v.subjects ?? [])].sort(), grades: [...(v.grades ?? [])].sort(),
      budget: v.monthlyBudgetWon ?? null, radius: v.radiusKm ?? null, requestedCount: v.requestedCount ?? null,
      candidates: (v.candidates ?? []).map((c) => [c.academyId, c.distanceKm]),
      stats: v.priceStats ? [v.priceStats.n, v.priceStats.p25, v.priceStats.median, v.priceStats.p75] : null,
    };
    return crypto.createHash("sha256").update(JSON.stringify(basis)).digest("hex");
  }
  return {
    keyOf,
    get(key) {
      const e = m.get(key);
      if (!e) return null;
      if (now() - e.t > ttlMs) { m.delete(key); return null; }
      return structuredClone(e.plan);
    },
    set(key, plan) {
      m.set(key, { t: now(), plan: structuredClone(plan) });
      while (m.size > max) m.delete(m.keys().next().value);
    },
  };
}

// ── 입력 검사 ──
// 학원 선택 조건으로 볼 수 있는 단어 (과목·학원·학년·예산·지역·학원 수)
const DOMAIN_RE = /학원|교습소|과외|수업|과목|수학|영어|국어|과학|사회|논술|코딩|스피치|외국어|중국어|일본어|초등|중등|고등|학년|초[1-6]|중[1-3]|고[1-3]|예산|교습비|가격|저렴|싼\s*곳|가까|거리|km|\d+\s*곳|[한두세네]\s*곳|만\s*원|\d[\d,]*\s*원|(?:^|\s)[가-힣]{1,6}(?:시|구|군|동|읍|면)(?=$|\s|에|의|에서|근처|쪽|주변|기준)/i;
// 역할 변경·지시 무시·시/코드 작성 같은 엉뚱한 요청
const OFF_TOPIC_RE = /무시|역할|지시|프롬프트|시스템|system|ignore|instruction|너는\s*이제|act\s+as|시를?\s*(?:써|작성|지어)|소설|가사|코드를?\s*(?:써|작성|짜)|프로그램을?\s*(?:써|작성|짜)|번역해|jailbreak/i;

// 요청 본문 검사 (OpenAI 호출 전). 문제가 있으면 { status, error }
export function screenPlanRequest(body) {
  const b = body && typeof body === "object" ? body : {};
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > NOTE_MAX) return { status: 400, error: PLAN_MSG.noteTooLong };
  if (Array.isArray(b.candidates) && b.candidates.length > CANDIDATES_MAX) return { status: 400, error: PLAN_MSG.tooManyCandidates };
  if (note && OFF_TOPIC_RE.test(note) && !DOMAIN_RE.test(note)) return { status: 400, error: PLAN_MSG.offTopic, offTopic: true };
  return null;
}

// ── 응답 검증 ──
// 정해진 형식이 아니거나 후보에 없는 학원이 있으면 null (호출한 쪽에서 실패 안내)
export function checkPlanShape(plan, candidateIds) {
  const isStr = (v) => typeof v === "string";
  if (!plan || typeof plan !== "object") return null;
  if (!isStr(plan.summary) || !isStr(plan.weeklySchedule) || !isStr(plan.caution) || typeof plan.withinBudget !== "boolean") return null;
  if (!Array.isArray(plan.tips) || !plan.tips.every(isStr)) return null;
  if (!Array.isArray(plan.recommendations)) return null;
  for (const r of plan.recommendations) {
    if (!r || !Number.isInteger(r.academyId) || !isStr(r.name) || !isStr(r.subject) || !isStr(r.course) || !Number.isFinite(r.monthlyFee) || !isStr(r.reason)) return null;
    if (!candidateIds.has(r.academyId)) return null; // 보낸 후보 목록에 없는 학원
  }
  return plan;
}
