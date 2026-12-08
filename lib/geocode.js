// NAVER Geocoding (서버 전용 모듈) — 좌표가 없는 NEIS 학원의 도로명주소를 위도·경도로 보완
//
// 원칙
// - NEIS 원본 주소(FA_RDNMA, 도로명주소)만 사용한다. 좌표가 이미 있는 학원(경기데이터드림)은 요청하지 않는다.
// - 결과의 도로명·건물번호·시군구가 요청 주소와 일치할 때만 채택한다. 애매하면 좌표를 넣지 않는다(임의 지정 금지).
//   예외: 정확히 일치하는 결과가 없을 때, 같은 도로·같은 쪽(홀짝 동일)에서 본번 차이가 NEAR_NUM_DIFF 이내이고
//   부번이 없는 결과는 '인접 건물'로 채택한다 (저장 시 approx 표시).
// - 성공·실패 결과를 서버 파일(data/geocode-cache.json)에 영구 저장한다. 같은 주소는 다시 호출하지 않는다.
//   (실패는 FAIL_RETRY_DAYS 뒤에만 다시 시도, 네트워크 오류는 저장하지 않음)
// - 호출 속도(초당 MAX_QPS)와 일일 호출 상한(dailyLimit)을 지킨다.
// - 인증 정보는 요청 헤더에만 쓰고 결과·오류·로그에 남기지 않는다.
import fs from "node:fs";
import path from "node:path";

const AUTH_COOLDOWN_MS = 10 * 60_000; // 인증 실패 뒤 다시 시도하기까지 (키를 고치고 다시 배포하면 새 서버라 바로 재시도)
const GEOCODE_URL = "https://maps.apigw.ntruss.com/map-geocode/v2/geocode";
const REVERSE_URL = "https://maps.apigw.ntruss.com/map-reversegeocode/v2/gc";
const REVERSE_CACHE_MAX = 2000;         // 위치 → 시군구 결과는 메모리에만 (파일에 쓰지 않음: 사용자 위치를 남기지 않기 위해)
const MAX_CONCURRENCY = 4;
const MIN_INTERVAL_MS = 120;            // 요청 시작 간격 ≥ 120ms → 초당 약 8건 이하
const TIMEOUT_MS = 10_000;
const FAIL_RETRY_DAYS = 30;
const SAVE_DEBOUNCE_MS = 1_000;
const NEAR_NUM_DIFF = 2;                // 인접 건물로 인정하는 본번 차이 (예: 519 ↔ 517)

// ── 주소 정규화 · 해석 ──
const ROAD_RE = /([가-힣A-Za-z0-9·.]+(?:로|길))\s*(\d+(?:-\d+)?)(?![\d-])/g;
// 공백 정리 + 도로명의 '숫자 번길/길' 사이 공백 제거 ("권선로 908번길 51" → "권선로908번길 51")
const collapse = (addr) => String(addr ?? "").replace(/\s+/g, " ").trim()
  .replace(/([가-힣]로) ?(\d+) ?(번길|길)(?=[ ,\d]|$)/g, "$1$2$3");
// 캐시 키: 도로명 + 건물번호까지만 사용 (", 202호" "2층" 같은 상세주소가 달라도 같은 건물은 한 번만 호출)
export function addressKey(addr) {
  const s = collapse(addr);
  const m = [...s.matchAll(ROAD_RE)].pop();
  return m ? s.slice(0, m.index + m[0].length).replace(/\s*,\s*$/, "") : s;
}

// "경기도 고양시 일산동구 일산로 243" → { road: "일산로", num: "243", gu: ["고양시", "일산동구"] }
export function parseRoadAddress(addr) {
  const s = collapse(addr);
  const m = [...s.matchAll(ROAD_RE)].pop();
  if (!m) return null;
  const gu = s.slice(0, m.index).split(" ").filter((t) => /(시|군|구)$/.test(t) && !/(특별시|광역시|특별자치시)$/.test(t));
  return { road: m[1], num: m[2], gu };
}

