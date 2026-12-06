// 전국 동(洞) 목록(data/dongs.json) 생성 스크립트 — `npm run build:dongs`
//
// - 출처: NEIS 학원교습소정보 원본 응답 (임의로 만들지 않음)
//   · 동 지역: 상세주소(FA_RDNDA) 괄호 속 법정동  예) ", 3층 (마두동, 현대프라자)" → 마두동
//   · 읍·면 지역: 도로명주소(FA_RDNMA)의 '…읍/…면' 토큰  예) "경기도 양평군 양평읍 …" → 양평읍
// - 시도·시군구는 NEIS 시도교육청 코드와 ADMST_ZONE_NM, 구(區)는 도로명주소의 '…구' 토큰 (예: 성남시 분당구)
// - 학원 수: total(전체), edu(서비스 대상: 개원 + 교과 분야, isTargetRealm)
// - 좌표는 저장하지 않는다. 동을 고르면 서버 /api/place 가 NAVER Geocoding으로 찾고 캐시한다.
//
// 인증키는 .env에서 읽고 콘솔·파일에 남기지 않는다.
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll, isTargetRealm } from "../lib/publicData.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
const { NEIS_API_KEY } = process.env;

const CODES = ["B10", "C10", "D10", "E10", "F10", "G10", "H10", "I10", "J10", "K10", "M10", "N10", "P10", "Q10", "R10", "S10", "T10"];

// 상세주소 괄호 속 항목 중 '…동/…가'로 끝나는 첫 항목 (괄호가 여러 개일 수 있음: "(3-1호)(마두동)")
export function dongFromDetail(detail) {
  const items = [...String(detail ?? "").matchAll(/\(([^)]+)\)/g)].flatMap((m) => m[1].split(",")).map((s) => s.trim());
  // 아파트 동 번호("1201동")·건물명("…아파트상가105동")은 제외 (숫자로 시작하거나 건물 단어 포함)
  return items.find((s) => /^[가-힣][가-힣0-9]*(동|가)$/.test(s) && !/아파트|상가|빌딩|타운|프라자|오피스텔|빌라|건축물/.test(s)) ?? "";
}
// 도로명주소의 읍·면 (동 지역이면 "")
export const eupmyeonFromRoad = (road) => String(road ?? "").split(/\s+/).find((t) => /^[가-힣]+(읍|면)$/.test(t)) ?? "";
// 도로명주소의 구 (시 아래 자치구가 아닌 일반구 포함: "성남시 분당구"의 '분당구'). 시군구 자체가 '…구'면 ""
export function guFromRoad(road, sigun) {
  if (/구$/.test(sigun)) return "";
  const toks = String(road ?? "").split(/\s+/);
  const i = toks.findIndex((t) => t === sigun || t.startsWith(sigun.replace(/\(.*\)/, "")));
  const t = i >= 0 ? toks[i + 1] : null;
  return t && /^[가-힣]+구$/.test(t) ? t : "";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 키 확인은 스크립트로 직접 실행할 때만 (테스트가 이 파일의 함수만 불러올 때는 키 없이도 동작해야 함)
  if (!NEIS_API_KEY) { console.error("NEIS_API_KEY가 없어요. .env 에 넣은 뒤 다시 실행해 주세요."); process.exit(1); }
  const by = new Map(); // "atpt|sigun|gu|dong" → [atpt, sigun, gu, dong, edu, total]
  let rows = 0, noDong = 0;
  for (const code of CODES) {
    const r = await fetchAll({ source: "NEIS", baseUrl: "https://open.neis.go.kr/hub/acaInsTiInfo", service: "acaInsTiInfo", key: NEIS_API_KEY, params: { ATPT_OFCDC_SC_CODE: code } });
    for (const row of r.rows) {
      rows++;
      const sigun = typeof row.ADMST_ZONE_NM === "string" ? row.ADMST_ZONE_NM.trim() : "";
      const dong = eupmyeonFromRoad(row.FA_RDNMA) || dongFromDetail(row.FA_RDNDA);
      if (!sigun || !dong) { noDong++; continue; }
      const gu = guFromRoad(row.FA_RDNMA, sigun);
      const k = [code, sigun, gu, dong].join("|");
      const v = by.get(k) ?? [code, sigun, gu, dong, 0, 0];
      v[5]++;
      if ((!row.REG_STTUS_NM || row.REG_STTUS_NM === "개원") && isTargetRealm(row)) v[4]++;
      by.set(k, v);
    }
    console.log(`${code}: ${r.rows.length}건 (누적 동 ${by.size}개)`);
  }
  // 학원이 1곳뿐인 동은 오입력일 수 있어 2곳 이상만 (그래도 검색은 시군구·지오코딩으로 보완)
  const items = [...by.values()].filter((v) => v[5] >= 2).sort((a, b) => a.join("|").localeCompare(b.join("|"), "ko"));
  const out = {
    generatedAt: new Date().toISOString(),
    source: "NEIS 학원교습소정보(acaInsTiInfo) 상세주소 괄호 속 법정동 · 도로명주소 읍·면",
    fields: ["atpt", "sigun", "gu", "dong", "edu", "total"],
    rows, noDong, items,
  };
  fs.writeFileSync(path.join(ROOT, "data", "dongs.json"), JSON.stringify(out));
  console.log(`완료: 원본 ${rows}건 · 동 정보 없음 ${noDong}건 · 동 ${items.length}개 (학원 2곳 이상)`);
}
