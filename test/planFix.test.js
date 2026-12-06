// AI 수강 플랜 응답 보정 (lib/planFix.js) — OpenAI 호출 없이 실제 응답 형태로 검증
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixPlan, fixReason, fixSchedule, commaWon, kmText, wonText, toHaeyo, splitSentences, parseRequestedCount,
  isStaleDate, feeDateText, NO_SCHEDULE_TEXT, CAUTION_TEXT, manText, fixTips, fixAddress, DEFAULT_TIPS } from "../lib/planFix.js";

const NOW = Date.parse("2026-12-06");
const candOf = (date, extra = {}) => ({ pricePosition: "시세보다 낮은 편", distanceKm: 0.59, feeDateStale: isStaleDate(date, NOW), feeDateText: feeDateText(date), ...extra });
const cand = candOf("2024-08-04");
const item = { name: "수학(중등)", fee: 200000 };
const STALE = "2024년 8월 이후 갱신되지 않은 금액이라 상담 시 확인이 필요해요.";
const PRICE = "수학(중등) 월 200,000원으로 시세보다 낮은 편이에요.";

test("갱신일 문장: 1년 넘은 학원에만 (2026-07-12 → 없음, 2024-08-04 → 있음)", () => {
  assert.equal(isStaleDate("2026-07-12", NOW), false);
  assert.equal(isStaleDate("2024-08-04", NOW), true);
  assert.equal(isStaleDate(null, NOW), false);
  // 매쓰토리수학교습소(2026-07-12): 모델이 갱신일 문장을 붙여도 지운다
  const fresh = fixReason("시세 수준이고 정원 10명이에요. 2026년 7월 이후 갱신되지 않은 금액이라 상담 시 확인이 필요해요.", candOf("2026-07-12"), item);
  assert.doesNotMatch(fresh, /갱신되지 않은/);
  // 2024-08-04: 모델이 빠뜨려도 서버가 정확한 날짜로 붙인다
  assert.match(fixReason("정원 19명이에요.", cand, item), /2024년 8월 이후 갱신되지 않은 금액이라 상담 시 확인이 필요해요\.$/);
});

test("weeklySchedule: 추천 과정명에 '주N회'가 없으면 고정 안내로 덮어쓴다", () => {
  assert.equal(fixSchedule("주 2회 수업", [{ course: "수학(중등)" }]), NO_SCHEDULE_TEXT, "실제 응답에서 지어낸 '주 2회'");
  assert.equal(fixSchedule("주 2회 수업", []), NO_SCHEDULE_TEXT);
  assert.equal(fixSchedule("주 3회, 월 220000원", [{ course: "초등영어 주3회" }]), "주 3회, 월 220,000원", "과정명에 주N회가 있으면 유지(금액만 쉼표)");
  assert.equal(fixSchedule("주 2회", [{ course: "초등영어 주2회" }, { course: "중등수학" }]), NO_SCHEDULE_TEXT, "하나라도 없으면 덮어씀");
});

test("금액 쉼표: 쉼표 없는 금액만 '268,000' 형식으로, 연도·전화·거리는 그대로", () => {
  assert.equal(commaWon("지역 시세(보통 268000~347500원, 중간 300000원)"), "지역 시세(보통 268,000~347,500원, 중간 300,000원)");
  assert.equal(commaWon("268000원에서 347500원 사이"), "268,000원에서 347,500원 사이");
  assert.equal(commaWon("이미 200,000원"), "이미 200,000원");
  assert.equal(commaWon("2024년 8월, 031-916-12345 문의, 0.59km"), "2024년 8월, 031-916-12345 문의, 0.59km");
  assert.equal(wonText(268000), "268,000원");
});

test("reason: 가격은 pricePosition 한 문장, 다른 가격 표현은 제거, km 없으면 거리 문장, 갱신일은 맨 뒤", () => {
  const r = fixReason(`시세보다 낮은 편의 가격으로, 거리도 가까워 접근성이 좋습니다. 19명의 학급 정원으로 안정적인 학습 환경이 마련되어 있습니다. ${STALE}`, cand, item);
  assert.equal(r, `${PRICE} 19명의 학급 정원으로 안정적인 학습 환경이 마련되어 있어요. 약 0.6km 거리예요. ${STALE}`);
  assert.equal((r.match(/시세/g) ?? []).length, 1, "시세 표현은 한 번만");
  assert.equal(kmText(1.82), "약 1.8km 거리예요.");
  assert.equal(kmText(0.03), "약 0.1km 거리예요.");
  // km가 들어 있는 비가격 문장은 그대로 두고 거리 문장을 더하지 않음
  assert.equal(fixReason("0.59km로 가까워요.", cand, item), `${PRICE} 0.59km로 가까워요. ${STALE}`);
  // 위치 정보가 없으면 거리 대신 안내
  assert.match(fixReason("정원 10명의 소규모 수업이에요.", candOf("2026-07-12", { distanceKm: null }), item), /위치 정보가 없어 거리는 상담 시 확인/);
  // 갱신일 문장만 있던 경우
  assert.equal(fixReason("2024년 8월 기준 신고 금액이라 상담 시 확인이 필요해요.", cand, item), `${PRICE} 약 0.6km 거리예요. ${STALE}`);
});

