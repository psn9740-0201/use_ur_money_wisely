// AI 수강 플랜 응답 보정 (서버 전용, 순수 함수 — test/planFix.test.js에서 오프라인으로 검증)
// 원칙: 모델이 데이터에 없는 내용을 쓰지 않도록, 확인 가능한 사실(과정명·금액·거리·갱신일)로만 고친다.

export const NO_SCHEDULE_TEXT = "수업 횟수·시간은 교육청 데이터에 없어 상담 시 확인이 필요해요.";
export const CAUTION_TEXT = "교육청에 신고된 금액이라 실제 교습비와 다를 수 있어요. 1년 넘게 갱신되지 않은 학원도 있으니 상담 시 꼭 확인하세요.";

// 요청한 추천 개수: "2곳", "두 곳", "3군데" (1~5)
const KOR_NUM = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5 };
export function parseRequestedCount(note) {
  const t = String(note ?? "");
  const m = t.match(/(\d+)\s*(?:곳|군데|개\s*학원)/) ?? t.match(/(한|두|세|네|다섯)\s*(?:곳|군데)/);
  if (!m) return null;
  const n = KOR_NUM[m[1]] ?? Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 5) : null;
}

// '~해요'체로 통일 (자주 나오는 '~습니다/입니다/합니다/됩니다' 어미만 규칙적으로 바꾼다)
const hasBatchim = (ch) => { const c = ch.charCodeAt(0) - 0xac00; return c >= 0 && c <= 11171 && c % 28 !== 0; };
const vowelOf = (ch) => { const c = ch.charCodeAt(0) - 0xac00; return c >= 0 && c <= 11171 ? Math.floor((c % 588) / 28) : -1; };
export function toHaeyo(text) {
  return String(text ?? "")
    .replace(/([가-힣])입니다/g, (_, p) => p + (hasBatchim(p) ? "이에요" : "예요"))
    .replace(/합니다/g, "해요").replace(/됩니다/g, "돼요")
    .replace(/([가-힣])습니다/g, (_, p) => {
      // ㅂ 불규칙: 가깝다 → 가까워요, 어렵다 → 어려워요 (좁다·잡다·입다 등은 규칙 활용)
      const c = p.charCodeAt(0) - 0xac00;
      if (c % 28 === 17 && !"좁잡입씹뽑업".includes(p)) return String.fromCharCode(p.charCodeAt(0) - 17) + "워요";
      return p + ([0, 8].includes(vowelOf(p)) ? "아요" : "어요");
    })
    .replace(/하십시오/g, "하세요")
    .replace(/이랍니다/g, "이에요").replace(/([가-힣])랍니다/g, "$1래요");
}

// 정보 갱신일(YYYY-MM-DD)이 1년 넘게 지났는지, 문장용 표기("2024년 8월")
export const isStaleDate = (ymd, now = Date.now()) => Boolean(ymd) && now - Date.parse(ymd) > 365 * 864e5;
export const feeDateText = (ymd) => (ymd ? `${ymd.slice(0, 4)}년 ${Number(ymd.slice(5, 7))}월` : null);

// 268000 → "268,000원"
export const wonText = (n) => `${Math.round(Number(n)).toLocaleString("ko-KR")}원`;
// 지역 시세 표기: 목록 화면과 같은 '만 원' 단위 (198,750 → "19.9만 원", 210,000 → "21만 원")
export const manText = (n) => { const r = Math.round(Number(n) / 1000) / 10; return `${Number.isInteger(r) ? r : r.toFixed(1)}만 원`; };

// 응답 문장 속 쉼표 없는 금액(5자리 이상, 뒤에 원·~·에서·부터)을 "268,000" 형식으로
// 연도(2024년)·전화번호(031-…)·거리(0.59km)는 건드리지 않는다
export function commaWon(text) {
  return String(text ?? "").replace(/(?<![\d,.\-])(\d{5,})(?![\d,.\-])(?=\s*(?:원|~|～|에서|부터))/g,
    (m) => Number(m).toLocaleString("ko-KR"));
}

// 과정명에 '주N회'가 있는지
const WEEKLY_RE = /주\s*\d+\s*회/;

