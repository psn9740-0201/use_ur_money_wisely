import dotenv from "dotenv";
import express from "express";
import OpenAI from "openai";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { loadRegion, findCachedAcademy, PublicApiError } from "./lib/publicData.js";
import { createGeocoder, createGeocodeJobs, pickNearbyAddresses, addressKey } from "./lib/geocode.js";
import { createRegionCenters } from "./lib/regionCenters.js";
import { matchRegion } from "./lib/locate.js";
import { createPlanRoutes, jsonErrorHandler, PLAN_BODY_LIMIT } from "./lib/planRoute.js";
import { createPlanLimiter, createPlanCache } from "./lib/planGuard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── 환경변수: .env에서 읽는다 (.gitignore로 Git 제외, public 밖이라 브라우저에 노출되지 않음) ──
// quiet: dotenv가 로드 정보를 콘솔에 찍지 않게 한다.
dotenv.config({ path: path.join(__dirname, ".env"), quiet: true });

// ── 공공 API 인증키 (서버 전용) ──
// 이 값은 절대 응답(res.json)·정적 파일·로그로 내보내지 않는다. 외부 API 호출 시 서버에서만 사용.
const PUBLIC_API_KEYS = Object.freeze({
  gyeonggi: process.env.GYEONGGI_DATA_DREAM_API_KEY || "",
  neis: process.env.NEIS_API_KEY || "",
});

// 로그에 찍힐 문자열에서 키 값을 가린다 (요청 URL에 키가 들어가는 공공 API 대비)
const SECRET_VALUES = [process.env.OPENAI_API_KEY, process.env.NAVER_MAPS_CLIENT_SECRET, process.env.NAVER_API_HUB_CLIENT_SECRET, ...Object.values(PUBLIC_API_KEYS)].filter((v) => v && v.length >= 8);
function redact(value) {
  let s = typeof value === "string" ? value : String(value);
  for (const secret of SECRET_VALUES) {
    s = s.split(secret).join("***");
    s = s.split(encodeURIComponent(secret)).join("***");
  }
  return s;
}
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT) || 3000;

// ── 필터 목록: 프론트엔드와 같은 파일(public/js/data.js)을 서버에서도 읽는다 ──
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(PUBLIC_DIR, "js/data.js"), "utf8"), sandbox);
const { SUBJECTS, GRADES } = sandbox.window;

// ── 전국 지역 목록 (data/regions.json, `npm run build:regions`로 NEIS 실측값에서 생성) ──
// 17개 시도교육청 코드는 고정, 시군구는 NEIS ADMST_ZONE_NM 값. 목록에 없는 시군구도 NEIS에 직접 조회한다.
const ATPT_CODES = new Set(["B10", "C10", "D10", "E10", "F10", "G10", "H10", "I10", "J10", "K10", "M10", "N10", "P10", "Q10", "R10", "S10", "T10"]);
let REGION_CATALOG = null;
try {
  REGION_CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "regions.json"), "utf8"));
} catch {
  console.warn("⚠ data/regions.json이 없습니다. `npm run build:regions`로 생성하세요. (지역 목록 없이도 /api/academies는 동작)");
}
const catalogHas = (atpt, sigun) =>
  Boolean(REGION_CATALOG?.offices.find((o) => o.code === atpt)?.regions.some((r) => r.sigun === sigun));
const SIGUN_RE = /^[가-힣0-9()·\s]{1,20}$/; // 시군구명 형식 (NEIS 실측값: 한글·숫자·괄호)