test("'~해요'체 통일과 문장 나누기(숫자 속 마침표는 유지)", () => {
  assert.equal(toHaeyo("시세보다 낮은 편입니다. 거리입니다. 가깝습니다. 좋습니다. 확인이 필요합니다. 추천됩니다."),
    "시세보다 낮은 편이에요. 거리예요. 가까워요. 좋아요. 확인이 필요해요. 추천돼요.");
  assert.equal(toHaeyo("어렵습니다. 좁습니다. 있습니다. 했습니다."), "어려워요. 좁아요. 있어요. 했어요.");
  assert.deepEqual(splitSentences("약 0.6km 거리예요. 2026.07.12 이후 갱신됐어요. 상담하세요."),
    ["약 0.6km 거리예요.", "2026.07.12 이후 갱신됐어요.", "상담하세요."]);
});

test("요청 학원 수 읽기: '2곳', '두 곳', '3군데' (최대 5)", () => {
  assert.equal(parseRequestedCount("고양시 풍동 기준으로 수학 학원 2곳을 골라주세요"), 2);
  assert.equal(parseRequestedCount("두 곳 추천해줘"), 2);
  assert.equal(parseRequestedCount("3군데"), 3);
  assert.equal(parseRequestedCount("10곳"), 5);
  assert.equal(parseRequestedCount("가까운 곳으로"), null);
});

test("fixPlan: 실제 응답(2026-12-06)에 보정이 모두 적용되고 caution은 고정 문구", () => {
  const plan = {
    summary: "추천된 학원들은 지역 시세(보통 268000~347500원, 중간 300000원)와 비교하여 가격이 시세보다 낮은 편입니다.",
    recommendations: [{ academyId: 366380308, name: "일프로수학교습소", subject: "수학", course: "수학(중등)", monthlyFee: 200000,
      reason: `시세보다 낮은 편의 가격으로, 거리도 가까워 접근성이 좋습니다. ${STALE}` }],
    totalMonthlyFee: 200000, withinBudget: true, weeklySchedule: "주 2회 수업",
    tips: ["일프로수학교습소: 200,000원, 0.59km 거리"], caution: "상담 시 충분히 검토하세요.",
  };
  const stats = { n: 30, p25: 268000, median: 300000, p75: 347500, p25Text: "26.8만 원", medianText: "30만 원", p75Text: "34.8만 원" };
  const positionOf = (fee) => (fee < stats.p25 ? "시세보다 낮은 편" : fee > stats.p75 ? "시세보다 높은 편" : "시세 수준");
  const out = fixPlan(plan, new Map([[366380308, cand]]), positionOf, stats);
  assert.equal(out.weeklySchedule, NO_SCHEDULE_TEXT);
  // AI의 시세 문장(쉼표 없는 금액·모호한 묶음 표현)은 지우고 서버 문장으로
  assert.equal(out.summary, "지역 시세(교습비 공개 30곳 기준)는 보통 26.8만~34.8만 원, 중간 30만 원이에요. 일프로수학교습소는 수학(중등) 월 200,000원으로 시세보다 낮은 편이에요.");
  assert.equal(out.recommendations[0].reason, `${PRICE} 약 0.6km 거리예요. ${STALE}`);
  assert.equal(out.caution, CAUTION_TEXT);
});

test("시세 위치는 추천 과정 금액 기준 (2026-12-06 풍동 응답: 도담 300,000원 → 시세 수준)", () => {
  const p25 = 230000, p75 = 340000;
  const positionOf = (fee) => (fee < p25 ? "시세보다 낮은 편" : fee > p75 ? "시세보다 높은 편" : "시세 수준");
  const dodam = { ...candOf("2026-03-08"), pricePosition: "시세보다 낮은 편", distanceKm: 0.4 };
  const plan = { summary: "지역 시세는 보통 230,000원~340,000원이며, 중간값은 300,000원이랍니다.",
    recommendations: [{ academyId: 1, name: "도담사고력수학교습소", course: "중등수학", monthlyFee: 300000, reason: "가까워요." }], weeklySchedule: "", tips: [] };
  const out = fixPlan(plan, new Map([[1, dodam]]), positionOf);
  assert.equal(out.recommendations[0].reason, "중등수학 월 300,000원으로 시세 수준이에요. 가까워요. 약 0.4km 거리예요.");
  // 통계를 넘기지 않으면 지역 시세 줄은 없고, AI의 시세 문장은 지워진 뒤 학원별 문장만 남음
  assert.equal(out.summary, "도담사고력수학교습소는 중등수학 월 300,000원으로 시세 수준이에요.");
});

