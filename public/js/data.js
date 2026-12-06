/* 기본 지역 · 빠른 위치 · 필터 목록
   - 전국 시도·시군구 목록은 서버 /api/regions (NEIS 실측값으로 만든 data/regions.json)에서 받습니다.
   - 학원 데이터는 사용자가 고른 지역만 서버 /api/academies 로 조회합니다. */

// 처음 열 때 조회할 지역 (NEIS 시도교육청 코드 + 행정구역명)
window.DEFAULT_REGION = { atpt: "J10", sigun: "고양시" };

// 빠른 위치: 동(洞) 이름으로 검색하면 이 좌표를 기준 위치로 사용합니다. (학원 데이터가 아니라 지도 기준점)
window.LANDMARKS = [
  // 첫 번째 항목이 기본 기준 위치
  { name: "고양시 일산동구 마두동", lat: 37.6523, lng: 126.7778, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산동구 백석동", lat: 37.6435, lng: 126.7880, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산동구 정발산동", lat: 37.6597, lng: 126.7733, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산동구 장항동", lat: 37.6560, lng: 126.7660, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산서구 주엽동", lat: 37.6701, lng: 126.7614, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산서구 일산동(후곡)", lat: 37.6800, lng: 126.7690, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산서구 대화동", lat: 37.6763, lng: 126.7473, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산서구 탄현동", lat: 37.6945, lng: 126.7705, atpt: "J10", sigun: "고양시" },
  { name: "고양시 일산동구 풍동", lat: 37.6694, lng: 126.7955, atpt: "J10", sigun: "고양시" }, // NAVER Geocoding (2026-12-06)
];

window.SUBJECTS = ["수학", "영어", "국어", "과학", "사회", "논술", "코딩", "스피치", "외국어"];
window.GRADES = ["초등", "중등", "고등", "성인"];