// ── NAVER Geocoding (좌표 없는 NEIS 학원만 보완, 서버 전용) ──
// - 사용자가 조회한 지역의 '좌표 없는 학원 주소'만 백그라운드로 변환하고 결과를 data/geocode-cache.json에 영구 저장
// - 전국 일괄 변환은 하지 않는다. 하루 호출 상한: GEOCODE_DAILY_LIMIT (기본 5,000건), 끄기: GEOCODE_ENABLED=false
// - NAVER_MAPS_CLIENT_SECRET은 요청 헤더에만 쓰이고 응답·로그에 나가지 않는다.
const GEOCODE_ENABLED = process.env.GEOCODE_ENABLED !== "false";
// 실행 중 만들어지는 파일(지오코딩 캐시·시군구 좌표·AI 플랜 사용 기록)을 쓰는 폴더.
// 서버리스(Vercel)는 프로젝트 폴더가 읽기 전용이라 /tmp 를 쓴다 (인스턴스가 바뀌면 비워짐). DATA_DIR 로 직접 지정 가능
const SERVERLESS = Boolean(process.env.VERCEL);
const RUNTIME_DIR = process.env.DATA_DIR || (SERVERLESS ? "/tmp/hakwon-bee" : path.join(__dirname, "data"));
const geocoder = createGeocoder({
  clientId: GEOCODE_ENABLED ? process.env.NAVER_MAPS_CLIENT_ID : "",
  clientSecret: GEOCODE_ENABLED ? process.env.NAVER_MAPS_CLIENT_SECRET : "",
  cachePath: path.join(RUNTIME_DIR, "geocode-cache.json"),
  // 하루 호출 상한. 서버리스는 캐시가 오래가지 않아 같은 주소를 다시 부를 수 있으므로 기본값을 낮게 둔다
  dailyLimit: Number(process.env.GEOCODE_DAILY_LIMIT) > 0 ? Number(process.env.GEOCODE_DAILY_LIMIT) : SERVERLESS ? 500 : 5000,
  // 현 위치 찾기(Reverse Geocoding) 하루 상한 — 주소 변환과 따로 셈
  reverseDailyLimit: Number(process.env.LOCATE_DAILY_LIMIT) > 0 ? Number(process.env.LOCATE_DAILY_LIMIT) : 300,
});
// 서버리스는 캐시가 오래가지 않아, 지역 전체가 아니라 기준 위치 반경 근처 주소만 변환한다 (GEOCODE_SCOPE=nearby로 로컬에서도 가능)
const GEOCODE_NEARBY = SERVERLESS || process.env.GEOCODE_SCOPE === "nearby";
const geoJobs = createGeocodeJobs(geocoder);

// ── 시도·시군구 중심 좌표 (지도 이동용) ──
// data/regions.json 에는 좌표가 없다. 첫 실행 때 빠진 좌표만 서버 지오코더로 만들어 data/region-centers.json 에 저장(.gitignore 대상)
const regionCenters = createRegionCenters({
  filePath: path.join(RUNTIME_DIR, "region-centers.json"),
  geocodePlace: (q) => geocoder.geocodePlace(q),
});

// 좌표가 없는 학원에만 저장된 Geocoding 좌표를 붙인다 (경기데이터드림 좌표가 있으면 그대로 유지)
function applyGeocode(academies) {
  return academies.map((a) => {
    if (a.lat != null || !a.roadAddress) return a;
    const c = geocoder.lookup(a.roadAddress);
    return c ? { ...a, lat: c.lat, lng: c.lng, locSource: "NAVER Geocoding" } : a;
  });
}
function geocodeSummary(regionKey, academies, nearby = null) {
  const noLoc = academies.filter((a) => a.lat == null);
  const waiting = noLoc.filter((a) => a.roadAddress && geocoder.needsLookup(a.roadAddress));
  const picked = nearby ? new Set(nearby.todo) : null;
  const pending = picked ? waiting.filter((a) => picked.has(addressKey(a.roadAddress))).length : waiting.length;
  return {
    enabled: geocoder.enabled,
    job: geoJobs.status(regionKey),                       // 진행 중인 지역 작업 (없으면 null)
    fromCache: academies.filter((a) => a.locSource === "NAVER Geocoding").length,
    pending,                                              // 지금 변환 중이거나 곧 변환할 학원
    ...(nearby ? { nearby: true, deferred: waiting.length - pending } : {}), // 반경 밖이라 그쪽을 볼 때 변환할 학원
    failed: noLoc.filter((a) => a.roadAddress && !geocoder.needsLookup(a.roadAddress)).length,  // 변환 실패(불일치·미발견)로 위치 없음
    noAddress: noLoc.filter((a) => !a.roadAddress).length,
    usedToday: geocoder.usedToday(),
    dailyLimit: geocoder.dailyLimit,
  };
}