// weeklySchedule: 추천 과정명 중 하나라도 '주N회'가 없으면 모델 문장 대신 고정 안내 (수업 횟수를 지어내지 않도록)
export function fixSchedule(schedule, recommendations) {
  const recs = Array.isArray(recommendations) ? recommendations : [];
  if (!recs.length || recs.some((r) => !WEEKLY_RE.test(String(r.course ?? "")))) return NO_SCHEDULE_TEXT;
  return commaWon(schedule);
}

// reason 보정
//  1) 모델이 쓴 갱신일 문장은 버리고, 1년 넘게 갱신되지 않은 학원(feeDateStale)에만 서버가 맨 뒤에 붙인다
//  2) 가격 표현은 "과정 월 N원으로 {pricePosition}이에요." 한 문장만 (모델의 가격 문장은 제거)
//  3) km 숫자가 없으면 "약 N.Nkm 거리예요."를 붙임 (위치 정보가 없으면 그 사실을 안내)
//  4) 어미는 '~해요'체로 통일
const STALE_SENTENCE_RE = /[^.!?。]*갱신되지 않은 금액[^.!?。]*[.!?。]?/g;
const KM_RE = /\d+(?:\.\d+)?\s*km/i;
export const kmText = (km) => `약 ${Math.max(0.1, Math.round(Number(km) * 10) / 10)}km 거리예요.`;

// 가격을 말하는 문장 (서버가 만든 가격 문장 하나로 대체)
const PRICE_SENTENCE_RE = /시세|가격|저렴|비싸|교습비|수업료|\d[\d,]*\s*원|만\s*원/;
// 문장 나누기: '. ' 등 문장부호 + 공백에서만 (0.6km, 2026.07.12 같은 숫자 속 마침표는 그대로)
export const splitSentences = (text) => String(text ?? "").split(/(?<=[.!?。])\s+/).map((s) => s.trim()).filter(Boolean);

// position: 추천한 과정 금액 기준 시세 위치 (없으면 후보의 pricePosition)
export function fixReason(reason, c, item, position = c.pricePosition) {
  // 1) 모델이 쓴 갱신일 문장은 모두 버린다 (1년 넘은 학원에만 서버가 정확한 날짜로 다시 붙임)
  const text = String(reason ?? "").replace(/(\d{4}년 \d{1,2}월) 기준 신고 금액/g, "$1 이후 갱신되지 않은 금액").replace(STALE_SENTENCE_RE, " ");
  // 2) 가격 문장은 pricePosition 기반 한 문장만 (모델의 가격 표현은 중복이므로 제거)
  const others = splitSentences(toHaeyo(text)).filter((s) => !PRICE_SENTENCE_RE.test(s));
  const price = `${item.name} 월 ${wonText(item.fee)}${position ? `으로 ${position}이에요.` : "이에요."}`;
  let body = [price, ...others].join(" ");
  // 3) km 숫자가 없으면 거리 문장
  if (!KM_RE.test(body)) {
    body += c.distanceKm != null ? ` ${kmText(c.distanceKm)}` : " 위치 정보가 없어 거리는 상담 시 확인이 필요해요.";
  }
  // 4) 1년 넘게 갱신되지 않은 학원에만 갱신일 문장 (맨 뒤)
  if (c.feeDateStale && c.feeDateText) body += ` ${c.feeDateText} 이후 갱신되지 않은 금액이라 상담 시 확인이 필요해요.`;
  return commaWon(body);
}

// 플랜 전체 보정: 추천은 이미 서버 데이터로 과정·금액이 맞춰진 상태라고 가정
// 받침에 맞는 조사: '…교습소는' / '…학원은' (한글이 아니면 '은(는)')
const topic = (name) => { const ch = String(name).trim().slice(-1); return /[가-힣]/.test(ch) ? (hasBatchim(ch) ? "은" : "는") : "은(는)"; };
// 요약에서 지울 시세 관련 문장 (서버 문장으로 대체)
const MARKET_SENTENCE_RE = /시세|가격대|저렴|비싸|중간값|낮은 편|높은 편|수준이/;

