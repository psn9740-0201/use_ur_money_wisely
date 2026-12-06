// 시도·시군구 중심 좌표 캐시 (외부 호출 없음: 가짜 geocodePlace 사용)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRegionCenters, centerQueries } from "../lib/regionCenters.js";

const CATALOG = { offices: [
  { code: "J10", name: "경기", fullName: "경기도", regions: [{ sigun: "고양시" }, { sigun: "성남시" }] },
  { code: "R10", name: "경북", fullName: "경상북도", regions: [{ sigun: "군위군" }] },
] };
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rc-")), "data", "region-centers.json");
const fakeGeo = (hits) => { const calls = []; return { calls, fn: async (q) => { calls.push(q); return hits[q] ?? null; } }; };

test("저장소의 data/regions.json 에는 NAVER 좌표가 없음", () => {
  const r = JSON.parse(fs.readFileSync(new URL("../data/regions.json", import.meta.url), "utf8"));
  assert.equal(r.offices.length, 17);
  for (const o of r.offices) {
    assert.ok(!("lat" in o) && !("lng" in o), o.code);
    for (const g of o.regions) assert.ok(!("lat" in g) && !("lng" in g), `${o.code} ${g.sigun}`);
  }
  assert.equal("geocoder" in r, false);
});

test("검색어: 시도 이름, 시군구는 '시도 시군구' → 못 찾으면 시군구만", () => {
  const q = centerQueries(CATALOG);
  assert.deepEqual(q.map((x) => x.key), ["office:J10", "J10|고양시", "J10|성남시", "office:R10", "R10|군위군"]);
  assert.deepEqual(q[1].queries, ["경기도 고양시", "고양시"]);
  assert.deepEqual(centerQueries({ offices: [{ code: "S10", fullName: "경상남도", regions: [{ sigun: "창원시(폐지)" }] }] })[1].queries, ["경상남도 창원시", "창원시"]);
});

test("첫 실행: 빠진 좌표만 만들어 파일에 저장, 다음 실행은 호출 0건", async () => {
  const file = tmpFile();
  const g = fakeGeo({ "경기도": { lat: 37.4, lng: 127.5 }, "경기도 고양시": { lat: 37.65, lng: 126.83 }, "경기도 성남시": { lat: 37.42, lng: 127.12 },
    "경상북도": { lat: 36.5, lng: 128.7 }, "군위군": { lat: 36.24, lng: 128.57 } }); // 군위군은 두 번째 검색어로만 찾음
  const rc = createRegionCenters({ filePath: file, geocodePlace: g.fn });
  assert.equal(rc.missing(CATALOG).length, 5);
  const r = await rc.ensure(CATALOG);
  assert.deepEqual([r.ok, r.fail, r.calls], [5, 0, 6]);   // 군위군만 한 번 더
  assert.ok(fs.existsSync(file));
  const out = rc.apply(CATALOG);
  assert.deepEqual({ lat: out.offices[0].regions[0].lat, lng: out.offices[0].regions[0].lng }, { lat: 37.65, lng: 126.83 });
  assert.equal(CATALOG.offices[0].regions[0].lat, undefined); // 원본은 바꾸지 않음
  // 서버를 다시 켠 것처럼 새로 만들어도 파일에서 읽어 호출 없음
  const g2 = fakeGeo({});
  const rc2 = createRegionCenters({ filePath: file, geocodePlace: g2.fn });
  assert.equal(rc2.missing(CATALOG).length, 0);
  assert.equal((await rc2.ensure(CATALOG)).calls, 0);
  assert.equal(g2.calls.length, 0);
});

test("찾지 못한 곳은 실패로 기록하고 30일 동안 다시 부르지 않음, 좌표 없으면 null", async () => {
  const file = tmpFile();
  let t = Date.parse("2026-12-06T00:00:00Z");
  const g = fakeGeo({});
  const rc = createRegionCenters({ filePath: file, geocodePlace: g.fn, now: () => t });
  const r = await rc.ensure(CATALOG);
  assert.equal(r.fail, 5);
  assert.equal(rc.missing(CATALOG).length, 0);
  assert.equal(rc.apply(CATALOG).offices[0].lat, null);
  t += 31 * 864e5; // 31일 뒤
  assert.equal(createRegionCenters({ filePath: file, geocodePlace: g.fn, now: () => t }).missing(CATALOG).length, 5);
});

test("하루 상한 등 오류가 나면 거기서 멈추고 다음 실행 때 이어서", async () => {
  const file = tmpFile();
  let n = 0;
  const rc = createRegionCenters({ filePath: file, geocodePlace: async () => { if (++n > 2) throw new Error("일일 Geocoding 호출 상한"); return { lat: 1, lng: 2 }; } });
  const r = await rc.ensure(CATALOG);
  assert.equal(r.ok, 2);
  assert.match(r.stopped, /상한/);
  assert.equal(rc.missing(CATALOG).length, 3); // 남은 곳은 다음 실행 때
});

test("서버: 지오코딩이 켜져 있을 때만 좌표를 만들고, 빠진 좌표가 있으면 브라우저 캐시 짧게", () => {
  const src = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(src, /if \(miss\.length && geocoder\.enabled\)/);
  assert.match(src, /res\.json\(regionCenters\.apply\(REGION_CATALOG\)\)/);
  const gi = fs.readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  for (const f of ["data/region-centers.json", "data/geocode-cache.json", "docs/report-draft.md", ".env"]) assert.ok(gi.split("\n").includes(f), f);
  const build = fs.readFileSync(new URL("../scripts/build-regions.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(build, /ntruss|NAVER_MAPS_CLIENT/); // 스크립트에서 NAVER 직접 호출 없음
});