// ── OpenAI 클라이언트 (API 키는 서버에서만 사용) ──
const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60_000, maxRetries: 1 })
  : null;

const app = express();
app.use(express.json({ limit: PLAN_BODY_LIMIT })); // 요청 본문 최대 20KB (넘으면 400)
app.use(express.static(PUBLIC_DIR)); // public 폴더만 공개 → .env, server.js, lib/는 노출되지 않음

// ── GET /api/map-config : 네이버 지도 JS API v3 클라이언트 설정 ──
// 네이버 지도 JS SDK는 브라우저 <script> 주소에 클라이언트 ID(ncpKeyId)를 넣어야 동작하므로 ID만 내려준다.
// (ID는 NCP 콘솔에 등록한 Web 서비스 URL에서만 동작) NAVER_MAPS_CLIENT_SECRET은 절대 응답하지 않는다.
app.get("/api/map-config", (req, res) => {
  const clientId = process.env.NAVER_MAPS_CLIENT_ID || "";
  if (!clientId) return res.status(500).json({ error: "서버에 NAVER_MAPS_CLIENT_ID가 설정되지 않았어요." });
  res.set("Cache-Control", "no-store");
  res.json({ provider: "naver", clientId });
});

// ── GET /api/regions : 전국 시도·시군구 목록 (NEIS 실측값 + 시군구 중심 좌표) ──
app.get("/api/regions", (req, res) => {
  if (!REGION_CATALOG) return res.status(503).json({ error: "지역 목록이 아직 없어요. 서버에서 npm run build:regions 를 실행해 주세요." });
  // 좌표를 아직 만드는 중이면 브라우저가 빈 좌표를 오래 기억하지 않게
  res.set("Cache-Control", regionCenters.missing(REGION_CATALOG).length ? "no-cache" : "public, max-age=3600");
  res.json(regionCenters.apply(REGION_CATALOG));
});

