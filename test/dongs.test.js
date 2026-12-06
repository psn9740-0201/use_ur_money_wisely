// 전국 동 목록 만들기 (scripts/build-dongs.mjs) 와 장소 위치 찾기 (geocodePlace)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dongFromDetail, eupmyeonFromRoad, guFromRoad } from "../scripts/build-dongs.mjs";
import { createGeocoder } from "../lib/geocode.js";

test("동 추출: 상세주소 괄호 속 법정동 (괄호 여러 개·건물 번호 제외)", () => {
  assert.equal(dongFromDetail(", 3층 (마두동, 현대프라자)"), "마두동");
  assert.equal(dongFromDetail(" 5층 일부(3-1호)(마두동)"), "마두동");
  assert.equal(dongFromDetail(", 2층 (서현동, 서현빌딩)"), "서현동");
  assert.equal(dongFromDetail(", 1층 (종로1가)"), "종로1가");
  assert.equal(dongFromDetail(" (1201동)"), "", "아파트 동 번호 제외");
  assert.equal(dongFromDetail(" (삼부아파트상가105동)"), "", "건물명 제외");
  assert.equal(dongFromDetail(", 3층"), "");
});

test("읍·면과 구(區) 추출", () => {
  assert.equal(eupmyeonFromRoad("경기도 양평군 양평읍 양근로 1"), "양평읍");
  assert.equal(eupmyeonFromRoad("경기도 고양시 일산동구 일산로 243"), "");
  assert.equal(guFromRoad("경기도 성남시 분당구 서현로 170", "성남시"), "분당구");
  assert.equal(guFromRoad("서울특별시 강남구 삼성로 212", "강남구"), "", "시군구가 구면 비움");
});

test("장소 위치 찾기: 결과를 캐시하고 같은 검색어는 다시 호출하지 않는다", async () => {
  const cachePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "place-")), "c.json");
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => ({ addresses: [{ x: "127.1438", y: "37.3851", jibunAddress: "경기도 성남시 분당구 서현동",
    addressElements: [{ types: ["SIDO"], longName: "경기도" }, { types: ["SIGUGUN"], longName: "성남시 분당구" }, { types: ["DONGMYUN"], longName: "서현동" }] }] }) }; };
  const g = createGeocoder({ clientId: "id", clientSecret: "secret", cachePath, fetchImpl, minIntervalMs: 0 });
  const v = await g.geocodePlace("경기도 성남시 분당구 서현동");
  assert.deepEqual([v.lat, v.lng, v.sido, v.sigungu, v.dong], [37.3851, 127.1438, "경기도", "성남시 분당구", "서현동"]);
  await g.geocodePlace("경기도  성남시 분당구 서현동");
  assert.equal(calls, 1, "공백만 다른 같은 검색어는 캐시");
  const none = createGeocoder({ clientId: "id", clientSecret: "secret", cachePath: cachePath + "2", minIntervalMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ addresses: [] }) }) });
  assert.equal(await none.geocodePlace("없는곳"), null);
});

test("장소 위치 찾기: 결과가 여러 개면 최대 5개를 함께 돌려준다 (화면에서 고르게)", async () => {
  const cachePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "place-")), "c.json");
  const addr = (dong, sigungu, x, y) => ({ x, y, jibunAddress: `${sigungu} ${dong}`, addressElements: [{ types: ["SIDO"], longName: "서울특별시" }, { types: ["SIGUGUN"], longName: sigungu }, { types: ["DONGMYUN"], longName: dong }] });
  const g = createGeocoder({ clientId: "id", clientSecret: "secret", cachePath, minIntervalMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ addresses: [addr("목동", "양천구", "126.87", "37.53"), addr("목동", "중구", "127.4", "36.33")] }) }) });
  const v = await g.geocodePlace("목동");
  assert.equal(v.results.length, 2);
  assert.deepEqual([v.lat, v.sigungu], [37.53, "양천구"], "첫 결과는 예전 형식 그대로");
  g.flush();
  const again = createGeocoder({ clientId: "id", clientSecret: "secret", cachePath, minIntervalMs: 0, fetchImpl: async () => { throw new Error("호출되면 안 됨"); } });
  assert.equal((await again.geocodePlace("목동")).results.length, 2, "파일 캐시에서 다시 읽어 재호출 없음");
});

test("build-dongs.mjs는 불러오기만 할 때 NEIS 키가 없어도 끝나지 않음 (깨끗한 저장소에서 테스트 가능)", () => {
  const src = fs.readFileSync(new URL("../scripts/build-dongs.mjs", import.meta.url), "utf8");
  const main = src.indexOf("if (process.argv[1]");
  assert.ok(main > 0);
  assert.ok(src.indexOf("process.exit(1)") > main, "키 확인·종료는 직접 실행 블록 안에서만");
});