// 시도 이름 약칭: 서울특별시→서울, 강원도·강원특별자치도→강원, 전라북도·전북특별자치도→전북
function sidoOf(addr) {
  const t = collapse(addr).split(" ")[0] ?? "";
  const m = t.match(/^(충청|전라|경상)(남|북)도$/);
  return m ? m[1][0] + m[2] : t.slice(0, 2);
}

// 응답 주소가 요청 주소와 같은 건물인지 판정 (시도 · 시군구 · 도로명 · 건물번호)
export function isSameBuilding(query, candidateRoadAddress) {
  const q = parseRoadAddress(query);
  const c = parseRoadAddress(candidateRoadAddress);
  if (!q || !c) return false;
  if (q.road !== c.road || q.num !== c.num) return false;
  if (sidoOf(query) !== sidoOf(candidateRoadAddress)) return false;
  // 시군구가 적혀 있으면 하나라도 일치해야 함 (같은 도로명이 다른 시군구에 있는 경우 방지)
  return q.gu.length === 0 || q.gu.some((g) => candidateRoadAddress.includes(g));
}

// 정확히 같은 건물은 아니지만 같은 도로·같은 쪽의 바로 옆 건물인지 (본번 차이 ≤ NEAR_NUM_DIFF, 홀짝 동일, 부번 없음)
export function isNearbyBuilding(query, candidateRoadAddress) {
  const q = parseRoadAddress(query);
  const c = parseRoadAddress(candidateRoadAddress);
  if (!q || !c || q.road !== c.road) return false;
  if (!/^\d+$/.test(q.num) || !/^\d+$/.test(c.num)) return false;
  const diff = Math.abs(Number(q.num) - Number(c.num));
  if (diff === 0 || diff > NEAR_NUM_DIFF || diff % 2 !== 0) return false;
  if (sidoOf(query) !== sidoOf(candidateRoadAddress)) return false;
  return q.gu.length === 0 || q.gu.some((g) => candidateRoadAddress.includes(g));
}

// ── 속도 제한: 동시 요청 수 + 요청 시작 간격 ──
function createRateLimiter(max, minIntervalMs) {
  let active = 0, last = 0;
  const queue = [];
  const pump = () => {
    if (active >= max || !queue.length) return;
    const wait = Math.max(0, last + minIntervalMs - Date.now());
    if (wait > 0) { setTimeout(pump, wait); return; }
    last = Date.now();
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; pump(); });
    pump();
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); });
}

export class GeocodeLimitError extends Error {
  constructor(message) { super(message); this.name = "GeocodeLimitError"; this.code = "DAILY_LIMIT"; }
}

/**
 * @param {{ clientId: string, clientSecret: string, cachePath: string, dailyLimit?: number,
 *           fetchImpl?: typeof fetch, now?: () => number, minIntervalMs?: number }} opts
 */