// ── GET /api/academies?atpt=<시도교육청 코드>&sigun=<시군구명> : 선택한 지역의 NEIS 실데이터 ──
// 응답 status
//   ok          : 데이터 있음 (경기데이터드림 보조 실패 시 auxError 포함, NEIS 데이터는 그대로)
//   no_data     : NEIS가 정상 응답했지만 해당 지역 학원이 0건 (목록에 없는 시군구도 여기서 판정)
//   invalid     : 교육청 코드·시군구명 형식이 잘못됨 (400)
//   error       : NEIS(원본) 오류 (502/504), 이전 데이터가 있으면 stale:true 로 대신 제공
app.get("/api/academies", async (req, res) => {
  const atpt = typeof req.query.atpt === "string" ? req.query.atpt.trim().toUpperCase() : "";
  const sigun = typeof req.query.sigun === "string" ? req.query.sigun.trim() : "";
  if (!ATPT_CODES.has(atpt)) {
    return res.status(400).json({ status: "invalid", error: "시도교육청 코드가 올바르지 않아요." });
  }
  if (!SIGUN_RE.test(sigun)) {
    return res.status(400).json({ status: "invalid", error: "시군구명을 확인해 주세요." });
  }
  const region = { atpt, sigun };
  try {
    // 학원 데이터와 함께, 이 지역 중심 좌표가 아직 없으면 그 지역 하나만 만든다(1~2건, 이후 캐시)
    const [r, center] = await Promise.all([
      loadRegion(region, { ggKey: PUBLIC_API_KEYS.gyeonggi, neisKey: PUBLIC_API_KEYS.neis }),
      regionCenters.ensureOne(REGION_CATALOG, atpt, sigun, { enabled: geocoder.enabled }).catch(() => null),
    ]);
    const regionKey = `${atpt}:${sigun}`;
    const academies = applyGeocode(r.academies);
    // 아직 좌표가 없는 학원 주소만 백그라운드 변환 (이미 진행 중이면 새로 시작하지 않음)
    let nearby = null;
    if (GEOCODE_NEARBY) {
      // 기준 위치(화면이 보내는 lat·lng·radius, 약 100m 단위) 반경 근처만. 없으면 교습비 공개 학원만
      const lat = Number(req.query.lat), lng = Number(req.query.lng), radius = Number(req.query.radius);
      const center = Number.isFinite(lat) && Number.isFinite(lng) && lat >= 33 && lat <= 38.7 && lng >= 124.5 && lng <= 132 ? { lat, lng } : null;
      const radiusKm = radius > 0 && radius <= 10 ? radius : null;
      nearby = pickNearbyAddresses(academies, { center, radiusKm, needsLookup: (a) => geocoder.needsLookup(a) });
      geoJobs.start(regionKey, nearby.todo);
    } else {
      geoJobs.start(regionKey, academies.filter((a) => a.lat == null && a.roadAddress).map((a) => a.roadAddress));
    }
    res.set("Cache-Control", "no-store");
    res.json({
      status: r.academies.length ? "ok" : "no_data",
      region: { atpt, sigun, inCatalog: catalogHas(atpt, sigun) },
      center: center ?? undefined, // 시군구 중심 좌표 (지역 목록에 좌표가 아직 없을 때 화면이 기준점으로 씀)
      fetchedAt: new Date(r.fetchedAt).toISOString(), // 서버가 공공 API를 조회한 시각
      stale: r.stale,
      staleReason: r.stale ? r.staleReason : undefined,
      sources: [
        { name: "NEIS 학원교습소정보", role: "원본", rows: r.sources.neisRows, provides: "학원 목록·주소·교습비·교습과정·데이터 수정일",
          expected: r.sources.neis.total, complete: r.sources.neis.complete, pages: r.sources.neis.pages },
        r.sources.ggApplicable
          ? { name: "경기데이터드림 학원 및 교습소 현황", role: "보조", rows: r.sources.ggRows ?? 0, provides: "좌표·전화번호·교습계열" }
          : { name: "경기데이터드림 학원 및 교습소 현황", role: "보조", rows: null, provides: "좌표·전화번호", note: "경기도 외 지역은 제공하지 않음" },
      ],
      complete: r.sources.neis.complete, // false면 NEIS 건수 검증 불일치 (list_total_count ≠ 받은 건수)
      withFee: r.sources.withFee,
      withLocation: academies.filter((a) => a.lat != null).length,
      withGgLocation: r.sources.withLocation,                       // 경기데이터드림 좌표
      auxError: r.auxError ?? undefined, // 보조 API 실패 시: NEIS 데이터는 정상, 위치 정보만 없음
      geocode: geocodeSummary(regionKey, academies, nearby),
      academies,
    });
  } catch (err) {
    console.error("[/api/academies]", err?.source ?? "", err?.code ?? "", redact(err?.message ?? err));
    const isTimeout = err instanceof PublicApiError && err.code === "TIMEOUT";
    res.status(isTimeout ? 504 : 502).json({
      status: "error",
      code: err instanceof PublicApiError ? err.code : "UNKNOWN",
      source: err instanceof PublicApiError ? err.source : undefined,
      error: err instanceof PublicApiError
        ? `${err.source} 데이터를 불러오지 못했어요: ${err.message}`
        : "학원 데이터를 불러오지 못했어요.",
    });
  }
});

// ── GET /api/geocode/status?atpt=&sigun= : 지역 좌표 보완 진행 상황 (Geocoding 호출 없음) ──
// ── 전국 동 목록 (data/dongs.json, `npm run build:dongs`로 NEIS 실측값에서 생성) ──
let DONGS = null;
try { DONGS = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "dongs.json"), "utf8")); } catch { /* 없으면 동 검색 없이 동작 */ }
app.get("/api/dongs", (req, res) => {
  if (!DONGS) return res.status(404).json({ error: "동 목록이 없어요. npm run build:dongs로 만들어 주세요." });
  res.set("Cache-Control", "public, max-age=3600");
  res.json({ fields: DONGS.fields, items: DONGS.items });
});

