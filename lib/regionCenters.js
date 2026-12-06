// 시도·시군구 중심 좌표 (지도 이동용, 서버 전용)
// - data/regions.json 에는 NEIS 실측 시군구 목록만 두고, 좌표는 넣지 않는다 (NAVER 지오코딩 결과를 저장소에 올리지 않기 위해)
// - 좌표는 서버가 처음 실행될 때 비어 있는 것만 NAVER Geocoding(서버의 geocodePlace: 하루 상한·끄기 설정 적용)으로 만들어
//   data/region-centers.json 에 저장한다. 이 파일은 .gitignore 대상이며, 다음 실행부터는 다시 부르지 않는다.
// - 찾지 못한 곳은 실패로 기록하고 30일 뒤에만 다시 시도한다 (재시작할 때마다 호출하지 않도록)
import fs from "node:fs";
import path from "node:path";

const FAIL_RETRY_DAYS = 30;
const officeKey = (code) => `office:${code}`;
const regionKey = (code, sigun) => `${code}|${sigun}`;

// 좌표를 찾을 검색어: 시도는 "경기도", 시군구는 "경기도 고양시" → 못 찾으면 괄호를 뗀 "군위군"처럼 한 번 더
export function centerQueries(catalog) {
  const out = [];
  for (const o of catalog?.offices ?? []) {
    out.push({ key: officeKey(o.code), queries: [o.fullName] });
    for (const r of o.regions ?? []) {
      const plain = r.sigun.replace(/\(.*?\)/g, "").trim();
      out.push({ key: regionKey(o.code, r.sigun), queries: [`${o.fullName} ${plain}`, ...(plain && plain !== o.fullName ? [plain] : [])] });
    }
  }
  return out;
}

// geocodePlace(query) → { lat, lng } | null  (서버의 geocoder.geocodePlace)
export function createRegionCenters({ filePath, geocodePlace, now = Date.now }) {
  let store = { version: 1, centers: {} };
  try {
    const j = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (j && typeof j.centers === "object") store = j;
  } catch { /* 처음 실행: 빈 캐시 */ }
  let saveWarned = false;
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(store));
      fs.renameSync(tmp, filePath);
    } catch (err) {
      if (!saveWarned) { saveWarned = true; console.warn(`⚠ 시군구 중심 좌표를 파일에 저장하지 못했어요(${err.code ?? err.message}). 메모리에만 보관해요.`); }
    }
  };
  const isDone = (e) => e && (e.lat != null || (e.fail && now() - Date.parse(e.t) <= FAIL_RETRY_DAYS * 864e5));

  // 아직 좌표가 없는(또는 실패 후 30일 지난) 곳 = 앞으로 부를 수 있는 곳
  const missing = (catalog) => centerQueries(catalog).filter((q) => !isDone(store.centers[q.key]));

  // 지역 목록에 저장된 좌표를 붙여서 돌려준다 (원본은 바꾸지 않음). 좌표가 없으면 null
  function apply(catalog) {
    if (!catalog) return catalog;
    const pick = (k) => { const e = store.centers[k]; return e?.lat != null ? { lat: e.lat, lng: e.lng } : { lat: null, lng: null }; };
    return { ...catalog, offices: catalog.offices.map((o) => ({ ...o, ...pick(officeKey(o.code)),
      regions: o.regions.map((r) => ({ ...r, ...pick(regionKey(o.code, r.sigun)) })) })) };
  }

  // 빠진 좌표만 만든다. 반환: { tried, ok, fail, calls, stopped }
  let running = null;
  function ensure(catalog, { onProgress } = {}) {
    if (running) return running;
    running = (async () => {
      const todo = missing(catalog);
      const res = { tried: todo.length, ok: 0, fail: 0, calls: 0, stopped: null };
      for (const item of todo) {
        let hit = null;
        try {
          for (const q of item.queries) {
            res.calls++;
            const v = await geocodePlace(q);
            if (v && Number.isFinite(v.lat) && Number.isFinite(v.lng)) { hit = { lat: v.lat, lng: v.lng }; break; }
          }
        } catch (err) { res.stopped = err?.message ?? String(err); break; } // 하루 상한·인증 오류 등: 멈추고 다음 실행 때 이어서
        store.centers[item.key] = hit ? { ...hit, t: new Date(now()).toISOString() } : { fail: true, t: new Date(now()).toISOString() };
        hit ? res.ok++ : res.fail++;
        onProgress?.(res);
      }
      if (res.ok || res.fail) save();
      return res;
    })().finally(() => { running = null; });
    return running;
  }
  // 지역 하나의 중심 좌표만 (없으면 만들기, 1~2건). 서버리스처럼 저장이 오래가지 않는 곳에서는
  // 서버가 켜질 때 전국을 만들지 않고, 사용자가 고른 지역만 이렇게 만든다. 반환: { lat, lng } | null
  const pendingOne = new Map();
  async function ensureOne(catalog, code, sigun, { enabled = true } = {}) {
    const o = catalog?.offices.find((x) => x.code === code);
    if (!o || !o.regions.some((r) => r.sigun === sigun)) return null;
    const key = regionKey(code, sigun);
    const hitOf = () => { const e = store.centers[key]; return e?.lat != null ? { lat: e.lat, lng: e.lng } : null; };
    if (hitOf() || isDone(store.centers[key]) || !enabled) return hitOf();
    if (!pendingOne.has(key)) {
      const item = centerQueries({ offices: [{ ...o, regions: [{ sigun }] }] }).find((q) => q.key === key);
      pendingOne.set(key, (async () => {
        let hit = null;
        try {
          for (const q of item.queries) {
            const v = await geocodePlace(q);
            if (v && Number.isFinite(v.lat) && Number.isFinite(v.lng)) { hit = { lat: v.lat, lng: v.lng }; break; }
          }
        } catch { return; } // 하루 상한 등: 기록하지 않고 다음에 다시
        store.centers[key] = hit ? { ...hit, t: new Date(now()).toISOString() } : { fail: true, t: new Date(now()).toISOString() };
        save();
      })().finally(() => pendingOne.delete(key)));
    }
    await pendingOne.get(key);
    return hitOf();
  }
  return { apply, missing, ensure, ensureOne, filePath };
}
