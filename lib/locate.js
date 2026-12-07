// 현재 위치 → NEIS 지역 (서버 전용)
// NAVER Reverse Geocoding이 돌려준 행정구역 이름(시도·시군구)을 NEIS 지역 목록(data/regions.json)의
// { atpt(시도교육청 코드), sigun } 으로 바꾼다. 맞는 지역이 없으면 null (지어내지 않음)
//
// 이름이 다른 경우
// - 시도: "강원특별자치도"(NAVER) ↔ "강원"(NEIS 약칭) 처럼 정식 이름이 달라도 약칭으로 맞춘다
// - 구가 있는 시: "고양시 일산동구" → NEIS에 "일산동구"가 없으면 "고양시"
//   청주시처럼 NEIS가 구를 따로 두는 곳은 구("상당구")를 먼저 쓴다
// - 세종처럼 시도에 지역이 하나뿐이면 그 지역

// 시도 이름 → 비교용 약칭: 서울특별시→서울, 충청북도→충북, 전북특별자치도→전북, 강원도→강원
export function sidoShort(name) {
  const s = String(name ?? "").replace(/\s+/g, "");
  const m = s.match(/^(충청|전라|경상)(남|북)도$/);
  return m ? m[1][0] + m[2] : s.slice(0, 2);
}

/**
 * @param {{ offices: { code: string, name?: string, fullName: string, regions: { sigun: string }[] }[] }} catalog
 * @param {{ sido: string, sigungu: string }} place  NAVER 결과 (area1, area2)
 * @returns {{ atpt: string, sigun: string } | null}
 */
export function matchRegion(catalog, place) {
  if (!catalog?.offices || !place?.sido) return null;
  const short = sidoShort(place.sido);
  const office = catalog.offices.find((o) => o.fullName === place.sido)
    ?? catalog.offices.find((o) => sidoShort(o.fullName) === short || o.name === short);
  if (!office?.regions?.length) return null;
  const has = (sigun) => office.regions.find((r) => r.sigun === sigun);
  const tokens = String(place.sigungu ?? "").trim().split(/\s+/).filter(Boolean);
  const whole = tokens.join(" ");
  // 붙여 쓴 이름("고양시일산동구")도 나눠 본다
  const split = tokens.length === 1 ? (whole.match(/^(.+?시)(.+?구)$/)?.slice(1) ?? []) : [];
  const parts = tokens.length > 1 ? tokens : split.length ? split : tokens;
  const candidates = [whole, parts.at(-1), parts[0]].filter(Boolean);
  for (const c of candidates) {
    const r = has(c);
    if (r) return { atpt: office.code, sigun: r.sigun };
  }
  if (office.regions.length === 1) return { atpt: office.code, sigun: office.regions[0].sigun };
  return null;
}