export function createGeocoder({ clientId, clientSecret, cachePath, dailyLimit = 5000, reverseDailyLimit = 300, fetchImpl = fetch, now = Date.now, minIntervalMs = MIN_INTERVAL_MS }) {
  const enabled = Boolean(clientId && clientSecret);
  let store = { version: 1, entries: {}, usage: {}, usageReverse: {} };
  try {
    const loaded = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (loaded?.entries) {
      // 키 규칙이 바뀌어도 기존 결과를 버리지 않도록 현재 규칙으로 다시 맞춘다 (성공 결과 우선)
      const entries = {};
      for (const [k, v] of Object.entries(loaded.entries)) {
        const nk = addressKey(k);
        if (!entries[nk] || (entries[nk].s !== "ok" && v.s === "ok")) entries[nk] = v;
      }
      store = { version: 1, entries, usage: loaded.usage ?? {}, usageReverse: loaded.usageReverse ?? {} };
    }
  } catch { /* 처음 실행: 빈 캐시 */ }

  let saveTimer = null;
  const saveNow = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store));
      fs.renameSync(tmp, cachePath); // 원자적 교체 (쓰는 도중 꺼져도 기존 파일 보존)
    } catch (err) {
      // 읽기 전용 폴더(서버리스 등): 캐시는 메모리에서 계속 쓰고, 서버는 멈추지 않는다 (경고는 한 번만)
      if (!saveWarned) { saveWarned = true; console.warn(`⚠ 지오코딩 캐시를 파일에 저장하지 못했어요(${err.code ?? err.message}). 메모리에만 보관해요.`); }
    }
  };
  let saveWarned = false;
  const scheduleSave = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, SAVE_DEBOUNCE_MS); };

  // 하루 기준은 한국 시간 자정 (UTC로 세면 오전 9시에 초기화되어 '내일 이어서' 안내와 어긋남)
  const today = () => new Date(now() + 9 * 3600e3).toISOString().slice(0, 10);
  const usedToday = () => store.usage[today()] ?? 0;
  // 현 위치 찾기(Reverse Geocoding)는 하루 몫을 따로 센다 — 학원 주소 변환이 상한을 다 써도 현 위치는 동작하게
  const usedTodayReverse = () => store.usageReverse[today()] ?? 0;
  const limit = createRateLimiter(MAX_CONCURRENCY, minIntervalMs);
  const inflight = new Map();

  // 캐시만 조회 (API 호출 없음). 성공이면 { lat, lng }, 아니면 null
  function lookup(address) {
    const e = store.entries[addressKey(address)];
    return e?.s === "ok" ? { lat: e.lat, lng: e.lng } : null;
  }
  // 호출이 필요한 주소인지 (캐시에 없거나, 실패 후 재시도 기간이 지난 경우)
  function needsLookup(address) {
    const key = addressKey(address);
    if (!key) return false;
    const e = store.entries[key];
    if (!e) return true;
    if (e.s === "ok") return false;
    return now() - Date.parse(e.t) > FAIL_RETRY_DAYS * 864e5;
  }

  // 인증 실패(401·403) 뒤에는 키가 바뀔 때까지 성공할 수 없으므로, 일정 시간 NAVER를 부르지 않는다
  // (대기 중이던 주소들이 줄줄이 401을 받으며 하루 상한을 써 버리지 않게)
  // Geocoding과 Reverse Geocoding은 콘솔에서 따로 켜는 API라, 한쪽이 막혀도 다른 쪽은 막지 않도록 따로 센다
  const auth = { geocode: { until: 0, error: null }, reverse: { until: 0, error: null } };
  async function callApi(key, kind = "geocode") {
    const a = auth[kind];
    const label = kind === "reverse" ? "Reverse Geocoding" : "Geocoding";
    if (now() < a.until) throw a.error; // 호출·사용량 계산 없이 바로 실패
    if (kind === "reverse") {
      if (usedTodayReverse() >= reverseDailyLimit) throw new GeocodeLimitError(`일일 Reverse Geocoding 호출 상한(${reverseDailyLimit}건)에 도달했어요.`);
      store.usageReverse[today()] = usedTodayReverse() + 1;
    } else {
      if (usedToday() >= dailyLimit) throw new GeocodeLimitError(`일일 Geocoding 호출 상한(${dailyLimit}건)에 도달했어요.`);
      store.usage[today()] = usedToday() + 1; // 시도 자체를 사용량으로 계산 (재시도 포함)
    }
    scheduleSave();
    const url = kind === "reverse" ? `${REVERSE_URL}?coords=${key}&orders=admcode&output=json` : `${GEOCODE_URL}?query=${encodeURIComponent(key)}`;
    const res = await fetchImpl(url, {
      headers: { "x-ncp-apigw-api-key-id": clientId, "x-ncp-apigw-api-key": clientSecret, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 429) throw Object.assign(new Error(`${label} 호출 속도 제한(429)`), { retryable: true });
    if (res.status >= 500) throw Object.assign(new Error(`${label} 서버 오류(HTTP ${res.status})`), { retryable: true });
    if (res.status === 401 || res.status === 403) {
      const hint = kind === "reverse" ? "NAVER Cloud 콘솔의 Maps 애플리케이션에서 Reverse Geocoding이 켜져 있는지" : "NAVER_MAPS_CLIENT_ID·SECRET을";
      a.error = Object.assign(new Error(`${label} 인증 실패(HTTP ${res.status}) — ${hint} 확인해 주세요`), { auth: true });
      a.until = now() + AUTH_COOLDOWN_MS;
      console.warn(`⚠ ${a.error.message}. ${AUTH_COOLDOWN_MS / 60000}분 동안 NAVER ${label}을 부르지 않아요.`);
      throw a.error;
    }
    if (!res.ok) throw new Error(`${label} 요청 실패(HTTP ${res.status})`);
    return res.json();
  }

  /**
   * 주소 1건 변환. 결과: { status: "ok", lat, lng, matched } | { status: "fail", reason } | { status: "skipped", reason }
   * 캐시 적중이면 API를 호출하지 않는다. 같은 주소 동시 요청은 하나로 합친다.
   */
  async function geocode(address) {
    const key = addressKey(address);
    if (!key) return { status: "fail", reason: "no_address" };
    const cached = store.entries[key];
    if (cached && !needsLookup(key)) {
      return cached.s === "ok" ? { status: "ok", lat: cached.lat, lng: cached.lng, matched: cached.m, cached: true }
        : { status: "fail", reason: cached.r, cached: true };
    }
    // 도로명·건물번호를 해석할 수 없는 주소는 호출하지 않고 '불명확'으로 기록
    if (!parseRoadAddress(key)) {
      store.entries[key] = { s: "fail", r: "unclear", t: new Date(now()).toISOString() };
      scheduleSave();
      return { status: "fail", reason: "unclear" };
    }
    if (!enabled) return { status: "skipped", reason: "disabled" };
    if (inflight.has(key)) return inflight.get(key);

    const p = limit(async () => {
      let body;
      for (let attempt = 0; ; attempt++) {
        try { body = await callApi(key); break; }
        catch (err) {
          if (err instanceof GeocodeLimitError || err.auth || !(err.retryable || err.name === "TimeoutError" || err instanceof TypeError) || attempt >= 2) throw err;
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      const cands = Array.isArray(body?.addresses) ? body.addresses : [];
      const exact = cands.find((c) => isSameBuilding(key, c.roadAddress ?? ""));
      const hit = exact ?? cands.find((c) => isNearbyBuilding(key, c.roadAddress ?? ""));
      const t = new Date(now()).toISOString();
      if (hit && Number.isFinite(Number(hit.y)) && Number.isFinite(Number(hit.x))) {
        const lat = Math.round(Number(hit.y) * 1e7) / 1e7, lng = Math.round(Number(hit.x) * 1e7) / 1e7;
        store.entries[key] = { s: "ok", lat, lng, m: hit.roadAddress, t, ...(exact ? {} : { approx: true }) };
        scheduleSave();
        return { status: "ok", lat, lng, matched: hit.roadAddress, ...(exact ? {} : { approx: true }) };
      }
      const reason = cands.length ? "mismatch" : "not_found"; // 결과가 있어도 다른 건물이면 채택하지 않음
      store.entries[key] = { s: "fail", r: reason, t, ...(cands[0]?.roadAddress ? { m: cands[0].roadAddress } : {}) };
      scheduleSave();
      return { status: "fail", reason };
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  // 장소(동·지역명) 위치 찾기: 지역 검색에서 동을 고르거나, 목록에 없는 검색어를 보완할 때만 사용
  // 결과(성공·실패)는 같은 캐시 파일에 'place:검색어' 키로 저장해 같은 검색어는 다시 호출하지 않는다
  async function geocodePlace(query) {
    const q = collapse(query).slice(0, 60);
    if (!q) return null;
    const key = `place:${q}`;
    const e = store.entries[key];
    if (e && (e.s === "ok" || now() - Date.parse(e.t) <= FAIL_RETRY_DAYS * 864e5)) return e.s === "ok" ? e.v : null;
    if (!enabled) return null;
    const body = await limit(() => callApi(q));
    const list = (Array.isArray(body?.addresses) ? body.addresses : []).filter((x) => Number.isFinite(Number(x.x)) && Number.isFinite(Number(x.y)));
    const a = list[0] ?? null;
    const t = new Date(now()).toISOString();
    if (!a) {
      store.entries[key] = { s: "fail", r: "not_found", t };
      scheduleSave();
      return null;
    }
    const pick = (x) => {
      const el = (type) => x.addressElements?.find((e) => e.types?.includes(type))?.longName?.trim() || "";
      return { lat: Math.round(Number(x.y) * 1e7) / 1e7, lng: Math.round(Number(x.x) * 1e7) / 1e7,
        address: x.jibunAddress || x.roadAddress || q, sido: el("SIDO"), sigungu: el("SIGUGUN"), dong: el("DONGMYUN") };
    };
    // 첫 결과(예전 형식과 호환) + 결과 목록(최대 5개: 여러 곳이면 화면에서 고르게)
    const v = { ...pick(a), results: list.slice(0, 5).map(pick) };
    store.entries[key] = { s: "ok", t, v };
    scheduleSave();
    return v;
  }

  // 위치(위도·경도) → 행정구역 이름 { sido, sigungu, dong } | null (바다·국외 등 결과 없음)
  // - 좌표는 소수 셋째 자리(약 100m)로 줄여서 보낸다. 결과는 메모리에만 두고 파일·로그에 남기지 않는다
  // - 하루 호출 상한은 주소 변환과 따로 센다 (reverseDailyLimit)
  const reverseCache = new Map();
  async function reverseGeocode(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const key = `${lng.toFixed(3)},${lat.toFixed(3)}`; // NAVER 순서: 경도,위도
    if (reverseCache.has(key)) return reverseCache.get(key);
    if (!enabled) return null;
    if (inflight.has(`rev:${key}`)) return inflight.get(`rev:${key}`);
    const p = limit(() => callApi(key, "reverse")).then((body) => {
      const area = body?.results?.find((r) => r.name === "admcode")?.region ?? body?.results?.[0]?.region;
      const v = body?.status?.code === 0 && area?.area1?.name
        ? { sido: area.area1.name.trim(), sigungu: (area.area2?.name ?? "").trim(), dong: (area.area3?.name ?? "").trim() }
        : null;
      if (reverseCache.size >= REVERSE_CACHE_MAX) reverseCache.delete(reverseCache.keys().next().value);
      reverseCache.set(key, v);
      return v;
    }).finally(() => inflight.delete(`rev:${key}`));
    inflight.set(`rev:${key}`, p);
    return p;
  }

  return {
    enabled,
    geocodePlace,
    reverseGeocode,
    dailyLimit,
    lookup,
    needsLookup,
    geocode,
    usedToday,
    usedTodayReverse,
    reverseDailyLimit,
    flush: () => { if (saveTimer) saveNow(); },
    stats: () => {
      const v = Object.values(store.entries);
      return { entries: v.length, ok: v.filter((e) => e.s === "ok").length, fail: v.filter((e) => e.s === "fail").length, usedToday: usedToday(), dailyLimit };
    },
  };
}

// ── 반경 근처만 변환 (서버리스용) ──
// 서버리스(Vercel)는 캐시가 오래가지 않아, 지역의 모든 주소를 변환하면 서버가 새로 켜질 때마다 수백 건을 다시 부른다.
// 그래서 기준 위치 반경 근처의 주소만 고른다. 좌표가 없는 학원의 위치는 모르므로
// '같은 구·같은 도로에서 건물번호가 가장 가까운, 좌표 있는 학원'의 위치로 어림한다 (호출 없음).
// - 어림 위치가 반경 + NEARBY_MARGIN_KM 안이면 고른다 (가까운 순)
// - 어림할 수 없으면(같은 도로에 좌표 있는 학원이 없음) 교습비가 공개된 학원만 고른다 (뒤 순서)
// - 기준 위치가 없으면(지역 전체 보기) 교습비가 공개된 학원만
// - 최대 max개 주소. 반환: { todo: 주소[], deferred: 이번에 고르지 않은 주소 수 }
export const NEARBY_MARGIN_KM = 1;
export const NEARBY_MAX = 150;
const kmBetween = (p, q) => {
  const rad = Math.PI / 180, dLat = (q.lat - p.lat) * rad, dLng = (q.lng - p.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p.lat * rad) * Math.cos(q.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
export function pickNearbyAddresses(academies, { center = null, radiusKm = null, max = NEARBY_MAX, needsLookup = () => true } = {}) {
  const roadKey = (p) => `${p.gu.join(" ")}|${p.road}`;
  const mainNum = (p) => parseInt(p.num, 10);
  const known = new Map(); // 구|도로 → [{ n, lat, lng }]
  for (const a of academies) {
    if (a.lat == null || a.lng == null) continue;
    const p = parseRoadAddress(a.roadAddress ?? "");
    if (!p) continue;
    const list = known.get(roadKey(p)) ?? [];
    list.push({ n: mainNum(p), lat: a.lat, lng: a.lng });
    known.set(roadKey(p), list);
  }
  const near = [], feeOnly = [], all = new Set();
  const seen = new Set();
  for (const a of academies) {
    if (a.lat != null || !a.roadAddress) continue;
    const key = addressKey(a.roadAddress);
    if (!key || seen.has(key) || !needsLookup(key)) continue;
    seen.add(key);
    all.add(key);
    const p = parseRoadAddress(key);
    const list = p && known.get(roadKey(p));
    const hasFee = (a.feeItems?.length ?? 0) > 0;
    if (center && radiusKm && list?.length) {
      const est = list.reduce((b, k) => (Math.abs(k.n - mainNum(p)) < Math.abs(b.n - mainNum(p)) ? k : b));
      const d = kmBetween(center, est);
      if (d <= radiusKm + NEARBY_MARGIN_KM) near.push({ key, d });
    } else if (hasFee) {
      feeOnly.push(key);
    }
  }
  near.sort((x, y) => x.d - y.d);
  const todo = [...near.map((x) => x.key), ...feeOnly].slice(0, max);
  return { todo, deferred: all.size - todo.length };
}

// ── 지역 단위 점진 변환 작업 ──
// 지역을 처음 조회하면 그 지역의 '좌표 없는 학원 주소' 중 캐시에 없는 것만 백그라운드로 변환한다.
// 같은 지역 작업이 진행 중이면 새로 만들지 않는다. 진행 상황은 status()로 확인한다.
export function createGeocodeJobs(geocoder) {
  const jobs = new Map(); // regionKey → job

  function status(regionKey) {
    const j = jobs.get(regionKey);
    if (!j) return null;
    return { state: j.state, total: j.total, done: j.done, ok: j.ok, fail: j.fail, error: j.error ?? null,
      startedAt: j.startedAt, finishedAt: j.finishedAt ?? null };
  }

  function start(regionKey, addresses) {
    const cur = jobs.get(regionKey);
    if (cur?.state === "running") return status(regionKey);
    const todo = [...new Set(addresses.map(addressKey))].filter((a) => a && geocoder.needsLookup(a));
    if (!todo.length) return status(regionKey);
    if (!geocoder.enabled) {
      jobs.set(regionKey, { state: "disabled", total: todo.length, done: 0, ok: 0, fail: 0, startedAt: new Date().toISOString(),
        error: "서버에 NAVER Geocoding 인증 정보가 없어 좌표를 보완할 수 없어요." });
      return status(regionKey);
    }
    const job = { state: "running", total: todo.length, done: 0, ok: 0, fail: 0, startedAt: new Date().toISOString() };
    jobs.set(regionKey, job);
    (async () => {
      await Promise.all(todo.map(async (addr) => {
        if (job.state !== "running") return;
        try {
          const r = await geocoder.geocode(addr);
          if (r.status === "ok") job.ok++; else if (r.status === "fail") job.fail++;
        } catch (err) {
          if (err instanceof GeocodeLimitError) { job.state = "limited"; job.error = err.message; return; }
          if (err.auth) { job.state = "error"; job.error = err.message; return; }
          // 일시 오류: 저장하지 않으므로 다음 조회 때 다시 시도됨
          job.transient = (job.transient ?? 0) + 1;
        } finally { job.done++; }
      }));
      if (job.state === "running") job.state = "done";
      job.finishedAt = new Date().toISOString();
      geocoder.flush();
    })();
    return status(regionKey);
  }

  return { start, status };
}
