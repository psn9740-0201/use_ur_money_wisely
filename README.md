# 학원 Bee — 우리 동네 학원비 미리 보기

교육청에 신고된 공공데이터로 우리 동네 학원·교습소의 교습비를 지도와 목록으로 보여 주는 웹 서비스예요.
등록 상담 전에 과목별 "보통 가격"과 학원별 가격 위치를 확인하고, 여러 곳을 나란히 비교할 수 있어요.

> 가격은 학원이 교육청에 알린 금액이라 실제 부담액(교재비·차량비 등)과 다를 수 있어요.

## 주요 기능
- **동네·학원 검색**: 전국 17개 시도·240개 시군구·2,523개 동, 학원 이름 검색(보고 있는 지역 안), 최근 검색
- **첫 화면 지역**: 위치 권한을 이미 허용했으면 현 위치의 시군구 → 아니면 마지막으로 본 지역 → 기본 지역(고양시). 처음 온 사람은 안내 카드의 '📍 내 위치로 보기'를 눌러야 위치 권한을 물어요
- **지도·목록**: 반경(0.5~5km) 또는 지역 전체, 과목·학년·교습비·유형 필터, 가격 낮은/높은 순·거리순
- **가격 보기**: 학원별 가격(수업 가격의 가운데 값), 최저~최고, 지역 "보통 가격"(25~75%)·가운데 가격, 교육청 자료 날짜
- **비교함**: 최대 4곳 비교, 전체 비우기
- **관심 학원·마이페이지**: 이 브라우저에 저장, CSV 내보내기·가져오기(다른 기기로 옮기기)
- **AI 수강 플랜**(선택): 반경 안 학원 중 예산에 맞는 추천. 가격·거리·날짜 문장은 서버가 데이터로 검증·보정
- 접근성: 키보드 이동·포커스 관리, 휴대폰 화면 대응

## 실행 방법
Node.js 20 이상이 필요해요.

```bash
npm install
cp .env.example .env      # .env 를 열어 키 값을 채우세요 (아래 '필요한 API 키' 참고)
npm start                 # http://localhost:3000
npm test                  # 테스트 (외부 API를 부르지 않음)
```

- NAVER Geocoding 결과는 저장소에 넣지 않아요. 아래 두 캐시 파일은 **처음 실행할 때 자동으로 만들어지고** `.gitignore` 대상이에요.
  | 파일 | 내용 | 언제 만들어지나 | 예상 NAVER Geocoding 호출 |
  |---|---|---|---|
  | `data/region-centers.json` | 시도 17곳·시군구 240곳 중심 좌표 (지역을 고르면 지도를 그곳으로 이동) | 서버 **첫 실행 때 한 번**, 백그라운드로 | 약 260건 (257곳 + 못 찾은 곳만 한 번 더, 최대 496건) |
  | `data/geocode-cache.json` | 학원 주소 → 좌표 | **지역을 처음 열 때** 그 지역의 좌표 없는 주소만 | 지역마다 다름 (경기도는 경기데이터드림 좌표가 있어 적음) |
  - 한 번 만든 좌표는 다시 부르지 않아요. 찾지 못한 곳은 30일 뒤에만 다시 시도해요.
  - `GEOCODE_ENABLED=false`이면 만들지 않아요(지역을 골라도 지도가 그 지역으로 이동하지 않을 수 있어요).
- `data/regions.json`(시군구 목록, 좌표 없음)·`data/dongs.json`(전국 동 목록)은 NEIS 자료만으로 만든 파일이라 저장소에 들어 있어요. 다시 만들려면 `npm run build:regions`, `npm run build:dongs` (NEIS 키 필요, NAVER 호출 없음).

## Vercel에 배포할 때
1. **환경변수 입력**: Vercel 프로젝트 → Settings → Environment Variables에 `.env`와 같은 이름으로 값을 넣어요. `.env` 파일은 저장소에 없어서 자동으로 올라가지 않아요.
   - 최소: `NEIS_API_KEY`, `NAVER_MAPS_CLIENT_ID`, `NAVER_MAPS_CLIENT_SECRET` / 선택: `GYEONGGI_DATA_DREAM_API_KEY`, `OPENAI_API_KEY`, `OPENAI_MODEL`
   - 넣은 뒤에는 **Redeploy**해야 적용돼요.
2. **NAVER Maps 도메인 등록**: NAVER Cloud 콘솔 → Maps 애플리케이션 → **Web 서비스 URL**에 배포 주소(예: `https://○○.vercel.app`)를 추가해요.
3. **저장 파일**: Vercel 서버는 프로젝트 폴더에 쓸 수 없어서, 실행 중 캐시·사용 기록은 `/tmp/hakwon-bee`에 저장돼요. 서버가 새로 켜지면 비워질 수 있어요.
   - 그래서 Vercel에서는 시군구 좌표를 한꺼번에 만들지 않고 **사용자가 연 지역만** 만들어요(1~2건).
   - 학원 주소 좌표도 서버가 새로 켜지면 다시 부를 수 있어, Vercel에서는 지오코딩 하루 상한 기본값이 **500건**이에요(`GEOCODE_DAILY_LIMIT`로 조정, 서버 인스턴스마다 따로 셈). NAVER Cloud 콘솔에서 사용량 알림을 켜 두세요.
   - 또 Vercel에서는 지역 전체가 아니라 **기준 위치 반경 근처 학원 주소만** 좌표로 바꿔요(한 번에 최대 150곳). 좌표가 없는 학원의 위치는 같은 도로·가까운 번지의 좌표 있는 학원으로 어림해 고르고, 어림할 수 없으면 교습비가 공개된 곳만 바꿔요. 기준 위치를 옮기면 그 근처를 이어서 바꿔요. 로컬에서도 `GEOCODE_SCOPE=nearby`로 같은 방식을 쓸 수 있어요.
   - 현 위치 찾기(Reverse Geocoding)는 하루 상한을 따로 세요(`LOCATE_DAILY_LIMIT`, 기본 300건). 학원 좌표 변환이 상한을 다 써도 현 위치 찾기는 동작해요.
   - AI 플랜 사용 횟수 제한도 인스턴스마다 따로 세져요. 공개 서비스라면 `PLAN_GLOBAL_PER_DAY`를 낮게 잡으세요.