// 요약의 시세 문장: 지역 시세 한 줄 + 학원마다 "{학원명}은 {과정} 월 {금액}으로 {시세 위치}이에요."
export function priceSummaryLines(recs, positionOf, stats) {
  const lines = [];
  if (stats && stats.n >= 10 && stats.p25Text && stats.p75Text && stats.medianText) {
    // "보통 19.9만~34.1만 원" (앞쪽 단위는 생략해 목록 화면 문구와 같게)
    lines.push(`지역 시세(교습비 공개 ${stats.n.toLocaleString("ko-KR")}곳 기준)는 보통 ${String(stats.p25Text).replace(/\s*원$/, "")}~${stats.p75Text}, 중간 ${stats.medianText}이에요.`);
  }
  for (const r of recs) {
    const pos = positionOf ? positionOf(r.monthlyFee) : null;
    lines.push(`${r.name}${topic(r.name)} ${r.course} 월 ${wonText(r.monthlyFee)}${pos ? `으로 ${pos}이에요.` : "이에요."}`);
  }
  return lines;
}

// 요약 첫머리 "사용자가 요청한" 같은 3인칭 표현 → "요청하신"
export const fixAddress = (text) => String(text ?? "").replace(/사용자\s*(?:님)?\s*(?:가|이|께서)\s*요청(?:한|하신)/g, "요청하신");

// 비용 절감 팁 보정
//  - 한 항목에 여러 문장이면 문장마다 따로 (화면에서 한 줄에 한 문장)
//  - 추천 이유에 이미 있는 가격·거리만 되풀이하는 문장은 버린다 (팁은 비용을 아끼거나 확인할 점)
//  - 남는 팁이 없으면 데이터와 무관한 기본 확인 사항 2개
export const DEFAULT_TIPS = [
  "교재비·차량비처럼 교습비에 포함되지 않는 비용이 있는지 상담 때 함께 물어보세요.",
  "형제 할인이나 장기 등록 할인이 있는지 확인해 보세요.",
];
const TIP_KEEP_RE = /할인|교재|차량|추가\s*비용|부대|예산|합계|아낄|절약|남는|여유|비교|상담|문의|형제|환불|체험|무료/;
const TIP_RESTATE_RE = /\d[\d,]*\s*원|만\s*원|거리|가까|km|위치해/;
export function fixTips(tips) {
  const seen = new Set();
  const out = [];
  for (const t of Array.isArray(tips) ? tips : []) {
    for (const s of splitSentences(commaWon(toHaeyo(t)))) {
      if (TIP_RESTATE_RE.test(s) && !TIP_KEEP_RE.test(s)) continue; // 가격·거리 되풀이
      if (seen.has(s)) continue;
      seen.add(s); out.push(s);
    }
  }
  return (out.length ? out : DEFAULT_TIPS).slice(0, 3);
}

// positionOf(fee): 시세 위치 계산 함수 (서버가 지역 분포로 만든 것). 추천 과정 금액으로 판단한다
// stats: 지역 시세 통계 (p25Text 등). 요약의 시세 문장은 AI 문장을 지우고 서버 문장으로 바꾼다
export function fixPlan(plan, byId, positionOf = null, stats = null) {
  const recs = (plan.recommendations ?? []).map((r) => {
    const c = byId.get(r.academyId);
    const pos = positionOf ? positionOf(r.monthlyFee) : c?.pricePosition;
    return c ? { ...r, reason: fixReason(r.reason, c, { name: r.course, fee: r.monthlyFee }, pos) } : r;
  });
  return {
    ...plan,
    recommendations: recs,
    summary: commaWon([
      ...splitSentences(fixAddress(toHaeyo(plan.summary))).filter((s) => !MARKET_SENTENCE_RE.test(s)),
      ...priceSummaryLines(recs, positionOf, stats),
    ].join(" ")),
    weeklySchedule: fixSchedule(toHaeyo(plan.weeklySchedule), recs),
    tips: fixTips(plan.tips),
    caution: CAUTION_TEXT, // 고정 안내
  };
}
