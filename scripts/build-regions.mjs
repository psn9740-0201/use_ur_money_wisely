// 전국 지역 목록(data/regions.json) 생성 스크립트 — `npm run build:regions`
//
// - 시도: NEIS 17개 시도교육청 코드
// - 시군구: NEIS 학원교습소정보 원본 응답의 ADMST_ZONE_NM(행정구역명) 실측값 (임의로 만들지 않음)
// - 중심 좌표는 넣지 않는다. 서버가 첫 실행 때 data/region-centers.json 으로 만든다(lib/regionCenters.js, 저장소 제외).
//   (NAVER API는 서버를 거쳐서만 부른다는 규칙에 따라 이 스크립트에서는 NAVER를 부르지 않음)
//
// 인증키는 .env에서 읽고 콘솔·파일에 남기지 않는다.
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll, EDU_REALMS } from "../lib/publicData.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
const { NEIS_API_KEY } = process.env;
if (!NEIS_API_KEY) { console.error("NEIS_API_KEY가 없습니다."); process.exit(1); }

const OFFICES = [
  ["B10", "서울", "서울특별시"], ["C10", "부산", "부산광역시"], ["D10", "대구", "대구광역시"],
  ["E10", "인천", "인천광역시"], ["F10", "광주", "광주광역시"], ["G10", "대전", "대전광역시"],
  ["H10", "울산", "울산광역시"], ["I10", "세종", "세종특별자치시"], ["J10", "경기", "경기도"],
  ["K10", "강원", "강원특별자치도"], ["M10", "충북", "충청북도"], ["N10", "충남", "충청남도"],
  ["P10", "전북", "전북특별자치도"], ["Q10", "전남", "전라남도"], ["R10", "경북", "경상북도"],
  ["S10", "경남", "경상남도"], ["T10", "제주", "제주특별자치도"],
];

const offices = [];
let grand = 0;
for (const [code, name, fullName] of OFFICES) {
  const r = await fetchAll({ source: "NEIS", baseUrl: "https://open.neis.go.kr/hub/acaInsTiInfo", service: "acaInsTiInfo", key: NEIS_API_KEY, params: { ATPT_OFCDC_SC_CODE: code } });
  const by = new Map();
  let unassigned = 0;
  for (const row of r.rows) {
    const z = typeof row.ADMST_ZONE_NM === "string" ? row.ADMST_ZONE_NM.trim() : "";
    if (!z) { unassigned++; continue; }
    const v = by.get(z) ?? { sigun: z, total: 0, edu: 0 };
    v.total++;
    if (EDU_REALMS.has(row.REALM_SC_NM)) v.edu++;
    by.set(z, v);
  }
  const regions = [...by.values()].sort((a, b) => a.sigun.localeCompare(b.sigun, "ko"));
  offices.push({
    code, name, fullName,
    total: r.total, received: r.received, complete: r.complete, unassigned,
    regions,
  });
  grand += r.received;
  console.log(`${name}(${code}) ${r.received}/${r.total}건${r.complete ? "" : " ⚠불일치"} · 시군구 ${regions.length}개 · 시군구 미기재 ${unassigned}건`);
}

const out = {
  generatedAt: new Date().toISOString(),
  source: "NEIS 학원교습소정보(acaInsTiInfo) ADMST_ZONE_NM 실측값",
  centers: "시도·시군구 중심 좌표는 저장소에 넣지 않음 — 서버 첫 실행 때 data/region-centers.json 으로 자동 생성",
  totalRows: grand,
  offices,
};
fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "data", "regions.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`\n저장: data/regions.json · 전국 ${grand.toLocaleString("ko-KR")}건 · 시군구 ${offices.reduce((s, o) => s + o.regions.length, 0)}개`);