## 필요한 API 키
| 키 (.env) | 필수 | 발급처 | 용도 |
|---|---|---|---|
| `NEIS_API_KEY` | 필수 | 나이스 교육정보 개방 포털 (open.neis.go.kr) → 인증키 신청 | 학원교습소정보: 학원 목록·교습과정·교습비 |
| `NAVER_MAPS_CLIENT_ID`, `NAVER_MAPS_CLIENT_SECRET` | 필수 | NAVER Cloud Platform 콘솔 → Maps(Dynamic Map, Geocoding, Reverse Geocoding) 애플리케이션 등록 | 지도 화면, 주소 → 좌표, 현 위치 → 시군구 |
| `GYEONGGI_DATA_DREAM_API_KEY` | 선택 | 경기데이터드림 (data.gg.go.kr) → 인증키 신청 | 경기도 학원 좌표·전화번호 보조 |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | 선택 | OpenAI 플랫폼 (platform.openai.com) | AI 수강 플랜 (없으면 이 기능만 꺼짐) |

- NAVER Maps 애플리케이션의 **Web 서비스 URL에 `http://localhost:3000`을 등록**해야 지도가 보여요.
- 같은 애플리케이션에서 **Reverse Geocoding**도 체크해야 '현 위치'가 정확한 시군구를 찾아요. 꺼져 있으면 가장 가까운 시군구 중심으로 대신 고르고(경계 근처는 틀릴 수 있음), 주소 지오코딩에는 영향이 없어요.
- Client ID는 브라우저 지도에 쓰이는 공개 값이고, **Secret과 다른 키는 서버(.env)에만** 둬요. `.env`는 `.gitignore`로 저장소에 올라가지 않아요.

## 데이터 출처
- **교육부·한국교육학술정보원 NEIS 학원교습소정보** (acaInsTiInfo): 학원·교습소, 교습과정, 교습비, 정원, 자료 날짜
- **경기데이터드림** (경기도 학원 및 교습소 현황): 경기도 학원 좌표·전화번호(보조)
- **NAVER Maps / Geocoding**: 지도, 주소 → 좌표 변환
- 화면 하단에 출처와 "학원이 교육청에 알린 금액" 안내를 항상 표시해요.

## 비용 주의사항
| API | 비용·한도 | 이 프로젝트의 보호 장치 |
|---|---|---|
| OpenAI (AI 플랜) | 호출마다 과금 | 사용자(IP)별 1분 2회·하루 10회, 서비스 전체 하루 200회(`.env`의 `PLAN_*`로 조정), 같은 질문 10분 캐시, 요청사항 200자·후보 40곳·요청 20KB 제한, 응답 1,000토큰 상한, 학원과 무관한 요청은 호출 전에 거절 |
| NAVER Geocoding | 사용량에 따라 과금 가능 | 결과를 `data/geocode-cache.json`에 저장해 같은 주소는 다시 부르지 않음, 하루 상한 `GEOCODE_DAILY_LIMIT`(기본 5,000건), 전국 일괄 변환 없음(연 지역만), 검색은 Enter를 눌렀을 때만, `GEOCODE_ENABLED=false`로 끄기 가능 |
| NAVER Reverse Geocoding (현 위치) | 사용량에 따라 과금 가능 | 위치 허용한 사용자가 화면을 열 때·'현재 위치로 찾기'를 누를 때 1건, 같은 100m 칸은 메모리 캐시, IP별 10분 10회, 하루 상한 `LOCATE_DAILY_LIMIT`(기본 300건, 주소 변환과 따로 셈), 국내 범위 밖은 호출 안 함. 위치는 파일·로그에 남기지 않음 |
| NEIS·경기데이터드림 | 무료(인증키 필요) | 지역 단위 조회, 서버 메모리 캐시 |

공개 서버에 올릴 때는 AI 플랜 한도(`PLAN_GLOBAL_PER_DAY`)와 지오코딩 상한을 먼저 낮게 잡고, 각 서비스 콘솔에서 사용량 알림을 켜 두세요.

## 폴더 구조
```
server.js            Express 서버, API 라우팅
lib/                 공공 API 조회·정제(publicData), 지오코딩(geocode), AI 플랜(planRoute·planFix·planGuard)
public/              화면 (index.html, js/app.js, js/display.js, css/style.css)
scripts/             시군구·동 목록 생성
data/                regions.json, dongs.json (실행 중 만들어지는 좌표 캐시·사용 기록은 저장소 제외)
test/                node:test 테스트 (외부 API 호출 없음)
```