// ── 장소 위치 찾기 (동 선택 · 목록에 없는 지역 검색 보완). NAVER Geocoding, 결과는 서버 캐시 ──
app.get("/api/place", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!q || q.length > 60) return res.status(400).json({ status: "invalid", error: "검색어를 확인해 주세요." });
  try {
    const v = await geocoder.geocodePlace(q);
    res.json(v ? { status: "ok", ...v } : { status: geocoder.enabled ? "none" : "disabled" });
  } catch (err) {
    res.status(err?.code === "DAILY_LIMIT" ? 429 : 502).json({ status: "error", error: "위치를 찾지 못했어요. 잠시 후 다시 시도해 주세요." });
  }
});

// ── GET /api/locate?lat=&lng= : 현재 위치가 속한 지역 (NAVER Reverse Geocoding, 첫 화면·'현재 위치로 찾기') ──
// - 위치는 지역을 찾는 데만 쓰고 파일·로그에 남기지 않는다. 좌표는 약 100m 단위로 줄여서 NAVER에 보낸다
// - 비용 보호: 대한민국 범위 밖은 호출 안 함, 같은 위치는 메모리 캐시, IP별 10분에 LOCATE_PER_10MIN회, 하루 상한은 지오코딩과 함께
const LOCATE_PER_10MIN = 10;
const locateHits = new Map(); // ip → 요청 시각 목록 (메모리)
function locateAllowed(ip, t = Date.now()) {
  const list = (locateHits.get(ip) ?? []).filter((x) => t - x < 10 * 60_000);
  if (list.length >= LOCATE_PER_10MIN) { locateHits.set(ip, list); return false; }
  list.push(t);
  locateHits.set(ip, list);
  if (locateHits.size > 5000) locateHits.delete(locateHits.keys().next().value);
  return true;
}
app.get("/api/locate", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!(lat >= 33 && lat <= 38.7 && lng >= 124.5 && lng <= 132)) {
    return res.status(400).json({ status: "outside", error: "대한민국 안의 위치만 찾을 수 있어요." });
  }
  if (!REGION_CATALOG) return res.status(503).json({ status: "error", error: "지역 목록이 없어 위치의 지역을 찾을 수 없어요." });
  if (!geocoder.enabled) return res.status(503).json({ status: "disabled", error: "위치로 지역 찾기를 지금 쓸 수 없어요." });
  if (!locateAllowed(req.ip)) return res.status(429).json({ status: "limited", error: "위치 찾기를 너무 자주 요청했어요. 잠시 후 다시 시도해 주세요." });
  try {
    const place = await geocoder.reverseGeocode(lat, lng);
    const region = place && matchRegion(REGION_CATALOG, place);
    if (!region) return res.status(404).json({ status: "none", error: "이 위치가 속한 지역을 찾지 못했어요." });
    const center = await regionCenters.ensureOne(REGION_CATALOG, region.atpt, region.sigun, { enabled: geocoder.enabled }).catch(() => null);
    res.json({ status: "ok", ...region, dong: place.dong || undefined, center: center ?? undefined });
  } catch (err) {
    // 위치 값은 남기지 않고 오류 종류만 기록
    console.warn("[/api/locate]", err?.code ?? (err?.auth ? "AUTH" : ""), redact(err?.message ?? err));
    res.status(err?.code === "DAILY_LIMIT" ? 429 : 502).json({ status: "error", error: "위치의 지역을 찾지 못했어요. 지역 이름으로 검색해 주세요." });
  }
});

app.get("/api/geocode/status", (req, res) => {
  const atpt = typeof req.query.atpt === "string" ? req.query.atpt.trim().toUpperCase() : "";
  const sigun = typeof req.query.sigun === "string" ? req.query.sigun.trim() : "";
  if (!ATPT_CODES.has(atpt) || !SIGUN_RE.test(sigun)) return res.status(400).json({ error: "지역을 확인해 주세요." });
  res.set("Cache-Control", "no-store");
  res.json({ job: geoJobs.status(`${atpt}:${sigun}`), usedToday: geocoder.usedToday(), dailyLimit: geocoder.dailyLimit, enabled: geocoder.enabled });
});