test("요약의 시세 문장은 서버가 만든다 (2026-12-06 풍동 실제 응답으로 확인)", () => {
  const stats = { n: 33, p25: 230000, median: 300000, p75: 340000, p25Text: "23만 원", medianText: "30만 원", p75Text: "34만 원" };
  const positionOf = (fee) => (fee < stats.p25 ? "시세보다 낮은 편" : fee > stats.p75 ? "시세보다 높은 편" : "시세 수준");
  const plan = {
    summary: "요청하신 2곳의 수학 학원 조합이 현재 예산인 500,000원에 적합해요. 하지만 선택된 학원들은 시세보다 낮은 편의 가격대를 가지고 있어요. 지역 시세는 보통 230,000원~340,000원이며, 중간값은 300,000원이랍니다.",
    recommendations: [
      { academyId: 1, name: "와이제이수학교습소", course: "중등수학", monthlyFee: 200000, reason: "" },
      { academyId: 2, name: "도담사고력수학교습소", course: "중등수학", monthlyFee: 300000, reason: "" },
    ], weeklySchedule: "", tips: [],
  };
  const byId = new Map([[1, candOf("2023-10-18", { distanceKm: 0.97 })], [2, candOf("2026-03-08", { distanceKm: 0.4 })]]);
  const out = fixPlan(plan, byId, positionOf, stats);
  assert.deepEqual(splitSentences(out.summary), [
    "요청하신 2곳의 수학 학원 조합이 현재 예산인 500,000원에 적합해요.",
    "지역 시세(교습비 공개 33곳 기준)는 보통 23만~34만 원, 중간 30만 원이에요.",
    "와이제이수학교습소는 중등수학 월 200,000원으로 시세보다 낮은 편이에요.",
    "도담사고력수학교습소는 중등수학 월 300,000원으로 시세 수준이에요.",
  ]);
  // 조사: 받침 있으면 '은'
  assert.match(fixPlan({ ...plan, recommendations: [{ academyId: 1, name: "대치M수학학원", course: "중등", monthlyFee: 250000, reason: "" }] }, byId, positionOf, stats).summary, /대치M수학학원은 중등 월 250,000원으로 시세 수준이에요\./);
});

test("지역 시세는 목록과 같은 '만 원' 표기 (21.0만 같은 소수점 0 없음)", () => {
  assert.equal(manText(198750), "19.9만 원");
  assert.equal(manText(341250), "34.1만 원");
  assert.equal(manText(209960), "21만 원");
  assert.equal(manText(300000), "30만 원");
});

test("비용 절감 팁: 한 줄 한 문장, 가격·거리 되풀이는 빼고, 없으면 기본 확인 사항 (2026-12-06 실제 응답)", () => {
  // 실제 응답의 팁: 가격·거리만 되풀이 → 모두 빠지고 기본 팁
  assert.deepEqual(fixTips(["호수3단지이해법수학교습소의 중등수학은 220,000원이에요. 가까운 거리에 위치해요.",
    "프라임수학교습소의 중등수학1A는 280,000원으로 접근성도 좋아요."]), DEFAULT_TIPS);
  // 두 문장 → 두 줄, 비용 관련 문장은 금액이 있어도 유지
  assert.deepEqual(fixTips(["두 곳 합계 500,000원이라 예산 안이에요. 교재비가 따로 있는지 상담 때 물어보세요."]),
    ["두 곳 합계 500,000원이라 예산 안이에요.", "교재비가 따로 있는지 상담 때 물어보세요."]);
  assert.equal(fixTips(["a 할인.", "b 할인.", "c 할인.", "d 할인."]).length, 3); // 최대 3개
});

test("요약의 '사용자가 요청한' → '요청하신'", () => {
  assert.equal(fixAddress("사용자가 요청한 중학생 수학 학원 2곳을 추천해요."), "요청하신 중학생 수학 학원 2곳을 추천해요.");
  assert.equal(fixAddress("사용자께서 요청하신 조건"), "요청하신 조건");
  const out = fixPlan({ summary: "사용자가 요청한 2곳을 추천해요.", recommendations: [], weeklySchedule: "", tips: [] }, new Map());
  assert.match(out.summary, /^요청하신 2곳을 추천해요\./);
});
