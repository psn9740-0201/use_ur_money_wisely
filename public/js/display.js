/* 화면 표시 규칙 (순수 함수) — app.js가 쓰고, test/display.test.js가 오프라인으로 검증한다.
   - 학원/교습소 구분 데이터(type = NEIS ACA_INSTI_SC_NM)는 그대로 두고 표시 방법만 정한다.
   - '교습비 있음' = 교습비 금액 항목을 1개 이상 읽어 낸 경우. THCC_OTHBC_YN(교습비 공개 여부)은 쓰지 않는다. */
(function (root) {
  "use strict";

  const ONLY_FEE_DEFAULT = false; // '교습비 확인 가능한 곳만 보기' 기본값: 끔
  const NEIS_HAKWON_URL = "https://hakwon.neis.go.kr";

  const hasFee = (a) => Array.isArray(a?.feeItems) && a.feeItems.length > 0;
  // 목록 정렬·구분용: 화면에 보이는 과정(학년 필터 적용된 items) 기준. items가 없으면 feeItems
  const hasFeeInView = (a) => (a?.items ?? a?.feeItems ?? []).length > 0;
  // 배지: 금액 항목이 있을 때만
  // 정규 과정 없이 방학·특강만 신고한 곳은 '가격 정보 있음' 대신 그대로 알려 준다
  const feeBadgeText = (a) => (a?.specialOnly ? "방학·특강 가격만 있음" : hasFee(a) ? "가격 정보 있음" : null);
  // 교습소만 '교습소 · 소규모' (학원은 표시 없음)
  const typeNote = (a) => (a?.type === "교습소" ? "교습소 · 소규모" : "");

  // 전화번호: null·빈 값·"null"/"undefined" 문자열·숫자 없는 값은 없음으로 (NEIS가 "null" 문자열을 보내는 경우가 있음)
  function cleanTel(v) {
    if (typeof v !== "string") return null;
    const t = v.trim();
    // "null" 같은 글자나 "000-0000-0000"처럼 0으로만 된 자리 채움 번호는 미등록으로 본다
    return !t || /^(null|undefined|none|-|없음)$/i.test(t) || !/\d/.test(t) || /^0+$/.test(t.replace(/\D/g, "")) ? null : t;
  }
  const NAVER_MAP_SEARCH = "https://map.naver.com/p/search/";
  // 전화번호가 없을 때 한 줄 안내 (네이버 지도 검색, 새 탭)
  const noTelHtml = (name) => `<p class="no-tel">전화번호 미등록 · <a href="${NAVER_MAP_SEARCH}${encodeURIComponent(String(name ?? ""))}" target="_blank" rel="noopener noreferrer">지도 앱에서 찾아보기</a></p>`;
  // 메타 첫 항목: 서비스 과목명(최대 2개) · 교습소 표시
  const subjectLabel = (a) => (Array.isArray(a?.subjects) && a.subjects.length ? a.subjects.slice(0, 2).join("·") : "과목 정보 없음");
  const metaLine = (a) => [subjectLabel(a), typeNote(a)].filter(Boolean).join(" · ");

  // 성인 전용: 대상 학년이 성인뿐이거나 교습과정에 '성인'(예: 어학(성인))이 있고 초·중·고 대상이 없는 곳
  // → 기본 목록·지도·통계에서 빼고, 학년 필터에서 '성인'을 골랐을 때만 보여 준다
  function isAdultOnly(a) {
    const grades = Array.isArray(a?.grades) ? a.grades : [];
    const adult = grades.includes("성인") || /성인/.test(String(a?.course ?? ""));
    return adult && !grades.some((g) => g === "초등" || g === "중등" || g === "고등");
  }
  const showAdult = (gradeSet) => Boolean(gradeSet && gradeSet.has && gradeSet.has("성인"));

  // 비교 화면 대표 가격: 정규 과정(특강·단기 제외) 금액의 중앙값 + 최저~최고·과정 수
  function repPrice(items) {
    const fees = (items ?? []).filter((f) => !f.special).map((f) => f.fee).sort((x, y) => x - y);
    if (!fees.length) return null;
    const m = fees.length >> 1;
    return { rep: fees.length % 2 ? fees[m] : Math.round((fees[m - 1] + fees[m]) / 2), lo: fees[0], hi: fees[fees.length - 1], n: fees.length };
  }
  // 비교 화면 안내 (노란 박스 하나, '~해요'체). 정보 갱신일이 1년 넘게 차이 나면 한 줄 추가
  function compareNotes(updatedDates) {
    const lines = [
      "같은 과목·비슷한 조건끼리 비교해 주세요.",
      "수업마다 가격이 달라, 학원 가격은 여러 수업 가격 중 가운데 가격이에요.",
      "수업 시간은 공개 데이터에 없어 상담 시 꼭 확인하세요.",
    ];
    const t = (updatedDates ?? []).filter(Boolean).map((d) => Date.parse(d)).filter(Number.isFinite);
    if (t.length > 1 && Math.max(...t) - Math.min(...t) > 365 * 864e5) lines.push("학원끼리 교육청 자료 날짜가 1년 넘게 차이 나요.");
    return lines;
  }

  // 최근 검색 보조 문구: 학원 수는 저장하지 않고 표시할 때마다 동 목록(data/dongs.json)·지역 목록에서 다시 계산
  function recentSub(r, { dongs = [], offices = [], landmarks = [] } = {}) {
    const n = (v) => Number(v).toLocaleString("ko-KR");
    if (r.type === "dong" || r.type === "landmark") {
      const l = r.type === "landmark" ? landmarks.find((x) => x.name === r.name) : null;
      const sigun = l?.sigun ?? r.sigun, dong = String(l ? l.name.split(" ").pop() : r.dong).replace(/\(.*\)/, "");
      const d = dongs.find((x) => x.sigun === sigun && x.dong === dong);
      const o = offices.find((x) => x.code === (r.atpt ?? l?.atpt ?? d?.atpt));
      return `${o ? o.name + " " : ""}${sigun}${d?.gu ? " " + d.gu : ""}${d ? ` · 학원 ${n(d.edu)}곳` : ""}`;
    }
    if (r.type === "region") {
      const o = offices.find((x) => x.code === r.atpt), rr = o?.regions.find((x) => x.sigun === r.sigun);
      return `${o ? o.name : ""}${rr ? ` · 학원 ${n(rr.edu)}곳` : ""}`;
    }
    if (r.type === "place") return r.sub ?? "";
    return String(r.sub ?? "").replace(/ · 학원 [\d,]+곳/, ""); // 학원 항목: 구·과목·교습비 유무 (저장된 수는 버림)
  }

  // 좌표를 아직 못 만든 학원 안내 (요약 배너 회색 줄). 일일 변환 한도에 걸렸으면 내일 이어서 한다는 말을 덧붙인다
  function geoPendingText(geocode) {
    const n = Number(geocode?.pending) || 0;
    if (!n) return "";
    const limited = geocode?.job?.state === "limited";
    return `위치 정보를 준비 중인 학원 ${n.toLocaleString("ko-KR")}곳이 있어요${limited ? " · 오늘 변환 한도에 도달해 내일 이어서 준비해요" : ""}`;
  }

  // 크기 조절 범위 (드래그 중 매 프레임 적용). null은 '기본 크기'
  // 오른쪽 패널: 너비 340~760px(지도는 최소 360px 남김), 높이는 화면(stage) 높이의 50%~100%
  function clampPanel({ w = null, h = null } = {}, { stageW, stageH }) {
    const maxW = Math.max(340, Math.min(760, stageW - 360));
    const minH = Math.min(stageH, Math.max(360, Math.round(stageH * 0.5)));
    return {
      w: w == null ? null : Math.round(Math.min(maxW, Math.max(340, w))),
      h: h == null ? null : Math.round(Math.min(stageH, Math.max(minH, h))),
    };
  }
  // 상세 '월 교습비' 박스: 너비 200px~칸 너비, 높이 내용 높이~360px (내용이 더 길면 내용 높이)
  function clampHero({ w = null, h = null } = {}, { maxW, minH }) {
    const minW = Math.min(200, maxW), maxH = Math.max(minH, 360);
    return {
      w: w == null ? null : Math.round(Math.min(maxW, Math.max(minW, w))),
      h: h == null ? null : Math.round(Math.min(maxH, Math.max(minH, h))),
    };
  }

  // ── 사용자에게 보이는 오류 문구 ──
  // 개발자용 안내(npm·localhost·NCP 콘솔)나 영어 오류 원문(Failed to fetch 등)·HTTP 코드는 화면에 보이지 않게 한다
  const USER_MSG = {
    geoNotice: "현 위치는 내 동네 학원을 찾는 데만 쓰고 저장하지 않아요. 브라우저가 위치 권한을 물으면 허용해 주세요.",
    geoDenied: "위치 권한이 꺼져 있어 지금 기준 위치를 그대로 둘게요. 지역 이름으로 검색하거나, 주소창 왼쪽 아이콘에서 위치 권한을 켜 주세요.",
    geoUnsupported: "이 브라우저에서는 현재 위치를 쓸 수 없어요. 지역 이름으로 검색해 주세요.",
    geoAuto: "현 위치의 지역을 찾고 있어요…",
    geoOutside: "현 위치가 대한민국 밖이라 지역을 찾을 수 없어요. 지역 이름으로 검색해 주세요.",
    geoAutoDenied: "위치 권한을 허용하지 않아 지금 보이는 지역을 그대로 둘게요. 지역 이름으로 검색하거나, 주소창 왼쪽 아이콘에서 위치 권한을 켜면 현 위치로 볼 수 있어요.",
    geoNoRegion: "지금은 현 위치의 지역을 찾지 못했어요. 지역 이름으로 검색해 주세요.",
    geoAutoFail: "지금은 현 위치의 지역을 찾지 못했어요. 검색창의 '현재 위치로 찾기'로 다시 시도하거나 지역 이름으로 검색해 주세요.",
    network: "서버에 연결하지 못했어요. 인터넷 연결을 확인하고 잠시 후 다시 시도해 주세요.",
    data: "학원 정보를 잠시 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
    map: "지도를 잠시 불러올 수 없어요. 목록에서 학원을 확인해 주세요.",
    catalog: "지역 목록을 불러오지 못했어요. 지금은 기본 지역(고양시)만 볼 수 있어요.",
    plan: "AI 플랜을 잠시 만들 수 없어요. 잠시 후 다시 시도해 주세요.",
    timeout: "학원 정보를 불러오는 데 시간이 오래 걸려요. 잠시 후 다시 시도해 주세요.",
    planTimeout: "AI 플랜을 만드는 데 시간이 오래 걸려요. 잠시 후 다시 시도해 주세요.",
    planCanceled: "플랜 만들기를 취소했어요.",
    offline: "인터넷 연결이 끊겼어요. 연결을 확인해 주세요.",
    online: "인터넷에 다시 연결됐어요.",
    placeRetry: "지도 검색을 하지 못했어요. 인터넷 연결을 확인하고 다시 Enter를 눌러 주세요.",
  };
  // 화면 쪽 제한 시간 (서버는 NEIS 재시도로 최대 약 45초, OpenAI는 최대 120초까지 걸릴 수 있음)
  const TIMEOUTS = { data: 30_000, plan: 45_000, locate: 10_000 };
  // 제한 시간이 있는 fetch: 시간이 지나면 name이 'TimeoutError'인 오류, 바깥 signal로 취소하면 AbortError
  function timeoutFetch(url, { signal, timeoutMs, fetchImpl, ...opts } = {}) {
    const doFetch = fetchImpl ?? fetch;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const onAbort = () => ctrl.abort();
    if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener("abort", onAbort, { once: true }); }
    return Promise.resolve(doFetch(url, { ...opts, signal: ctrl.signal }))
      .catch((err) => { if (timedOut) { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; } throw err; })
      .finally(() => { clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); });
  }
  // 장소 검색 응답 분류: ok·none은 결과를 기억, retry(연결 끊김·서버 오류·한도)는 기억하지 않아 다시 시도할 수 있게
  function placeOutcome({ ok, body, error }) {
    if (error || !ok) return "retry";
    if (body?.status === "ok") return "ok";
    if (body?.status === "none" || body?.status === "disabled") return "none";
    return "retry";
  }
  // 비교함·관심 학원: 현재 지역 데이터에 있는 것 / 없는 것(다른 지역)
  function splitByPresence(ids, has) {
    const present = [], missing = [];
    for (const id of ids) (has(id) ? present : missing).push(id);
    return { present, missing };
  }
  const otherRegionFavText = (names) => {
    const n = names.length;
    if (!n) return "";
    const shown = names.slice(0, 2).join(", ") + (n > 2 ? ` 외 ${n - 2}곳` : "");
    return `다른 지역 관심 학원 ${n}곳(${shown})은 그 지역을 열면 볼 수 있어요. 마이페이지에서 전체 목록을 확인할 수 있어요.`;
  };
  // 출처 (목록 아래 항상 표시)
  const SOURCE_TEXT = "자료: 교육부·한국교육학술정보원 NEIS 학원교습소정보, 경기데이터드림(경기도) · 지도·위치: NAVER 지도·Geocoding · 가격은 학원이 교육청에 알린 금액이라 실제와 다를 수 있어요.";
  const DEV_TEXT_RE = /npm|localhost|https?:\/\/|NCP|콘솔|클라이언트 ID|Web 서비스 URL|HTTP\s*\d|Failed to fetch|NetworkError|TypeError|Error:|\bat\s+\S+\s+\(|\bstack\b|[A-Za-z]{4,}\s+[A-Za-z]{4,}/;
  // 서버가 보낸 한국어 안내는 그대로, 개발자용·영어 문구거나 비어 있으면 대체 문구
  const safeMessage = (text, fallback = USER_MSG.data) => {
    const t = String(text ?? "").trim();
    return !t || DEV_TEXT_RE.test(t) || !/[가-힣]/.test(t) ? fallback : t;
  };
  // 네트워크 오류(fetch 실패) 여부
  const isNetworkError = (err) => err instanceof TypeError || /Failed to fetch|NetworkError|Load failed/i.test(String(err?.message ?? ""));
  // 지역 목록을 못 불러와도 교육청 코드(J10) 대신 시도 이름을 쓰도록
  const OFFICE_NAMES = { B10: "서울", C10: "부산", D10: "대구", E10: "인천", F10: "광주", G10: "대전", H10: "울산", I10: "세종", J10: "경기",
    K10: "강원", M10: "충북", N10: "충남", P10: "전북", Q10: "전남", R10: "경북", S10: "경남", T10: "제주" };

  const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // 교습비 없는 곳 상세 안내 (한 줄씩)
  function noFeeDetailHtml() {
    return `<p class="nofee-line">교습비가 공개 데이터에 없어요.</p>`
      + `<p class="nofee-line"><a href="${NEIS_HAKWON_URL}" target="_blank" rel="noopener noreferrer">NEIS 학원 정보조회에서 확인하기</a></p>`;
  }

  // 정렬: 교습비 있는 곳 먼저. 거리순이면 그 안에서 거리순,
  // '낮은 순/높은 순'이면 교습비 있는 곳만 대표 가격 순서(대표 가격이 없는 특강만 신고는 그 뒤), 없는 곳은 맨 뒤 거리순.
  // 각 묶음 안에서는 위치 확인된 곳 → 위치 정보 없는 곳.
  function sortAcademies(list, sort) {
    const dist = (x, y) => (x.distance ?? Infinity) - (y.distance ?? Infinity);
    const price = sort === "monthlyDesc"
      ? (x, y) => (y.fee ?? -Infinity) - (x.fee ?? -Infinity) || dist(x, y)
      : (x, y) => (x.fee ?? Infinity) - (y.fee ?? Infinity) || dist(x, y);
    const byLoc = (arr, cmp) => [...arr.filter((a) => a.lat != null).sort(cmp), ...arr.filter((a) => a.lat == null).sort(cmp)];
    const withFee = list.filter(hasFeeInView), without = list.filter((a) => !hasFeeInView(a));
    const isPrice = sort === "monthly" || sort === "monthlyDesc";
    return [...byLoc(withFee, isPrice ? price : dist), ...byLoc(without, dist)];
  }

  // 요약 배너 3줄
  function bannerLines({ region, subjectLabel = "", total, withFee, stale }) {
    const lines = [
      // 시군구 전체 숫자임을 앞에 밝힌다 (목록 위 시세 줄은 '반경 안' 숫자)
      `${region} 전체에서${subjectLabel ? " " + subjectLabel : ""} 학원·교습소 ${total.toLocaleString("ko-KR")}곳 중 ${withFee.toLocaleString("ko-KR")}곳의 가격이 공개돼 있어요`,
      "규모가 큰 학원은 가격이 공개 자료에 없는 경우가 많아요",
    ];
    if (withFee) lines.push(`가격이 공개된 ${withFee.toLocaleString("ko-KR")}곳 중 ${stale.toLocaleString("ko-KR")}곳은 1년 넘게 바뀌지 않은 자료예요`);
    return lines;
  }

  // 목록 상단 시세 문구 앞에 표본 수
  const statsWithBasis = (stats) => (stats.n >= 10 ? `가격 공개 ${stats.n.toLocaleString("ko-KR")}곳 기준 · ${stats.text}` : stats.text);
  // 목록 제목: 지금 보는 범위 ("반경 2km 안 학원" / "고양시 전체 학원") — 배너(시군구 전체)와 구분
  const scopeTitle = ({ view, scope, radiusText, sigun }) => (view === "favorites" ? "관심 학원" : scope === "area" ? `${sigun} 전체 학원` : `반경 ${radiusText} 안 학원`);
  // '보통'이 무엇인지 (마우스를 올리거나 길게 누르면)
  const STATS_TIP = "가격 순으로 줄 세웠을 때 가운데 절반(25~75%)이 내는 가격이 '보통', 딱 가운데 학원의 가격이 '가운데 가격'이에요.";
  // 학원 이름처럼 보이는 검색어 (지역 검색이 아니라 학원 이름 검색으로 안내)
  const looksLikeAcademyName = (q) => /(학원|교습소|공부방|아카데미|어학원)/.test(String(q ?? "")) && !/(동|읍|면|구|시|군)$/.test(String(q ?? "").trim());
  const academyNotHereText = (q, area) => `'${q}'은(는) 지금 보고 있는 ${area}에 없어요. 학원 이름은 보고 있는 지역 안에서만 찾을 수 있어요. 학원이 있는 동네를 먼저 검색해 주세요.`;
  // 처음 방문 안내 (검색 → 과목 → 가격)
  const WELCOME_STEPS = [
    ["동네 찾기", "위 검색창에 동네 이름(예: 마두동)이나 학원 이름을 입력해요"],
    ["과목 고르기", "'과목' 단추를 눌러 영어·수학 등을 골라요"],
    ["가격 보기", "아래 목록에서 학원별 가격과 동네 '보통 가격'을 봐요"],
  ];
  const WELCOME_NOTE = "교습소는 개인이 운영하는 작은 공부방이에요. 가격은 학원이 교육청에 알린 금액이라 실제와 다를 수 있어요.";

  // 주소로 위치를 찾지 못한 학원 (배너 한 줄)
  const geoFailedText = (n) => (n > 0 ? `주소로 위치를 찾지 못한 학원 ${n.toLocaleString("ko-KR")}곳은 지도에는 없고 목록에만 있어요` : "");
  // ⓘ 데이터 패널 숫자: 첫 화면 배너와 같은 기준(성인 전용은 '성인' 학년을 고를 때만 포함)
  function dataCountText({ total, withFee, withLoc, adultHidden = 0 }) {
    const f = (n) => n.toLocaleString("ko-KR");
    let t = `NEIS 교과 학원 ${f(total)}곳 중 교습비 확인 ${f(withFee)}곳 · 위치 확인 ${f(withLoc)}곳`;
    if (total > withLoc) t += ` (위치 정보 없음 ${f(total - withLoc)}곳은 지도에 표시하지 않고 목록 뒤쪽에 표시)`;
    if (adultHidden > 0) t += ` · 성인 전용 ${f(adultHidden)}곳은 학년에서 '성인'을 고르면 보여요`;
    return t;
  }
  // 브라우저에 저장하는 항목 (마이페이지 '저장한 정보 지우기')
  const STORAGE_KEYS = { favorites: "hb.favorites.v1", compare: "hb.compare.v1", recent: "hb.recent.v1", layout: "hb.layout.v1", welcome: "hb.welcome.v1", favTip: "hb.favtip.v1", lastArea: "hb.lastArea.v1" };

  // ── 기록 저장 안내 (2026-12-06 헤드리스 크롬 확인 결과에 맞춤) ──
  // 남음: 다른 탭 갔다 오기·새로고침·탭 닫고 다시 열기·브라우저 종료 후 다시 열기
  // 안 보임: 시크릿 창·다른 브라우저(프로필)·사이트 데이터 삭제 후
  const STORAGE_NOTE_LINES = [
    "로그인 없이 쓰는 서비스라 기록(관심 학원·비교함·최근 검색)은 지금 쓰는 브라우저에만 저장돼요.",
    "같은 브라우저로 다시 오면 새로고침하거나 브라우저를 껐다 켜도 그대로 있어요.",
    "다른 기기·다른 브라우저·시크릿 창에서는 보이지 않고, 시크릿 창에서 저장한 기록은 창을 닫으면 사라져요.",
    "브라우저의 방문 기록·사이트 데이터를 지우면 함께 지워지고, 일부 브라우저는 오랫동안 방문하지 않은 사이트의 기록을 지울 수 있어요.",
    "관심 학원은 아래 '내보내기'로 파일에 저장해 두면 다른 기기에서 '가져오기'로 옮길 수 있어요.",
  ];
  const STORAGE_NOTE_SHORT = "기록은 이 브라우저에만 저장돼요";
  const FAV_FIRST_TIP = "관심 학원은 이 브라우저에만 저장돼요. 다른 기기에서 보려면 마이페이지에서 내보내기를 해 주세요.";
  // 처음 찜했을 때만 알림 (이미 봤거나 해제할 때는 보통 알림)
  const showFavFirstTip = (seen, added) => Boolean(added && !seen);

  // ── 관심 학원 내보내기·가져오기 (파일) ──
  const FAV_FILE_TYPE = "hakwon-bee-favorites";
  const FAV_FILE_MAX = 500; // 한 파일에 담을 수 있는 최대 학원 수
  const cleanFav = (f) => {
    const id = Number(f?.id);
    const name = typeof f?.name === "string" ? f.name.trim() : "";
    if (!Number.isSafeInteger(id) || id <= 0 || !name || name.length > 100) return null;
    const address = typeof f?.address === "string" ? f.address.trim().slice(0, 200) : "";
    return { id, name, address };
  };
  // CSV 내보내기: 엑셀에서 바로 열리도록 UTF-8 BOM + 머리글(학원ID,학원명,주소)
  const FAV_CSV_HEADER = ["학원ID", "학원명", "주소"];
  // 칸 하나: 쉼표·따옴표·줄바꿈이 있으면 따옴표로 감싸고, =·+·-·@로 시작하면 엑셀 수식으로 실행되지 않게 앞에 ' 를 붙임
  const csvCell = (v) => {
    let t = String(v ?? "");
    if (/^[=+\-@]/.test(t)) t = "'" + t;
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  function exportFavoritesCsv(list) {
    const rows = (list ?? []).map(cleanFav).filter(Boolean).map((f) => [f.id, f.name, f.address].map(csvCell).join(","));
    return "\uFEFF" + [FAV_CSV_HEADER.join(","), ...rows].join("\r\n") + "\r\n";
  }
  // CSV 읽기 (따옴표 안의 쉼표·줄바꿈·"" 처리)
  function parseCsv(text) {
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim() !== ""));
  }
  const unguard = (t) => (/^'[=+\-@]/.test(t) ? t.slice(1) : t); // 내보낼 때 붙인 ' 떼기
  // 파일 내용 → 관심 학원 목록. CSV(학원 Bee 머리글)와 예전 JSON 파일 모두 읽음
  // 형식이 다르거나 담긴 학원이 하나도 올바르지 않으면 null
  function parseFavoritesFile(text) {
    const t = String(text ?? "").replace(/^\uFEFF/, "");
    let raw;
    if (t.trimStart().startsWith("{")) { // 예전 형식(.json)
      let j;
      try { j = JSON.parse(t); } catch { return null; }
      if (!j || typeof j !== "object" || j.type !== FAV_FILE_TYPE || !Array.isArray(j.favorites)) return null;
      raw = j.favorites;
    } else {
      const rows = parseCsv(t);
      if (!rows.length || rows[0].map((h) => h.trim()).join(",") !== FAV_CSV_HEADER.join(",")) return null;
      raw = rows.slice(1).map(([id, name, address]) => ({ id: Number(String(id ?? "").trim()), name: unguard(String(name ?? "").trim()), address: unguard(String(address ?? "").trim()) }));
    }
    if (raw.length > FAV_FILE_MAX) return null;
    const list = raw.map(cleanFav).filter(Boolean);
    return list.length || raw.length === 0 ? list : null;
  }
  // 기존 목록과 합치기: 같은 학원(id)은 한 번만, 기존 항목 우선
  function mergeFavorites(existing, incoming) {
    const out = new Map((existing ?? []).map((f) => [f.id, f]));
    let added = 0;
    for (const f of incoming ?? []) if (!out.has(f.id)) { out.set(f.id, f); added++; }
    return { list: [...out.values()], added };
  }
  const favFileName = (now = new Date()) => `학원Bee-관심학원-${new Date(now).toISOString().slice(0, 10).replaceAll("-", "")}.csv`;
  // ── 키보드 접근성 ──
  // 포커스를 받을 수 있는 요소 (숨김·비활성 제외는 화면 쪽에서 한 번 더 거름)
  const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  // 모달 안에 Tab 가두기: 옮겨야 할 위치(index), 브라우저 기본 이동이면 -1
  // cur: 지금 포커스 위치(모달 밖이면 -1), count: 모달 안 포커스 가능 요소 수, shift: Shift+Tab
  function trapIndex(cur, count, shift) {
    if (!count) return -1;
    if (cur < 0) return shift ? count - 1 : 0;
    if (!shift && cur === count - 1) return 0;
    if (shift && cur === 0) return count - 1;
    return -1;
  }
  // 교습비 슬라이더를 화면 읽기 프로그램이 단위와 함께 읽도록
  const feeValueText = (v, unlimited) => (v >= unlimited ? "제한 없음" : `${v}만 원`);
  // 카드 버튼 이름에 학원명 포함
  const cmpBtnLabel = (name, on) => `${name} ${on ? "비교함에서 빼기" : "비교함에 담기"}`;
  const favBtnLabel = (name, on) => `${name} 관심 학원 ${on ? "해제" : "등록"}`;
  // '만' 단위 표기: 198,750 → "19.9만", 209,960 → "21만" (반올림 뒤 소수점 0은 떼어 "21.0만"이 나오지 않게)
  const manText = (n) => { const r = Math.round(Number(n) / 1000) / 10; return `${Number.isInteger(r) ? r : r.toFixed(1)}만`; };
  // AI 플랜 질문에서 과목 하나 찾기 (과목 필터가 '전체'일 때 시세·후보를 그 과목 기준으로). 0개나 2개 이상이면 null
  function subjectFromNote(note, subjects) {
    const t = String(note ?? "");
    const hits = (subjects ?? []).filter((s) => (s === "국어" ? t.replace(/외국어|중국어/g, "") : t).includes(s));
    return hits.length === 1 ? hits[0] : null;
  }
  // 주소("경기도 성남시 분당구 …")로 지역 목록의 시도교육청·시군구 찾기 (지오코딩 없이)
  function regionFromAddress(address, offices) {
    const toks = String(address ?? "").trim().split(/\s+/);
    const o = (offices ?? []).find((x) => x.fullName === toks[0] || x.name === toks[0]);
    if (!o || !toks[1]) return null;
    const r = o.regions.find((x) => { const base = x.sigun.replace(/\(.*\)/, ""); return toks[1] === base || toks[1].startsWith(base); });
    return r ? { atpt: o.code, sigun: r.sigun } : null;
  }
  // 지금 지역에 없는 관심 학원을 지역별로 묶기 → [{ atpt, sigun, count }] (많은 순)
  function favRegions(favs, has, offices) {
    const m = new Map();
    for (const f of favs ?? []) {
      if (has(f.id)) continue;
      const r = regionFromAddress(f.address, offices);
      if (!r) continue;
      const k = `${r.atpt}|${r.sigun}`;
      m.set(k, { ...r, count: (m.get(k)?.count ?? 0) + 1 });
    }
    return [...m.values()].sort((a, b) => b.count - a.count);
  }
  root.Display = { regionFromAddress, favRegions, STORAGE_NOTE_LINES, STORAGE_NOTE_SHORT, FAV_FIRST_TIP, showFavFirstTip, FAV_FILE_TYPE, FAV_CSV_HEADER, exportFavoritesCsv, parseFavoritesFile, mergeFavorites, favFileName, scopeTitle, STATS_TIP, looksLikeAcademyName, academyNotHereText, WELCOME_STEPS, WELCOME_NOTE, manText, subjectFromNote, FOCUSABLE_SEL, trapIndex, feeValueText, cmpBtnLabel, favBtnLabel, geoFailedText, dataCountText, STORAGE_KEYS, TIMEOUTS, timeoutFetch, placeOutcome, splitByPresence, otherRegionFavText, SOURCE_TEXT, USER_MSG, safeMessage, isNetworkError, OFFICE_NAMES, clampPanel, clampHero, geoPendingText, recentSub, isAdultOnly, showAdult, repPrice, compareNotes, cleanTel, noTelHtml, subjectLabel, metaLine, ONLY_FEE_DEFAULT, NEIS_HAKWON_URL, hasFee, hasFeeInView, feeBadgeText, typeNote, noFeeDetailHtml, sortAcademies, bannerLines, statsWithBasis, escHtml };
})(typeof window !== "undefined" ? window : globalThis);