// ── AI 수강 플랜 (lib/planRoute.js) — 비용 보호: 횟수 제한·같은 요청 캐시·입력 검사·응답 검증 ──
const envInt = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
const planLimiter = createPlanLimiter({
  filePath: path.join(RUNTIME_DIR, "plan-usage.json"),
  perMin: envInt(process.env.PLAN_PER_MIN, 2),
  perDay: envInt(process.env.PLAN_PER_DAY, 10),
  globalPerDay: envInt(process.env.PLAN_GLOBAL_PER_DAY, 200),
});
const planRoutes = createPlanRoutes({
  openai, model: process.env.OPENAI_MODEL, findAcademy: findCachedAcademy, subjects: SUBJECTS, grades: GRADES,
  limiter: planLimiter, cache: createPlanCache(), redact,
});
app.get("/api/plan/quota", planRoutes.quota);
app.post("/api/plan", planRoutes.post);

app.use("/api", (req, res) => res.status(404).json({ error: "존재하지 않는 API예요." }));
app.use(jsonErrorHandler); // 본문 20KB 초과·JSON 오류 → 400

// 종료 시 아직 파일에 쓰지 않은 Geocoding 결과를 저장
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { geocoder.flush(); } finally { process.exit(0); } });

app.listen(PORT, () => {
  console.log(`학원빌링 서버 실행 중: http://localhost:${PORT}`);
  if (!openai) console.warn("⚠ OPENAI_API_KEY가 없습니다. /api/plan 요청은 실패합니다.");
  // 키 값은 출력하지 않고 설정 여부만 표시
  if (!PUBLIC_API_KEYS.gyeonggi) console.warn("⚠ .env에 GYEONGGI_DATA_DREAM_API_KEY가 없습니다.");
  if (!PUBLIC_API_KEYS.neis) console.warn("⚠ .env에 NEIS_API_KEY가 없습니다.");
  const gs = geocoder.stats();
  console.log(`Geocoding: ${geocoder.enabled ? "사용" : "꺼짐"} · 저장된 주소 ${gs.entries}건(성공 ${gs.ok}) · 오늘 호출 ${gs.usedToday}/${gs.dailyLimit}`);
  // 시도·시군구 중심 좌표: 없는 것만 한 번 만든다 (지오코딩이 꺼져 있으면 부르지 않음 — 실패로 기록되지 않게)
  if (REGION_CATALOG) {
    const miss = regionCenters.missing(REGION_CATALOG);
    if (miss.length && SERVERLESS) {
      // 서버리스는 켜질 때마다 저장 파일이 비워질 수 있어, 전국을 한꺼번에 만들지 않고 사용자가 고른 지역만 만든다
      console.log(`시군구 중심 좌표 ${miss.length}곳 없음 — 서버리스 환경이라 일괄 생성하지 않고, 지역을 열 때 그 지역만 만들어요`);
    } else if (miss.length && geocoder.enabled) {
      const maxCalls = miss.reduce((n, q) => n + q.queries.length, 0);
      console.log(`시군구 중심 좌표 ${miss.length}곳 준비 중 — NAVER Geocoding 약 ${miss.length}건(찾지 못한 곳은 한 번 더, 최대 ${maxCalls}건), 처음 한 번만`);
      regionCenters.ensure(REGION_CATALOG).then((r) => console.log(`시군구 중심 좌표 완료: 성공 ${r.ok} · 실패 ${r.fail} · 호출 ${r.calls}건${r.stopped ? ` · 중단: ${r.stopped}` : ""}`));
    } else if (miss.length) {
      console.log(`시군구 중심 좌표 ${miss.length}곳 없음 — Geocoding이 꺼져 있어 만들지 않아요 (지역을 골라도 지도가 그 지역으로 이동하지 않을 수 있음)`);
    }
  }
  if (!process.env.NAVER_MAPS_CLIENT_ID) console.warn("⚠ .env에 NAVER_MAPS_CLIENT_ID가 없습니다. 지도가 표시되지 않습니다.");
});
