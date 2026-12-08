(function () {
  "use strict";

  const BUDGET_UNLIMITED = 110;      // 최대 교습비 슬라이더 최댓값 = 제한 없음
  const PAGE = 30;                   // 하단 카드 한 번에 그리는 개수
  const COMPARE_MAX = 4;
  const LS_FAV = "hb.favorites.v1";
  const LS_CMP = "hb.compare.v1";
  const LS_FAVTIP = "hb.favtip.v1"; // 처음 찜 안내를 본 적 있음 (한 번만 보여 주기)
  const LS_LAST_AREA = "hb.lastArea.v1"; // 마지막으로 본 지역 { atpt, sigun } — 위치 좌표는 저장하지 않음

  // 교습과목별 마커 색 (일러스트 색과 맞춤)
  const SUBJECT_COLOR = {
    수학: "#e0567f", 영어: "#3b8fd6", 국어: "#e08a2e", 과학: "#2fa07a",
    사회: "#7a5cd6", 논술: "#c9a21a", 코딩: "#3d4f86", 스피치: "#d0632f", 외국어: "#1f9aa8", 기타: "#9a9ca4",
  };
  // 교습과정명에서 과목을 찾는 규칙 (서버 분류 규칙과 같은 기준)
  const SUBJECT_RE = {
    수학: /수학|math/i, 영어: /영어|english|잉글|eng\b/i, 국어: /국어|문해|독해/,
    과학: /과학|물리|화학|생물|지구과학|science/i, 사회: /사회|역사|한국사|지리/,
    논술: /논술|글쓰기|작문|독서/, 코딩: /코딩|컴퓨터|소프트웨어|\bsw\b|프로그래밍|정보교과|로봇/i,
    스피치: /웅변|화술|스피치|발표/,
    외국어: /일본어|중국어|독일어|프랑스어|스페인어|러시아어|베트남어|아랍어|이탈리아어|japanese|chinese|french|german|spanish|\bhsk\b|\bjlpt\b|외국어/i,
  };
  // 서버 subjectsOfText와 같은 규칙: '외국어'·'중국어'는 국어가 아님, 영어가 함께 있으면 '독서'·'독해'는 국어·논술로 보지 않음
  const nameHasSubject = (name, subject) => {
    let s = String(name ?? "");
    if (SUBJECT_RE.영어.test(s)) s = s.replace(/독서|독해/g, " ");
    if (subject === "국어") s = s.replace(/외국어|중국어/g, " ");
    return Boolean(SUBJECT_RE[subject]?.test(s));
  };

  // ── 브라우저 저장소 (관심 학원·비교함: 이 브라우저에만 저장) ──
  const store = {
    get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장 불가 환경 */ } },
  };

  const state = {
    center: { lat: LANDMARKS[0].lat, lng: LANDMARKS[0].lng },
    centerLabel: LANDMARKS[0].name.split(" ").pop(),   // 기준 위치 이름
    region: { ...DEFAULT_REGION },                      // 공공 API 조회 단위 { atpt, sigun } (사용자가 고른 지역)
    regionLabel: LANDMARKS[0].name,
    catalog: null,             // 전국 시도·시군구 목록 (/api/regions)
    subjects: new Set(),       // 비어 있으면 전체
    grades: new Set(),
    types: new Set(),          // 학원 유형 (데이터에 있는 값만)
    feeMin: 0,                 // 만 원
    budget: BUDGET_UNLIMITED,  // 만 원 (최대). 기본은 제한 없음 — 비싼 학원이 말없이 빠지지 않게
    radius: 2,                 // km
    scope: "radius",           // radius: 기준 위치 반경 / area: 선택한 지역(시군구) 전체
    sort: "distance",          // 교습비 있는 곳 먼저 → 거리순 (display.js sortAcademies)
    onlyFee: Display.ONLY_FEE_DEFAULT, // '교습비 확인 가능한 곳만 보기' 토글 (기본 OFF, 새로고침하면 초기화)
    pinnedId: null,            // 학원명 검색으로 고른 학원: 토글·필터와 상관없이 목록·지도에 포함
    flashId: null,             // 검색으로 고른 학원 마커 강조 (잠시)
    includeNoLoc: true,        // 위치 정보 없는 학원도 목록에 표시 (지도·반경 제외)
    selectedId: null,
    shown: PAGE,
    view: "explore",           // explore | favorites
    detailOpen: false,         // 상세정보 펼침
    showDataInfo: false,
    favorites: new Map(store.get(LS_FAV, []).map((f) => [f.id, f])),
    compare: store.get(LS_CMP, []).filter(Number.isFinite).slice(0, COMPARE_MAX),
    cmpSubject: null,
    cmpGrade: "",
    // 데이터 상태: loading | ok | no_data | error | unsupported
    data: { status: "loading", academies: [], meta: null, error: null },
  };

  // ── 유틸 ──
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const won = (n) => n.toLocaleString("ko-KR");
  const man = Display.manText; // "19.9만", "21만" (소수점 0 없음)
  const fmtDist = (km) => (km == null ? "위치 정보 없음" : km < 1 ? Math.round(km * 1000) + "m" : km.toFixed(1) + "km");
  const fmtRadius = (km) => (km < 1 ? km * 1000 + "m" : km + "km");
  const norm = (s) => s.replace(/\s+/g, "").toLowerCase();
  const fmtDate = (ymd) => (ymd ? ymd.replaceAll("-", ".") : null);
  const fmtDateTime = (iso) => {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const isMobile = () => window.matchMedia("(max-width: 860px)").matches;
  const NO_INFO = '<span class="no-data">정보 없음</span>';
  const ICON = {
    pin: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 21s-6.5-6.1-6.5-11A6.5 6.5 0 0 1 18.5 10c0 4.9-6.5 11-6.5 11Z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.3" fill="currentColor"/></svg>',
    walk: '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M12 21s-6.5-6.1-6.5-11A6.5 6.5 0 0 1 18.5 10c0 4.9-6.5 11-6.5 11Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    phone: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6.5 3.5h3l1.5 4-2 1.3a11 11 0 0 0 6.2 6.2l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2-2.2Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    heart: (on) => `<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20Z" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
    compare: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 4v16M16 4v16M4 8h8M12 16h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    target: '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/></svg>',
  };

  function haversine(a, b) {
    const R = 6371, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const x = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }
  // 기록 저장 안내 한 줄 ("기록은 이 브라우저에만 저장돼요 · 자세히" → 마이페이지 안내)
  const storageLineHtml = (tag = "p") => `<${tag} class="storage-line" role="note">${esc(Display.STORAGE_NOTE_SHORT)} · <button type="button" class="link-btn" data-action="storage-detail">자세히</button></${tag}>`;
  function openStorageDetail() {
    go("mypage");
    requestAnimationFrame(() => { const n = $("#storageNote"); n?.scrollIntoView({ block: "start" }); n?.focus(); });
  }

  // ── 교습비 ──
  // NEIS 학원교습소정보는 교습시간·주당 횟수·월 총교습시간을 제공하지 않는다. → 교습시간·분당 교습비는 표시하지 않음

  // 선택한 학년에 맞는 교습과정만 (학년 표기 없는 과정은 포함)
  function feeItemsFor(a, grades = state.grades) {
    if (grades.size === 0) return a.feeItems;
    return a.feeItems.filter((f) => f.grades.length === 0 || f.grades.some((g) => grades.has(g)));
  }
  // 특정 과목의 교습과정: 과정명에 과목이 있거나, 학원 과목이 그 과목 하나뿐인 경우
  function coursesForSubject(a, subject, items) {
    if (!subject) return items;
    if (a.subjects.length === 1 && a.subjects[0] === subject) return items;
    return items.filter((f) => nameHasSubject(f.name, subject));
  }

  function primarySubject(a) {
    return a.subjects.find((s) => state.subjects.has(s)) ?? a.subjects[0] ?? "기타";
  }
  const colorOf = (a) => SUBJECT_COLOR[primarySubject(a)] ?? SUBJECT_COLOR.기타;
  const art = (subject, uid) => (typeof window.illustration === "function" ? window.illustration(subject, uid) : "");

  // ── 지도 (네이버 지도 JS API v3) ──
  // 스크립트는 /api/map-config 로 받은 클라이언트 ID로 동적으로 불러온다. (Client Secret은 서버에만 있음)
  let map = null;
  let radiusCircle = null;
  let radiusLabel = null;
  let centerMarker = null;
  let infoWindow = null;
  const markers = new Map();
  const toLatLng = (p) => new naver.maps.LatLng(p.lat, p.lng);

  // 지도 오류: 화면에는 사용자용 문구만, 자세한 원인(인증·스크립트·설정)은 개발자 콘솔에
  function showMapError(detail) {
    console.warn("[지도]", detail);
    const el = $("#mapError");
    el.hidden = false;
    el.innerHTML = `<strong>지도를 불러오지 못했어요</strong><span>${esc(Display.USER_MSG.map)}</span>`;
  }

  // 네이버 지도 인증 실패 시 SDK가 호출하는 전역 콜백
  window.navermap_authFailure = () => {
    showMapError("네이버 지도 인증에 실패했습니다. NCP 콘솔에서 Maps 애플리케이션의 Web 서비스 URL에 http://localhost:3000 이 등록되어 있는지, 클라이언트 ID가 올바른지 확인해 주세요.");
  };

  async function loadNaverMap() {
    const res = await fetch("/api/map-config");
    const cfg = await res.json().catch(() => ({}));
    if (!res.ok || !cfg.clientId) throw new Error(cfg.error || "지도 설정을 불러오지 못했습니다.");
    await new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(cfg.clientId)}`;
      s.async = true;
      s.onload = () => (window.naver?.maps ? resolve() : reject(new Error("네이버 지도 SDK 초기화에 실패했습니다.")));
      s.onerror = () => reject(new Error("네이버 지도 스크립트를 불러오지 못했습니다. 네트워크를 확인해 주세요."));
      document.head.appendChild(s);
    });

    map = new naver.maps.Map("map", {
      center: toLatLng(state.center),
      zoom: 14,
      zoomControl: true,
      zoomControlOptions: { position: naver.maps.Position.LEFT_CENTER, style: naver.maps.ZoomControlStyle.SMALL },
      mapDataControl: false,
      scaleControl: false,
      logoControlOptions: { position: naver.maps.Position.BOTTOM_LEFT },
    });
    infoWindow = new naver.maps.InfoWindow({
      content: "",
      borderWidth: 0,
      backgroundColor: "transparent",
      disableAnchor: true,
      pixelOffset: new naver.maps.Point(0, -50),
    });
    naver.maps.Event.addListener(map, "click", () => infoWindow.close());
    // 지도를 옮기거나 확대하면 화면 안 마커를 다시 그림 (마커가 많을 때만 의미 있음)
    let idleTimer = null;
    naver.maps.Event.addListener(map, "idle", () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        renderMarkers(currentList); renderMarkerNote(); // 줌에 따라 클러스터 ↔ 가격 말풍선
      }, 150);
    });
    centerMarker = new naver.maps.Marker({
      map,
      position: toLatLng(state.center),
      icon: { content: '<div class="center-marker"></div>', anchor: new naver.maps.Point(8, 8) },
      clickable: false,
      zIndex: 1000,
    });
  }

  // 오른쪽 패널·필터에 가리지 않도록 여백을 두고 반경 원을 맞춘다
  function mapPadding() {
    const top = $(".map-overlay");
    const wide = !isMobile();
    return {
      top: (top?.offsetHeight ?? 0) + 30,
      right: wide ? 28 + 40 : 20,
      bottom: wide ? 80 : 50,
      left: wide ? 60 : 20,
    };
  }

  function drawRadius(fit) {
    if (!map) return;
    radiusCircle?.setMap(null);
    radiusLabel?.setMap(null);
    radiusCircle = radiusLabel = null;
    if (state.scope === "area") {
      centerMarker.setPosition(toLatLng(state.center));
      if (fit) fitArea();
      return;
    }
    radiusCircle = new naver.maps.Circle({
      map,
      center: toLatLng(state.center),
      radius: state.radius * 1000,
      strokeColor: "#5B6CFF",
      strokeWeight: 2,
      strokeOpacity: 0.85,
      fillColor: "#5B6CFF",
      fillOpacity: 0.04,
      clickable: false,
    });
    centerMarker.setPosition(toLatLng(state.center));
    // 반경 라벨은 원의 아래쪽 가장자리 (학원 팝업은 마커 위로 열려 위쪽 라벨을 가리기 쉬움)
    const labelPos = { lat: state.center.lat - state.radius / 111.32, lng: state.center.lng };
    radiusLabel = new naver.maps.Marker({
      map,
      position: toLatLng(labelPos),
      icon: { content: '<div style="position:relative;width:0;height:0"><div class="radius-label" id="radiusLabel"></div></div>', anchor: new naver.maps.Point(0, 0) },
      clickable: false,
      zIndex: 950,
    });
    updateRadiusLabel();
    if (fit) map.fitBounds(radiusCircle.getBounds(), mapPadding());
  }

  // 지역 전체 모드: 지도에 표시되는 학원 범위(없으면 시군구 중심)로 맞춘다
  function fitArea() {
    const pts = currentList.filter((a) => a.lat != null);
    if (pts.length >= 2) {
      const lats = pts.map((a) => a.lat).sort((x, y) => x - y), lngs = pts.map((a) => a.lng).sort((x, y) => x - y);
      // 동떨어진 소수 좌표에 끌려가지 않도록 양 끝 2%를 제외한 범위
      const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * p)))];
      const b = new naver.maps.LatLngBounds(new naver.maps.LatLng(q(lats, .02), q(lngs, .02)), new naver.maps.LatLng(q(lats, .98), q(lngs, .98)));
      map.fitBounds(b, mapPadding());
    } else {
      map.setCenter(toLatLng(state.center));
      map.setZoom(13);
    }
  }

  function updateRadiusLabel() {
    const el = document.getElementById("radiusLabel");
    if (el) el.textContent = `반경 ${fmtRadius(state.radius)} · ${state.view === "favorites" ? "관심 " : ""}${currentList.filter((a) => a.lat != null).length}곳`;
    renderMarkerNote();
  }

  function feeText(a) {
    if (a.specialOnly) return `특강만 신고 · 특강·단기 ${a.specials.length}개`;
    if (a.fee == null) return "가격 정보 없음 · 학원에 직접 문의";
    return `${man(a.fee)} 원 · ${rangeText(a)}`;
  }

  function popupHtml(a) {
    return `
      <div class="map-popup">
        <div class="pop-name">${esc(a.name)}</div>
        <div class="pop-fee">${esc(feeText(a))}</div>
        <div class="pop-sub">${esc([a.subjects.join("·"), fmtDist(a.distance)].filter(Boolean).join(" · "))}</div>
      </div>`;
  }

  // 마커: 교습비 있음 = primary, 미등록 = disabled(회색), 선택 = primary 크게 + 흰 테두리
  // 줌이 낮으면(≤ CLUSTER_ZOOM) 가까운 학원을 숫자 원으로 묶고, 가까이서만 가격 말풍선을 보여 준다
  const CLUSTER_ZOOM = 14;
  const CLUSTER_GRID = 64; // px
  function markerHtml(a) {
    const cls = ["mk", a.id === state.selectedId ? "selected" : "", a.fee == null ? "nofee" : "", a.id === state.flashId ? "found" : ""].join(" ");
    // 교습비 없는 곳은 선택했을 때만 말풍선이 보이며, 가격 대신 학원 이름
    const label = a.fee == null ? `<span class="mk-name">${esc(a.name)}</span>` : `${man(a.fee)}<small>원</small>`;
    return `<div class="${cls}"><div class="mk-inner"><div class="mk-pill">${label}</div><div class="mk-dot"></div></div></div>`;
  }
  const markerZ = (a) => (a.id === state.selectedId ? 900 : a.fee == null ? 10 : 100);
  const clusterMode = () => Boolean(map) && map.getZoom() <= CLUSTER_ZOOM;

  const MAX_MARKERS = 300;
  let markerNote = "";
  const extraMarkers = []; // 클러스터 · 점 마커
  // 마커 아이콘: 교습비 없는 곳은 작은 회색 점(8px), 선택하면 이름 말풍선. 가격 말풍선은 교습비 있는 곳만
  const markerIcon = (a) => (a.fee == null && a.id !== state.selectedId
    ? { content: '<div class="mk-dot8" aria-hidden="true"></div>', anchor: new naver.maps.Point(4, 4) }
    : { content: markerHtml(a), anchor: new naver.maps.Point(0, 0) });
  function addAcademyMarker(a) {
    const m = new naver.maps.Marker({
      map, position: toLatLng(a), title: a.name, zIndex: markerZ(a),
      icon: markerIcon(a),
    });
    naver.maps.Event.addListener(m, "click", () => select(a.id, { fromMap: true }));
    markers.set(a.id, m);
  }
  function renderMarkers(list) {
    if (!map) return;
    markers.forEach((m) => m.setMap(null));
    markers.clear();
    extraMarkers.splice(0).forEach((m) => m.setMap(null));
    let pts = list.filter((a) => a.lat != null); // 좌표 없는 학원은 마커를 만들지 않음
    markerNote = "";
    if (clusterMode()) {
      // 화면 안의 학원을 픽셀 격자로 묶는다. 선택한 학원은 묶지 않고 말풍선으로 표시
      const proj = map.getProjection();
      const bounds = map.getBounds();
      const cells = new Map();
      for (const a of pts) {
        if (a.id === state.selectedId) { addAcademyMarker(a); continue; }
        if (!bounds.hasLatLng(toLatLng(a))) continue;
        const o = proj.fromCoordToOffset(toLatLng(a));
        const k = `${Math.floor(o.x / CLUSTER_GRID)}:${Math.floor(o.y / CLUSTER_GRID)}`;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(a);
      }
      for (const group of cells.values()) {
        if (group.length === 1) {
          const a = group[0];
          const m = new naver.maps.Marker({ map, position: toLatLng(a), title: a.name, zIndex: a.fee == null ? 10 : 50,
            icon: a.fee == null ? { content: '<div class="mk-dot8"></div>', anchor: new naver.maps.Point(4, 4) }
              : { content: '<div class="mk-pt"></div>', anchor: new naver.maps.Point(7, 7) } });
          naver.maps.Event.addListener(m, "click", () => select(a.id, { fromMap: true }));
          extraMarkers.push(m);
          continue;
        }
        const lat = group.reduce((s, a) => s + a.lat, 0) / group.length;
        const lng = group.reduce((s, a) => s + a.lng, 0) / group.length;
        const anyFee = group.some((a) => a.fee != null);
        const size = group.length >= 100 ? 52 : group.length >= 30 ? 44 : group.length >= 10 ? 38 : 32;
        const pos = new naver.maps.LatLng(lat, lng);
        const m = new naver.maps.Marker({ map, position: pos, zIndex: 60, title: `학원 ${group.length}곳 · 눌러서 확대`,
          icon: { content: `<div class="mk-cl${anyFee ? "" : " nofee"}" style="width:${size}px;height:${size}px">${group.length}</div>`,
            anchor: new naver.maps.Point(size / 2, size / 2) } });
        naver.maps.Event.addListener(m, "click", () => map.morph(pos, Math.min(map.getZoom() + 2, CLUSTER_ZOOM + 1)));
        extraMarkers.push(m);
      }
      if (pts.length) markerNote = "지도를 확대하면 학원별 교습비가 보여요";
      return;
    }
    if (pts.length > MAX_MARKERS) {
      const bounds = map.getBounds();
      const inView = pts.filter((a) => a.id === state.selectedId || bounds.hasLatLng(toLatLng(a)));
      // 선택한 학원 → 교습비 있는 학원 → 나머지 순으로 최대 MAX_MARKERS개
      inView.sort((x, y) => (y.id === state.selectedId) - (x.id === state.selectedId) || (x.fee == null) - (y.fee == null));
      markerNote = `지도 ${pts.length}곳 중 현재 화면 ${Math.min(inView.length, MAX_MARKERS)}곳 표시 (지도를 옮기거나 확대하면 갱신)`;
      pts = inView.slice(0, MAX_MARKERS);
    }
    pts.forEach(addAcademyMarker);
  }

  function refreshMarker(id) {
    const m = markers.get(id);
    const a = currentList.find((x) => x.id === id);
    if (!m || !a) return;
    m.setIcon(markerIcon(a));
    m.setZIndex(markerZ(a));
  }

  function openPopup(a) {
    const m = markers.get(a.id);
    if (!map || !m) return;
    infoWindow.setContent(popupHtml(a));
    infoWindow.open(map, m);
  }

  // ── 목록 계산 (필터 · 정렬) ──
  let hiddenNoFee = 0;
  let hiddenNoLoc = 0;
  let hiddenSpecial = 0; // '교습비 확인 가능한 곳만 보기'에서 숨긴 '특강만 신고' 학원 수
  const areaLabel = () => {
    const o = state.catalog?.offices.find((x) => x.code === state.region.atpt);
    return `${o?.name ?? Display.OFFICE_NAMES[state.region.atpt] ?? ""} ${state.region.sigun}`.trim();
  };
  // ── 대표 가격: 선택한 과목에 해당하는 교습비 항목의 중앙값 (과목 '전체'면 학원 전체 항목의 중앙값) ──
  // 1만 원 미만 항목은 서버(parseFees)에서 이미 제외됨. 학년 필터를 고르면 그 학년 과정만 사용
  const median = (v) => {
    const s = [...v].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  };
  const quantile = (v, p) => {
    const s = [...v].sort((x, y) => x - y), x = (s.length - 1) * p, lo = Math.floor(x);
    return Math.round(s[lo] + (s[Math.ceil(x)] - s[lo]) * (x - lo));
  };
  function subjectItems(a, items) {
    if (!state.subjects.size) return items;
    const keep = new Set();
    for (const s of state.subjects) for (const f of coursesForSubject(a, s, items)) keep.add(f);
    const picked = items.filter((f) => keep.has(f));
    return picked.length ? picked : items; // 과정명으로 과목을 못 가리면 학원 전체 항목
  }
  function withFees(a, distance, { applyRange }) {
    const items = feeItemsFor(a);
    const regular = items.filter((f) => !f.special);   // 특강·단기 과정은 대표 가격·범위·정렬·통계에서 제외
    const specials = items.filter((f) => f.special);
    const priced = subjectItems(a, regular);
    const fees = priced.map((f) => f.fee);
    const rep = fees.length ? median(fees) : null;
    // 교습비 범위 필터도 대표 가격(중앙값) 기준
    const minWon = state.feeMin * 10000;
    const maxWon = state.budget >= BUDGET_UNLIMITED ? Infinity : state.budget * 10000;
    const inRange = !applyRange || (rep != null && rep >= minWon && rep <= maxWon) ? priced : [];
    return {
      ...a, distance, items, regular, specials, priced, inRange,
      specialOnly: regular.length === 0 && specials.length > 0, // 정규 과정 없이 특강만 신고
      fee: rep,                                            // 대표 가격 (중앙값)
      feeLo: fees.length ? Math.min(...fees) : null,
      feeMax: fees.length ? Math.max(...fees) : null,
    };
  }
  // 'N개 과정 · 최저~최고' 보조 문구 (과정이 1개면 범위 생략)
  const rangeText = (a) => (a.priced.length > 1 && a.feeMax > a.feeLo ? `${man(a.feeLo)}~${man(a.feeMax)} · ` : "") + `과정 ${a.priced.length}개`;
  // 목록의 학원별 대표 가격 분포 → "보통 18만~34만 원 (중간 25만 원)" (10곳 미만이면 분포 대신 곳 수만)
  function priceStats(list, subjects = state.subjects) {
    const priced = list.filter((a) => a.fee != null);
    const reps = priced.map((a) => a.fee);
    const types = new Set(priced.map((a) => a.type));
    const label = `${subjects.size ? [...subjects].join("·") + " " : ""}${types.size === 1 && types.has("교습소") ? "교습소" : "학원·교습소"}`;
    if (reps.length < 10) return { label, n: reps.length, p25: null, median: null, p75: null, text: `가격 공개 ${reps.length}곳` };
    const s = { label, n: reps.length, p25: quantile(reps, .25), median: median(reps), p75: quantile(reps, .75) };
    return { ...s, text: `${label} 보통 ${man(s.p25)}~${man(s.p75)}\u00a0원 · 가운데\u00a0가격 ${man(s.median)}\u00a0원` }; // 단위가 혼자 줄을 넘지 않게 붙임
  }

  // 시세·AI 플랜용 목록: 과목을 잠시 바꾸거나 교습비 범위를 빼고 계산 (화면 목록의 숨김 개수는 그대로 둔다)
  function computeWith({ subjects = null, applyRange = true } = {}) {
    const saved = { subjects: state.subjects, hiddenNoFee, hiddenNoLoc, hiddenSpecial };
    if (subjects) state.subjects = new Set(subjects);
    try { return computeList({ applyRange }); }
    finally { ({ subjects: state.subjects, hiddenNoFee, hiddenNoLoc, hiddenSpecial } = saved); }
  }
  // 시세 계산용: 교습비 범위 필터 전 목록 (범위로 잘라 낸 목록으로 계산하면 시세가 낮거나 높게 치우침)
  const statsBase = () => (feeRangeLabel() ? computeWith({ applyRange: false }) : currentList);

  function computeList({ applyRange = true } = {}) {
    hiddenNoFee = 0;
    hiddenSpecial = 0;
    const list = [];
    hiddenNoLoc = 0;
    for (const a of state.data.academies) {
      // 좌표가 없는 학원: 지도·반경에는 넣지 않지만(임의 위치 표시 안 함) 목록에서는 빠뜨리지 않는다
      const located = a.lat != null;
      const distance = located ? haversine(state.center, a) : null;

      if (state.view === "favorites") {
        if (state.favorites.has(a.id)) list.push(withFees(a, distance, { applyRange: false }));
        continue;
      }
      // 학원명 검색으로 고른 학원은 필터·토글과 상관없이 포함
      if (a.id === state.pinnedId) { list.push(withFees(a, distance, { applyRange: false })); continue; }
      if (located && state.scope === "radius" && distance > state.radius) continue;
      if (!located && !state.includeNoLoc) { hiddenNoLoc++; continue; }
      if (state.subjects.size && !a.subjects.some((s) => state.subjects.has(s))) continue;
      if (state.grades.size && !a.grades.some((g) => state.grades.has(g))) continue;
      if (Display.isAdultOnly(a) && !Display.showAdult(state.grades)) continue; // 성인 전용은 '성인'을 고를 때만
      if (state.types.size && !state.types.has(a.type)) continue;

      const r = withFees(a, distance, { applyRange });
      if (r.items.length === 0) {
        if (state.onlyFee) { hiddenNoFee++; continue; }
      } else if (r.specialOnly) {
        if (state.onlyFee) { hiddenSpecial++; continue; } // 정규 교습비 없이 특강만 신고: 시세 기준과 같게 '교습비 확인' 목록에서 제외
      } else if (applyRange && r.inRange.length === 0) continue; // 교습비 범위 밖
      list.push(r);
    }
    // 교습비 있는 곳 먼저 → (거리순 | 교습비 낮은/높은 순), 교습비 없는 곳은 맨 뒤 거리순
    return Display.sortAcademies(list, state.sort);
  }

  // 교습비 기준일(NEIS LOAD_DTM)이 1년 넘게 지난 학원 (교습비가 있는 학원만 해당)
  const isStale = (a) => Boolean(a.feeUpdatedAt) && a.feeItems.length > 0 && Date.now() - Date.parse(a.feeUpdatedAt) > 365 * 864e5;
  const STALE_TIP = "교육청 자료가 1년 넘게 바뀌지 않았어요. 지금 가격은 다를 수 있어요.";
  const staleTag = (a) => (isStale(a) ? `<span class="time-tag stale" title="${STALE_TIP}">1년 넘은 자료</span>` : "");
  // NEIS LOAD_DTM: 2023-10-18은 공개 데이터 최초 적재일 → 그 이전부터 바뀌지 않은 값
  const FIRST_LOAD = "2023-10-18";
  const updatedText = (d) => (d === FIRST_LOAD ? "2023년 10월 이후 바뀐 적 없음" : fmtDate(d)); // 최초 공개일 = 그 뒤로 변경 없음

  // 과정명 속 횟수 표기('주2회', '3회', '월8회')를 회색 태그로
  const timeTags = (name) => [...new Set(String(name).match(/(?:주|월)\s*\d{1,2}\s*회|(?<![주월\d])\d{1,2}\s*회(?!차)/g) ?? [])]
    .map((t) => `<span class="time-tag">${esc(t.replace(/\s+/g, ""))}</span>`).join("");

  // ── ③ 상세 정보 ──
  const isFav = (id) => state.favorites.has(id);
  const inCompare = (id) => state.compare.includes(id);

  function renderDetail() {
    const el = $("#detail");
    const a = currentList.find((x) => x.id === state.selectedId);
    if (!a) {
      el.innerHTML = `<div class="detail-empty">${
        state.data.status === "loading" ? "학원 데이터를 불러오는 중이에요…"
          : state.view === "favorites" ? "관심 학원으로 등록한 학원이 여기에 보여요.<br>학원 카드의 ♡를 눌러 등록해 주세요."
          : "지도에서 학원 마커나 아래 카드를 선택하세요."}</div>`;
      return;
    }
    const items = a.items;
    const tel = Display.cleanTel(a.tel); // null·"null" 문자열 등은 없음
    const rows = state.detailOpen ? a.regular : a.regular.slice(0, 5);
    const priceValue = a.fee != null
      ? `<div class="price-hero-value">${won(a.fee)}<small>원</small></div><div class="price-hero-range">${esc(rangeText(a))}</div>`
      : a.specialOnly
        ? `<div class="price-hero-value none">특강만 신고 <small>· 정규 과정 교습비 없음</small></div>`
        : `<div class="nofee-detail">${Display.noFeeDetailHtml()}</div>`;
    const dateLine = items.length && a.feeUpdatedAt
      ? `<div class="price-hero-date">교육청 자료 날짜 ${esc(updatedText(a.feeUpdatedAt))}${staleTag(a)}</div>` : "";
    // 대표 가격 기준 안내: 과목을 골라 일부 과정만 쓴 경우 그 사실을 표시
    const rangeNote = a.fee == null ? ""
      : a.priced.length < a.regular.length
        ? `<small>· ${esc([...state.subjects].join("·"))} 수업 가운데 가격 (정규 ${a.regular.length}개 중 ${a.priced.length}개)</small>`
        : "<small>· 수업 가운데 가격</small>";

    el.innerHTML = `
      <div class="sheet-close"><button type="button" data-action="close-sheet" aria-label="상세 닫기"></button></div>
      <div class="detail-top"><button type="button" class="detail-back" data-action="close-sheet" aria-label="목록으로 돌아가기">← 목록</button></div>
      <div class="detail-grid">
        <div class="detail-art">
          ${art(primarySubject(a), `d${a.id}`)}
          <button type="button" class="icon-btn art-fav${isFav(a.id) ? " on" : ""}" data-fav="${a.id}" aria-pressed="${isFav(a.id)}" aria-label="관심 학원 ${isFav(a.id) ? "해제" : "등록"}">${ICON.heart(isFav(a.id))}</button>
        </div>
        <div class="detail-info">
          <div class="detail-kicker">
            <span>${state.view === "favorites" ? "관심 학원" : "선택한 학원"} · ${fmtDist(a.distance)}</span>
            ${Display.feeBadgeText(a) ? `<span class="badge ok has-tip" tabindex="0" data-tip="교습비 금액이 공개 데이터에 있어요">${esc(Display.feeBadgeText(a))}</span>` : ""}
          </div>
          <div class="price-hero">
            <div class="price-hero-label">월 교습비 ${rangeNote}</div>
            ${priceValue}
            ${dateLine}
            <div class="rs-handle rs-hero" data-resize="hero" role="separator" tabindex="0"
              aria-label="월 교습비 박스 크기 조절 (드래그 또는 화살표 키, 더블클릭하면 원래 크기)" title="드래그해서 크기 조절 · 더블클릭: 원래 크기"></div>
          </div>
          <div>
            <h2 class="detail-name">${esc(a.name)}</h2>
            <div class="detail-sub">${esc(Display.metaLine(a))}</div>
          </div>
          <div class="tags">
            ${a.subjects.map((s) => `<span class="tag"><span class="sw" style="background:${SUBJECT_COLOR[s] ?? SUBJECT_COLOR.기타}"></span>${esc(s)}</span>`).join("")}
            ${a.grades.map((g) => `<span class="tag muted">${esc(g)}</span>`).join("")}
            ${!a.subjects.length && !a.grades.length ? '<span class="tag muted">과목·학년 정보 없음</span>' : ""}
          </div>
          <div class="detail-addr">${ICON.pin}<span>${esc(a.address)}</span></div>
        </div>
      </div>

      ${tel ? "" : Display.noTelHtml(a.name)}
      <div class="detail-actions">
        ${tel ? `<a class="btn btn-dark" href="tel:${esc(tel.replace(/[^\d+]/g, ""))}">${ICON.phone}<span>${esc(tel)}</span></a>` : ""}
        <button type="button" class="btn btn-light${inCompare(a.id) ? " on" : ""}" data-cmp="${a.id}" aria-pressed="${inCompare(a.id)}">${ICON.compare}<span>${inCompare(a.id) ? "비교 담김" : "비교하기"}</span></button>
        <button type="button" class="icon-btn" data-action="focus" title="지도에서 보기" aria-label="지도에서 보기">${ICON.target}</button>
      </div>

      ${items.length ? `
      <h3 class="section-title">교습과정별 교습비 <small>${a.regular.length ? `정규 ${a.regular.length}개 과정` : ""}</small></h3>
        ${a.regular.length ? `<table class="fee-table">
          <thead><tr><th>교습과정</th><th>교습비</th></tr></thead>
          <tbody>
            ${rows.map((f) => `<tr>
              <td>${esc(f.name)}${timeTags(f.name)}</td>
              <td><b>${won(f.fee)}</b>원</td>
            </tr>`).join("")}
          </tbody>
        </table>` : '<p class="detail-note">정규 과정 교습비가 없어요.</p>'}
        ${a.specials.length ? `
        <h4 class="fee-sub">방학·특강 수업 <small>${a.specials.length}개 · 학원 가격 계산에서 제외</small></h4>
        <table class="fee-table special">
          <tbody>
            ${a.specials.map((f) => `<tr><td>${esc(f.name)}${timeTags(f.name)}</td><td><b>${won(f.fee)}</b>원</td></tr>`).join("")}
          </tbody>
        </table>` : ""}
        <p class="fee-note">학원이 교육청에 알린 가격이에요. 수업 시간·횟수와 교재비 등은 포함되지 않아 실제 부담액과 다를 수 있어요.</p>` : ""}

      <h3 class="section-title">
        학원 상세정보
        <button type="button" class="link-btn" data-action="toggle-detail" aria-expanded="${state.detailOpen}">${state.detailOpen ? "접기" : a.regular.length > 5 ? `전체 과정 ${a.regular.length}개와 함께 보기` : "펼치기"}</button>
      </h3>
      ${state.detailOpen ? `
        <dl class="info-grid">
          <dt>학원 유형</dt><dd>${a.type ? esc(a.type) : NO_INFO}</dd>
          <dt>분야</dt><dd>${a.realm ? esc(a.realm) : NO_INFO}</dd>
          <dt>교습과정</dt><dd>${a.course ? esc(a.course) : NO_INFO}</dd>
          <dt>정원</dt><dd>${a.capacity ? `${a.capacity}명` : NO_INFO}</dd>
          <dt>교육청 자료 날짜</dt><dd>${a.feeUpdatedAt ? esc(updatedText(a.feeUpdatedAt)) : NO_INFO}</dd>
          <dt>교습비 정보</dt><dd>${Display.feeBadgeText(a) ? "있음" : NO_INFO}</dd>
          <dt>학원 등록번호</dt><dd>${a.regNo ? esc(a.regNo) : NO_INFO}</dd>
          <dt>전화번호</dt><dd>${tel ? esc(tel) : NO_INFO}</dd>
          <dt>위치(좌표)</dt><dd>${a.lat != null ? esc(a.locSource ?? "확인") + (a.locSource === "NAVER Geocoding" ? " · NEIS 주소 변환" : "") : '<span class="no-data">위치 정보 없음</span>'}</dd>
        </dl>
        <p class="detail-note">출처: NEIS 학원교습소정보(학원·주소·교습비·기준일) · 위치: 경기데이터드림(경기도) 또는 NEIS 주소를 NAVER Geocoding으로 변환 · 전화: NEIS/경기데이터드림. 교습시간은 공공 API에서 제공하지 않아 표시하지 않아요. 이미지는 과목을 나타내는 일러스트예요.</p>` : ""}`;
    applyHeroSize(); // 사용자가 조절한 '월 교습비' 박스 크기 유지
  }

  // ── ④ 하단 가로형 카드 ──
  function cardHtml(a) {
    const price = a.fee != null
      ? `<div class="card-price">${man(a.fee)}<small> 원</small></div><div class="card-range">${a.priced.length === 1
          ? '<span class="time-tag course-one">과정 1개</span>' : esc(rangeText(a))}${staleTag(a)}</div>`
      : a.specialOnly
        ? `<div class="card-price none">특강만 신고</div><div class="card-range">방학·특강 ${a.specials.length}개${staleTag(a)}</div>`
        : '<div class="card-price none">가격 정보 없음</div><div class="card-range">학원에 문의</div>';
    const sub = [Display.subjectLabel(a), a.grades.join("·")].filter(Boolean).join(" | "); // 과목 최대 2개
    return `
      <li class="card${a.id === state.selectedId ? " selected" : ""}${a.lat == null ? " noloc" : ""}${a.fee == null ? " nofee" : ""}" data-id="${a.id}" tabindex="0" aria-label="${esc(a.name)}">
        <div class="card-art">${art(primarySubject(a), `c${a.id}`)}</div>
        <button type="button" class="card-cmp${inCompare(a.id) ? " on" : ""}" data-cmp="${a.id}" aria-pressed="${inCompare(a.id)}" aria-label="${esc(Display.cmpBtnLabel(a.name, inCompare(a.id)))}">${inCompare(a.id) ? "✓ 비교" : "+ 비교"}</button>
        <button type="button" class="card-fav${isFav(a.id) ? " on" : ""}" data-fav="${a.id}" aria-pressed="${isFav(a.id)}" aria-label="${esc(Display.favBtnLabel(a.name, isFav(a.id)))}">${ICON.heart(isFav(a.id))}</button>
        <div class="card-body">
          ${price}
          <h3 class="card-name" title="${esc(a.name)}">${esc(a.name)}</h3>
          <div class="card-meta">
            <span title="${esc(sub)}">${esc(sub)}</span>
          </div>
          <div class="card-meta"><span>${ICON.walk}${fmtDist(a.distance)}</span><span title="${esc(a.address)}">${esc(a.address.replace(/^[가-힣]+(특별시|광역시|특별자치시|특별자치도|도)\s*/, ""))}</span></div>
          ${Display.typeNote(a) ? `<div class="type-note">${esc(Display.typeNote(a))}</div>` : ""}
          ${a.fee == null && Display.cleanTel(a.tel) ? `<div class="card-meta card-tel"><span>${ICON.phone}${esc(Display.cleanTel(a.tel))}</span></div>` : ""}
        </div>
      </li>`;
  }

  function renderList() {
    const items = currentList.slice(0, state.shown);
    const more = currentList.length - items.length;
    // 구분선: 교습비 있는 학원 중 위치 정보 없는 학원 앞 / 교습비 미등록 학원 앞
    const firstNoLoc = items.findIndex((a) => a.lat == null && Display.hasFeeInView(a));
    const firstNoFee = items.findIndex((a) => !Display.hasFeeInView(a));
    const noLocTotal = currentList.filter((a) => a.lat == null && Display.hasFeeInView(a)).length;
    const noFeeTotal = currentList.filter((a) => !Display.hasFeeInView(a)).length;
    const groupNoLoc = `<li class="card-group" aria-hidden="true"><b>위치 정보 없는 학원 ${noLocTotal}곳</b>
      <span>${esc(areaLabel())} 전체 · 좌표가 없어 지도${state.scope === "radius" ? "·반경 계산" : ""}에서 제외${geoRunning() ? " · 위치 보완 중" : ""}</span></li>`;
    const groupNoFee = `<li class="card-group" aria-hidden="true"><b>가격 정보 없는 학원 ${noFeeTotal}곳</b>
      <span>교육청 공개 자료에 가격이 없는 학원이에요. 가격은 학원에 직접 문의해 주세요.</span></li>`;
    const explore = state.view === "explore";
    // 관심 학원 탭: 현재 지역 데이터에 없는(다른 지역) 관심 학원 안내
    const favOther = state.view === "favorites"
      ? [...state.favorites.values()].filter((f) => !academyById(f.id)).map((f) => f.name ?? "이름 없음") : [];
    const favNote = favOther.length && items.length ? `<li class="card-group fav-other" role="note">${esc(Display.otherRegionFavText(favOther))}${favRegionButtons()}</li>` : ""; // 목록이 비면 빈 화면 안내가 대신
    const storageNote = state.view === "favorites" ? storageLineHtml("li") : "";
    $("#resultList").innerHTML = storageNote + favNote + items.map((a, i) =>
      (explore && i === firstNoLoc ? groupNoLoc : "") + (explore && i === firstNoFee ? groupNoFee : "") + cardHtml(a)).join("")
      + (more > 0 ? `<li><button type="button" class="card-more" style="width:100%;height:100%;min-height:120px" data-action="more">${Math.min(more, PAGE)}곳 더 보기<br><small>남은 ${more}곳</small></button></li>` : "");
  }

  // ── 좌표 보완 (NAVER Geocoding) 진행 상황 ──
  const geoRunning = () => state.data.meta?.geocode?.job?.state === "running";
  function geoStatusHtml(meta) {
    const g = meta.geocode;
    if (!g) return "";
    const j = g.job;
    const pieces = [`경기데이터드림 좌표 ${won(meta.withGgLocation ?? 0)}곳`, `NAVER Geocoding 좌표 ${won(g.fromCache)}곳`];
    if (g.failed) pieces.push(`주소 변환 불가 ${won(g.failed)}곳(주소 불일치·미발견, 임의 위치 표시 안 함)`);
    let line = `<div class="data-src">위치 출처: ${pieces.join(" · ")}</div>`;
    if (j?.state === "running") {
      const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
      line += `<div class="data-src geo-progress">위치 보완 중 ${won(j.done)}/${won(j.total)}개 주소 <span class="geo-bar"><i style="width:${pct}%"></i></span></div>`;
    } else if (j?.state === "limited") {
      line += `<div class="data-src">⚠ ${esc(j.error)} 남은 ${won(g.pending)}곳은 내일 다시 보완해요.</div>`;
    } else if (j?.state === "error" || j?.state === "disabled") {
      line += `<div class="data-src">⚠ 위치 보완 중단: ${esc(j.error ?? "오류")}</div>`;
    } else if (!g.enabled && g.pending) {
      line += `<div class="data-src">위치 보완(Geocoding)이 꺼져 있어요.</div>`;
    }
    return line;
  }
  function renderMarkerNote() {
    const el = document.getElementById("markerNote");
    if (el) el.textContent = markerNote;
  }

  // 진행 중이면 3초마다 상태를 확인하고, 새로 확보된 좌표가 있으면 목록·지도를 갱신 (화면 위치는 유지)
  let geoTimer = null;
  function scheduleGeoPoll() {
    clearTimeout(geoTimer);
    if (!geoRunning()) return;
    const key = `${state.region.atpt}:${state.region.sigun}`;
    geoTimer = setTimeout(async () => {
      if (key !== `${state.region.atpt}:${state.region.sigun}`) return;
      try {
        const qs = new URLSearchParams({ atpt: state.region.atpt, sigun: state.region.sigun });
        const st = await (await fetch(`/api/geocode/status?${qs}`)).json();
        const prevOk = state.data.meta?.geocode?.job?.ok ?? 0;
        if (st.job && (st.job.ok - prevOk >= 20 || st.job.state !== "running")) {
          await loadAcademies(state.region, { force: true, silent: true });
          return;
        }
        if (state.data.meta?.geocode) state.data.meta.geocode.job = st.job;
        renderDataStatus();
      } catch { /* 다음 주기에 다시 */ }
      scheduleGeoPoll();
    }, 3000);
  }

  // ── 데이터 상태 ──
  // 첫 화면 배너와 같은 기준의 학원 수 (성인 전용은 '성인' 학년을 고를 때만 포함)
  function countBasis() {
    const all = state.data.academies;
    const pool = all.filter((a) => !Display.isAdultOnly(a) || Display.showAdult(state.grades));
    return { total: pool.length, withFee: pool.filter((a) => a.feeItems.length > 0).length,
      withLoc: pool.filter((a) => a.lat != null && a.lng != null).length, adultHidden: all.length - pool.length };
  }
  function renderDataStatus() {
    const el = $("#dataStatus");
    const { status, meta } = state.data;
    if (status === "loading") {
      el.className = "data-status loading";
      el.innerHTML = '<span class="spinner dark sm"></span> 공공 API에서 학원 데이터를 불러오는 중…';
      return;
    }
    if (!meta) { el.className = "data-status"; el.innerHTML = ""; return; }
    const warn = meta.stale || meta.auxError || meta.complete === false;
    el.className = "data-status" + (warn ? " warn" : "") + (!warn && !state.showDataInfo ? " collapsed" : "");
    el.innerHTML = `
      <div><strong>조회 시각</strong> ${fmtDateTime(meta.fetchedAt)}${meta.stale ? ' <span class="stale-tag">갱신 실패 · 이전 데이터</span>' : ""}</div>
      <div><strong>조회 지역</strong> ${esc(areaLabel())}${meta.region && !meta.region.inCatalog ? " (지역 목록 밖 · NEIS 직접 조회)" : ""}</div>
      <div class="data-src">${meta.sources.map((s) => s.rows == null
        ? `[${esc(s.role)}] ${esc(s.name)} — ${esc(s.note ?? "해당 없음")}`
        : `[${esc(s.role)}] ${esc(s.name)} ${won(s.rows)}건${s.expected != null ? ` / 응답 총계 ${won(s.expected)}건${s.complete === false ? " ⚠ 건수 불일치" : " ✓"}` : ""}`).join(" · ")}</div>
      <div class="data-src">${esc(Display.dataCountText(countBasis()))}</div>
      ${geoStatusHtml(meta)}
      ${meta.auxError ? `<div class="data-src">보조 데이터 불러오기 실패 — ${esc(meta.auxError)}. NEIS 정보는 정상이지만 위치를 표시할 수 없어요.</div>` : ""}
      ${meta.stale ? `<div class="data-src">${esc(meta.staleReason)}</div>` : ""}`;
  }

  function renderEmpty(listLen) {
    const box = $("#emptyState");
    const { status, error } = state.data;
    let title = "", desc = "", retry = false, resetBtn = false, extra = "";
    if (status === "loading") { box.hidden = true; return; }
    if (status === "error") {
      title = "학원 데이터를 불러오지 못했어요";
      desc = error || Display.USER_MSG.data;
      retry = true;
    } else if (status === "no_data") {
      title = `${areaLabel()}에 등록된 공부 학원이 없어요`;
      desc = "교육청 학원 자료에 이 지역의 공부 학원(예체능 제외)이 한 곳도 없어요. 다른 지역을 검색해 보세요.";
    } else if (listLen === 0 && state.view === "favorites") {
      if (state.favorites.size) {
        title = "이 동네에는 관심 학원이 없어요";
        desc = `관심 학원 ${state.favorites.size}곳은 다른 지역에 있어요. 아래에서 그 지역으로 이동해 볼 수 있어요.`;
        extra = favRegionButtons();
      } else {
        title = "관심 학원이 없어요";
        desc = "학원 카드나 상세정보의 ♡ 버튼으로 관심 학원을 등록해 주세요. 기록은 이 브라우저에만 저장돼요.";
      }
    } else if (listLen === 0) {
      title = "조건에 맞는 학원이 없어요";
      resetBtn = true;
      const hints = [];
      if (hiddenNoFee) hints.push(`가격 정보 없는 학원 ${hiddenNoFee}곳`);
      if (hiddenNoLoc) hints.push(`위치 정보가 없는 학원 ${hiddenNoLoc}곳`);
      if (hiddenSpecial) hints.push(`특강만 신고한 학원 ${hiddenSpecial}곳`);
      desc = hints.length
        ? `${hints.join(", ")}이 숨겨져 있어요. '교습비 확인 가능한 곳만 보기'를 끄거나, 필터 '···'의 보기 옵션·반경·교습비 범위를 조정해 보세요.`
        : "반경을 넓히거나 교습비 범위를 조정해 보세요.";
    } else { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `
      <p class="empty-title">${esc(title)}</p>
      <p class="empty-desc">${esc(desc)}</p>
      ${retry ? '<button type="button" class="link-btn" data-action="reload">다시 불러오기</button>' : ""}
      ${resetBtn ? '<button type="button" class="link-btn" data-action="reset-filters">필터 초기화</button>' : ""}
      ${extra}`;
  }
  // 다른 지역 관심 학원으로 가는 버튼들 ("경기 성남시 관심 학원 보기 (2곳)"), 주소로 지역을 찾음(지오코딩 없음)
  function favRegionButtons() {
    const regs = Display.favRegions([...state.favorites.values()], (id) => Boolean(academyById(id)), state.catalog?.offices);
    if (!regs.length) return "";
    const name = (r) => `${Display.OFFICE_NAMES[r.atpt] ?? ""} ${r.sigun}`.trim();
    return `<div class="fav-regions">${regs.map((r) => `<button type="button" class="btn btn-light" data-go-region="${esc(r.atpt)}|${esc(r.sigun)}">${esc(name(r))} 관심 학원 보기 (${r.count}곳)</button>`).join("")}</div>`;
  }
  // 그 지역(시군구 전체)을 열고 관심 학원 탭으로
  function goFavRegion(atpt, sigun) {
    closeMyPanel({ restore: false });
    if (state.view !== "favorites") go("favorites");
    setArea({ atpt, sigun });
  }

  // ── 교습비 등록 현황 (선택한 지역 + 과목 필터 기준, 교습비 금액 항목을 1개 이상 읽어 낸 학원 = 교습비 있음) ──
  function renderCoverage() {
    const bar = $("#coverageBar");
    const ready = state.view === "explore" && (state.data.status === "ok" || state.data.status === "no_data");
    bar.hidden = !ready;
    if (!ready) return;
    const pool = state.data.academies.filter((a) => (!state.subjects.size || a.subjects.some((s) => state.subjects.has(s)))
      && (!Display.isAdultOnly(a) || Display.showAdult(state.grades))); // 성인 전용 제외
    const withFee = pool.filter((a) => a.feeItems.length > 0).length;
    const subj = state.subjects.size ? ` ${[...state.subjects].join("·")} 학원` : "";
    const stale = pool.filter((a) => a.feeItems.length > 0 && isStale(a)).length;
    const [l1, ...rest] = Display.bannerLines({ region: state.region.sigun, subjectLabel: [...state.subjects].join("·"), total: pool.length, withFee, stale });
    const geoLine = Display.geoPendingText(state.data.meta?.geocode); // 좌표 준비 중인 학원 (한도 도달 포함)
    const failLine = Display.geoFailedText(state.data.meta?.geocode?.failed ?? 0); // 주소로 위치를 못 찾은 학원
    $("#feeCoverage").innerHTML = esc(l1) + [...rest, geoLine, failLine].filter(Boolean).map((l) => `<span class="coverage-fresh">${esc(l)}</span>`).join("");
    $("#onlyFeeToggle").checked = state.onlyFee;
  }

  // ── 필터 칩 (선택된 필터 = 검은색 둥근 칩) ──
  function feeRangeLabel() {
    const max = state.budget >= BUDGET_UNLIMITED ? null : state.budget;
    if (!state.feeMin && max == null) return null;
    if (!state.feeMin) return `~${max}만 원`;
    if (max == null) return `${state.feeMin}만 원~`;
    return `${state.feeMin}~${max}만 원`;
  }
  function renderFilterChips() {
    const setChip = (el, base, value, clearKey) => {
      el.classList.toggle("on", Boolean(value));
      el.innerHTML = value
        ? `<span>${base}: ${esc(value)}</span>`
        : `<span>${base}</span><span class="caret">▼</span>`;
      // 해제 ✕는 칩 옆의 별도 버튼 (버튼 안 버튼은 키보드로 누를 수 없어서)
      let x = el.parentElement.querySelector(":scope > .fchip-x");
      if (value && !x) {
        x = document.createElement("button");
        x.type = "button"; x.className = "fchip-x"; x.dataset.clear = clearKey; x.textContent = "✕";
        x.setAttribute("aria-label", `${base} 필터 해제`);
        el.after(x);
      } else if (!value && x) x.remove();
    };
    setChip($("#subjectChip"), "과목", [...state.subjects].join(", "), "subject");
    setChip($("#gradeChip"), "학년", [...state.grades].join(", "), "grade");
    setChip($("#feeChip"), "교습비", feeRangeLabel(), "fee");
    // 유형은 '…'(더보기) 안에서 고른다. 골랐으면 더보기 칩을 선택 상태로
    $("#moreChip").classList.toggle("on", state.types.size > 0);
    $("#moreChip").setAttribute("aria-label", state.types.size ? `필터 더보기 (유형: ${[...state.types].join(", ")})` : "필터 더보기");
    const r = $("#radiusChip");
    r.className = "fchip";
    r.innerHTML = `<span>${state.scope === "area" ? "지역 전체" : `반경 ${fmtRadius(state.radius)}`}</span><span class="caret">▼</span>`;
    document.querySelectorAll("#scopeSeg button").forEach((b) => {
      const on = b.dataset.scope === state.scope;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on);
    });
    $("#feeOut").textContent = feeRangeLabel() ?? "제한 없음";
    $("#feeMinRange").setAttribute("aria-valuetext", Display.feeValueText(state.feeMin, Infinity)); // 화면 읽기: "20만 원"
    $("#budgetRange").setAttribute("aria-valuetext", Display.feeValueText(state.budget, BUDGET_UNLIMITED));
  }

  // ── 렌더 ──
  let currentList = [];
  function render({ keepPage = false } = {}) {
    currentList = computeList();
    if (!keepPage) state.shown = PAGE;
    if (!currentList.some((a) => a.id === state.selectedId)) state.selectedId = currentList[0]?.id ?? null;

    renderList();
    renderDetail();
    $("#resultCount").textContent = currentList.length;
    const located = currentList.filter((a) => a.lat != null);
    $("#radiusCount").textContent = located.length;
    $("#stripTitle").textContent = Display.scopeTitle({ view: state.view, scope: state.scope, radiusText: fmtRadius(state.radius), sigun: state.region.sigun }); // 배너(시군구 전체)와 구분
    renderEmpty(currentList.length);
    renderCoverage();
    renderDataStatus();
    renderFilterChips();
    renderTray();
    updateNavCounts(); // 데이터가 바뀌면 비교함 숫자(현재 지역 기준)도 갱신

    const parts = [];
    const statsList = statsBase();
    if (statsList.some((a) => a.fee != null)) parts.push(Display.statsWithBasis(priceStats(statsList)) + (feeRangeLabel() ? " · 가격 조건과 상관없이 계산" : ""));
    if (state.view === "explore" && currentList.length) {
      const noLoc = currentList.length - located.length;
      if (noLoc) parts.push(`${state.scope === "area" ? "지도" : "반경 내"} ${located.length}곳 + 위치 정보 없음 ${noLoc}곳`);
      if (state.onlyFee && hiddenNoFee) parts.push(`가격 정보 없음 ${hiddenNoFee}곳 숨김`);
      if (state.onlyFee && hiddenSpecial) parts.push(`특강만 신고 ${hiddenSpecial}곳 숨김`);
    }
    $("#avgInfo").textContent = parts.join(" · ");
    $("#avgInfo").title = Display.STATS_TIP; // '보통'·'가운데 가격' 설명
    renderMarkers(located);
    updateRadiusLabel();
  }

  function select(id, { fromMap = false, userAction = true } = {}) {
    const prev = state.selectedId;
    const a = currentList.find((x) => x.id === id);
    if (!a) return;
    if (prev !== id) state.detailOpen = false;
    state.selectedId = id;
    const idx = currentList.indexOf(a);
    if (idx >= state.shown) { state.shown = idx + 1; renderList(); }
    document.querySelectorAll(".card").forEach((el) => el.classList.toggle("selected", +el.dataset.id === id));
    renderDetail();
    $("#detail").scrollTop = 0;
    if (clusterMode()) { renderMarkers(currentList); renderMarkerNote(); }
    else { refreshMarker(prev); refreshMarker(id); }
    if (fromMap) {
      document.querySelector(`.card[data-id="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    } else if (map && a.lat != null) {
      map.panTo(toLatLng(a));
    }
    if (a.lat != null) openPopup(a);
    else infoWindow?.close();
    if (userAction) document.body.classList.add("sheet-open"); // 데스크톱: 오른쪽 패널 위 시트 / 모바일: 하단 시트
  }

  // ── 관심 학원 ──
  function toggleFav(id) {
    const a = state.data.academies.find((x) => x.id === id);
    if (state.favorites.has(id)) {
      state.favorites.delete(id);
      toast("관심 학원에서 해제했어요.");
    } else if (a) {
      state.favorites.set(id, { id, name: a.name, address: a.address });
      if (Display.showFavFirstTip(store.get(LS_FAVTIP, false), true)) { // 처음 한 번만: 기록이 이 브라우저에만 남는다는 안내
        toast(Display.FAV_FIRST_TIP, 6000);
        store.set(LS_FAVTIP, true);
      } else toast(`'${a.name}'을(를) 관심 학원으로 등록했어요.`);
    }
    store.set(LS_FAV, [...state.favorites.values()]);
    updateNavCounts();
    if (state.view === "favorites") render({ keepPage: true });
    else {
      renderDetail();
      document.querySelectorAll(`[data-fav="${id}"]`).forEach((b) => {
        const on = state.favorites.has(id);
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on);
        b.innerHTML = ICON.heart(on);
      });
    }
  }

  // ── 비교함 ──
  // 비교함 전체 비우기 (비교 화면 위쪽 버튼): 확인 후 모두 빼고 비교 화면을 닫는다
  function clearCompare() {
    if (!state.compare.length) return;
    const other = state.compare.filter((id) => !academyById(id)).length; // 화면 숫자(지금 지역)와 다를 수 있어 함께 안내
    if (!confirm(`비교함에 담긴 ${state.compare.length}곳을 모두 뺄까요?${other ? ` (다른 지역 학원 ${other}곳 포함)` : ""}`)) return;
    state.compare = [];
    store.set(LS_CMP, state.compare);
    renderTray();
    renderDetail();
    renderList();
    updateNavCounts();
    closeOverlays(); // 연 버튼으로 포커스 복귀 (비교하기 버튼이 사라졌으면 상단 '교습비 비교' 탭)
    toast("비교함을 비웠어요.");
  }

  function toggleCompare(id) {
    if (inCompare(id)) {
      state.compare = state.compare.filter((x) => x !== id);
    } else {
      if (state.compare.length >= COMPARE_MAX) {
        const hidden = state.compare.filter((x) => !academyById(x)).length;
        toast(`비교는 최대 ${COMPARE_MAX}곳까지 담을 수 있어요.${hidden ? ` 다른 지역 학원 ${hidden}곳을 비교 화면에서 빼 주세요.` : ""}`);
        return;
      }
      state.compare.push(id);
    }
    store.set(LS_CMP, state.compare);
    renderTray();
    renderDetail();
    renderList();
    updateNavCounts();
    if (!$("#compareModal").hidden) renderCompare();
  }

  const academyById = (id) => state.data.academies.find((x) => x.id === id);

  function renderTray() {
    const tray = $("#compareTray");
    const list = state.compare.map(academyById).filter(Boolean);
    tray.hidden = list.length === 0;
    $("#trayItems").innerHTML = list.map((a) => `<span class="tray-item"><span>${esc(a.name)}</span><button type="button" data-cmp="${a.id}" aria-label="${esc(a.name)} 비교 해제">✕</button></span>`).join("")
      + (list.length < 2 ? '<span class="tray-hint">1곳 더 담으면 비교할 수 있어요</span>' : "");
    $("#trayOpen").disabled = list.length < 2;
    // 버튼에 담은 개수 (휴대폰에서는 이름 칩을 숨기고 이 버튼만 보여 준다)
    $("#trayOpen").innerHTML = `비교하기 <span class="tray-n">${list.length}</span>`;
    $("#trayOpen").setAttribute("aria-label", `비교하기 (${list.length}곳: ${list.map((a) => a.name).join(", ")})`);
    $("#trayOpen").title = list.length < 2 ? "1곳 더 담으면 비교할 수 있어요" : "";
    document.body.classList.toggle("has-tray", list.length > 0);
  }

  function updateNavCounts() {
    const set = (el, n) => { el.hidden = n === 0; el.textContent = n; };
    // 관심 학원도 비교함처럼 지금 지역에 있는 학원만 센다 (전체 목록은 마이페이지)
    const favHere = Display.splitByPresence([...state.favorites.keys()], (id) => Boolean(academyById(id))).present.length;
    set($("#navFavCount"), favHere);
    $("#navFavCount").title = favHere < state.favorites.size ? `지금 지역 ${favHere}곳 · 전체 ${state.favorites.size}곳` : "";
    set($("#navCompareCount"), Display.splitByPresence(state.compare, (id) => Boolean(academyById(id))).present.length); // 비교함 버튼과 같은 기준
  }

  // ── ⑤ 교습비 비교 ──
  function renderCompare() {
    const body = $("#compareBody");
    $("#cmpClearAll").hidden = state.compare.length === 0; // 담긴 학원이 있을 때만 (다른 지역 학원 포함)
    const list = state.compare.map(academyById).filter(Boolean)
      .map((a) => ({ ...a, distance: a.lat != null ? haversine(state.center, a) : null }));
    const missing = state.compare.length - list.length;
    // 다른 지역 학원: 현재 지역 데이터에 없어 표시할 수 없으니 비교함에서 뺄 수 있게
    const storageLine = storageLineHtml();
    const missingNote = missing ? `<p class="cmp-missing">다른 지역 학원 ${missing}곳은 지금 지역에서 볼 수 없어요. <button type="button" class="link-btn" data-action="drop-missing">비교함에서 빼기</button></p>` : "";

    if (list.length < 2) {
      body.innerHTML = `<div class="cmp-empty">
        <p><strong>비교할 학원을 2곳 이상 담아 주세요.</strong></p>
        <p>학원 카드의 <b>+ 비교</b> 또는 상세정보의 <b>비교하기</b> 버튼으로 최대 ${COMPARE_MAX}곳까지 담을 수 있어요.</p>
        ${missingNote}
        ${storageLine}
      </div>`;
      return;
    }

    // 비교 과목: 모든 학원에 공통인 과목을 우선 선택
    const allSubjects = [...new Set(list.flatMap((a) => a.subjects))];
    const common = allSubjects.filter((s) => list.every((a) => a.subjects.includes(s)));
    if (state.cmpSubject === null || (state.cmpSubject && !allSubjects.includes(state.cmpSubject))) {
      state.cmpSubject = common[0] ?? "";
    }
    const subject = state.cmpSubject;
    const gradeSet = new Set(state.cmpGrade ? [state.cmpGrade] : []);

    const cols = list.map((a) => {
      const items = coursesForSubject(a, subject, feeItemsFor(a, gradeSet));
      const p = Display.repPrice(items); // 목록과 같은 대표 가격: 정규 과정 중앙값
      return {
        a, items, p,
        hasSubject: !subject || a.subjects.includes(subject),
      };
    });
    const maxFee = Math.max(...cols.map((c) => c.p?.rep ?? 0), 1);

    // 안내: 노란 박스 하나 (정보 갱신일이 1년 넘게 차이 나면 한 줄 추가)
    const notes = Display.compareNotes(list.map((a) => a.feeUpdatedAt));

    const subjectOpts = ["", ...allSubjects].map((s) =>
      `<button type="button" class="chip${s === subject ? " active" : ""}" data-cmp-subject="${esc(s)}">${s ? esc(s) + (common.includes(s) ? "" : " *") : "전체 과정"}</button>`).join("");
    const gradeOpts = ["", ...GRADES].map((g) =>
      `<button type="button" class="chip${g === state.cmpGrade ? " active" : ""}" data-cmp-grade="${esc(g)}">${g ? esc(g) : "전체 학년"}</button>`).join("");

    // 비교 항목: 표(태블릿·데스크톱)와 학원별 카드(휴대폰)가 같은 정의를 쓴다
    const NO = '<span class="no-data">정보 없음</span>';
    const ROWS = [
      { th: `월 교습비${subject ? `<br><small>(${esc(subject)})</small>` : ""}`, key: "fee", fn: (c) => (c.p == null ? NO
        : `<div class="cmp-fee">${won(c.p.rep)}<small>원</small></div>
           <div class="cmp-range">${c.p.n > 1 && c.p.hi > c.p.lo ? `${man(c.p.lo)}~${man(c.p.hi)} · ` : ""}과정 ${c.p.n}개</div>
           <div class="cmp-bar" aria-hidden="true"><span style="width:${Math.round((c.p.rep / maxFee) * 100)}%"></span></div>`) },
      { th: "교습과정", fn: (c) => (c.items.length
        ? `<ul class="cmp-courses">${c.items.slice(0, 4).map((f) => `<li><span>${esc(f.name)}</span><b>${won(f.fee)}</b></li>`).join("")}${c.items.length > 4 ? `<li><span>외 ${c.items.length - 4}개</span></li>` : ""}</ul>`
        : NO) },
      { th: "교습과목", fn: (c) => `${esc(c.a.subjects.join("·") || "정보 없음")}${subject && !c.hasSubject ? '<br><span class="diff">비교 과목 아님</span>' : ""}` },
      { th: "대상 학년", fn: (c) => esc(c.a.grades.join("·") || "정보 없음") },
      { th: "학원 유형", fn: (c) => esc(c.a.type ?? "정보 없음") },
      { th: "거리", fn: (c) => (c.a.distance != null ? fmtDist(c.a.distance) : NO) },
      { th: "교육청 자료 날짜", fn: (c) => (c.a.feeUpdatedAt ? esc(updatedText(c.a.feeUpdatedAt)) : NO) },
      { th: "정원", fn: (c) => (c.a.capacity ? `${c.a.capacity}명` : NO) },
    ];
    const head = (c) => `
      <div class="art">${art(subject || c.a.subjects[0] || "기타", `m${c.a.id}`)}</div>
      <div class="name">${esc(c.a.name)}</div>
      <button type="button" class="link-btn rm" data-cmp="${c.a.id}">비교에서 빼기</button>`;
    body.innerHTML = `
      <div class="cmp-controls"><span class="lbl">비교 과목</span>${subjectOpts}</div>
      <div class="cmp-controls"><span class="lbl">대상 학년</span>${gradeOpts}</div>
      ${missingNote}
      <div class="cmp-warn" role="note">${notes.map((n) => `<span class="sent">${esc(n)}</span>`).join("")}</div>
      ${storageLine}
      ${allSubjects.some((s) => !common.includes(s)) ? '<p class="pop-note">* 표시 과목은 일부 학원에만 있는 과목이에요.</p>' : ""}
      <div class="cmp-scroll">
        <table class="cmp-table">
          <thead><tr><th></th>${cols.map((c) => `<th><div class="cmp-col-head">${head(c)}</div></th>`).join("")}</tr></thead>
          <tbody>${ROWS.map((r) => `<tr><th>${r.th}</th>${cols.map((c) => `<td>${r.fn(c)}</td>`).join("")}</tr>`).join("")}</tbody>
        </table>
      </div>
      <div class="cmp-cards">
        ${cols.map((c) => `
          <section class="cmp-card" aria-label="${esc(c.a.name)}">
            <div class="cmp-col-head cmp-card-head">${head(c)}</div>
            <dl>${ROWS.map((r) => `<div class="cmp-card-row${r.key === "fee" ? " fee" : ""}"><dt>${r.th}</dt><dd>${r.fn(c)}</dd></div>`).join("")}</dl>
          </section>`).join("")}
      </div>`;
  }

  function openCompare() {
    if ($("#compareModal").hidden) returnFocus.compare = document.activeElement; // 닫으면 여기로
    // 목록에서 고른 과목·학년(1개일 때)을 비교 화면에도 그대로 → 목록과 같은 가격으로 비교
    state.cmpSubject = state.subjects.size === 1 ? [...state.subjects][0] : null;
    state.cmpGrade = state.grades.size === 1 ? [...state.grades][0] : "";
    renderCompare();
    $("#compareModal").hidden = false;
    setNavActive("compare");
    focusLater($('#compareModal [data-close="compareModal"]')); // 모달 안으로 포커스
  }

  // ── 마이페이지 ──
  function renderMyPage() {
    const favs = [...state.favorites.values()];
    const here = new Set(state.data.academies.map((a) => a.id));
    $("#myBody").innerHTML = `
      <div class="storage-note" id="storageNote" tabindex="-1" role="note" aria-label="기록 저장 안내">
        ${Display.STORAGE_NOTE_LINES.map((l) => `<p>${esc(l)}</p>`).join("")}
      </div>
      <div class="my-stats">
        <button type="button" class="my-stat" data-goto="favorites"><b>${favs.length}</b><span>관심 학원</span></button>
        <button type="button" class="my-stat" data-goto="compare"><b>${state.compare.length}</b><span>비교함</span></button>
      </div>
      <div>
        <h4 class="plan-section-title">관심 학원 목록</h4>
        ${favs.length ? `<ul class="my-list">${favs.map((f) => `
          <li class="${here.has(f.id) ? "" : "off"}">
            <button type="button" class="link-btn my-fav-name" data-fav-open="${f.id}" title="이 학원 보기">${esc(f.name)}</button>${here.has(f.id) ? "" : ` <small>(다른 지역${(() => { const r = Display.regionFromAddress(f.address, state.catalog?.offices); return r ? ` · ${esc(r.sigun)}` : ""; })()})</small>`}
            <button type="button" class="link-btn" data-fav="${f.id}">해제</button>
          </li>`).join("")}</ul>` : '<p class="plan-text">등록한 관심 학원이 없어요.</p>'}
      </div>
      <div class="my-transfer">
        <h4 class="plan-section-title">관심 학원 옮기기</h4>
        <div class="my-transfer-btns">
          <button type="button" class="btn btn-light" data-fav-file="export"${favs.length ? "" : " disabled"}>관심 학원 내보내기(CSV 파일)</button>
          <button type="button" class="btn btn-light" data-fav-file="import">가져오기</button>
        </div>
        <p class="my-transfer-msg" id="favFileMsg" role="status"></p>
      </div>
      <div class="my-clear">
        <button type="button" class="link-btn" data-clear-store="recent">최근 검색 기록 지우기</button>
        <button type="button" class="link-btn" data-clear-store="all">저장한 정보 모두 지우기</button>
      </div>
      <p class="plan-foot">학원 데이터: NEIS 학원교습소정보${state.data.meta ? ` (조회 ${fmtDateTime(state.data.meta.fetchedAt)})` : ""}.</p>`;
  }

  // ── 네비게이션 ──
  // ── 키보드 포커스 도우미 ──
  const canFocus = (el) => Boolean(el && el.isConnected && el.getClientRects().length && !el.closest("[hidden], [inert]"));
  const focusablesIn = (root) => [...root.querySelectorAll(Display.FOCUSABLE_SEL)].filter(canFocus);
  const focusLater = (el) => requestAnimationFrame(() => { if (canFocus(el)) el.focus(); });
  // 닫을 때 돌아갈 곳 (연 버튼). 없어졌으면 대신 갈 곳
  const returnFocus = { compare: null, mypage: null, plan: null };
  function restoreFocus(key, fallback) {
    const el = canFocus(returnFocus[key]) ? returnFocus[key] : fallback;
    returnFocus[key] = null;
    focusLater(el);
  }
  const focusLost = () => !document.activeElement || document.activeElement === document.body;

  function setNavActive(key) {
    document.querySelectorAll(".nav-link").forEach((b) => {
      const on = b.dataset.view === key;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); // 화면 읽기: 현재 탭
    });
  }
  function closeMyPanel({ restore = true } = {}) {
    if ($("#myPanel").hidden) return;
    $("#myPanel").hidden = true;
    setNavActive(state.view);
    if (restore) restoreFocus("mypage", $('.nav-link[data-view="mypage"]'));
  }
  function closeOverlays() {
    const cmpWasOpen = !$("#compareModal").hidden;
    $("#compareModal").hidden = true;
    closeMyPanel({ restore: false });
    setNavActive(state.view);
    if (cmpWasOpen) restoreFocus("compare", $('.nav-link[data-view="compare"]')); // 연 버튼으로 복귀
  }
  function go(view) {
    if (view === "compare") { $("#myPanel").hidden = true; openCompare(); return; }
    if (view === "mypage") {
      $("#planPanel").hidden = true;
      renderMyPage();
      if ($("#myPanel").hidden) returnFocus.mypage = document.activeElement;
      $("#myPanel").hidden = false;
      setNavActive("mypage");
      focusLater($('#myPanel [data-close="myPanel"]')); // 패널 안으로 포커스
      return;
    }
    closeOverlays();
    $("#planPanel").hidden = true;
    if (state.view !== view) {
      state.view = view;
      state.selectedId = null;
      infoWindow?.close();
      render();
    }
    setNavActive(view);
  }
  document.querySelectorAll("[data-view]").forEach((el) => el.addEventListener("click", (e) => {
    e.preventDefault();
    go(el.dataset.view);
  }));

  // ── 공공 API 데이터 로드 (/api/academies) ──
  let loadController = null;
  let loadedKey = null;
  // 서버리스(반경 근처만 좌표 변환)에서 기준 위치·반경이 바뀌면, 새 범위의 학원 위치를 준비하도록 다시 요청
  let nearbySent = null; // 마지막으로 서버에 보낸 기준 위치·반경
  function refreshNearby() {
    const g = state.data.meta?.geocode;
    if (!g?.nearby || !(g.deferred > 0) || state.scope !== "radius" || state.data.status === "loading" || state.centerPending) return;
    const moved = !nearbySent?.lat || haversine(nearbySent, state.center) > 0.5;
    if (moved || state.radius > (nearbySent.radius ?? 0)) loadAcademies(state.region, { force: true, silent: true });
  }

  async function loadAcademies(region, { force = false, silent = false } = {}) {
    const key = `${region.atpt}:${region.sigun}`;
    updateSearchCurrent();
    if (loadedKey !== key) state.pinnedId = null;
    if (!force && loadedKey === key && state.data.status !== "error") { render(); return; }
    loadController?.abort();
    loadController = new AbortController();
    const firstLoad = loadedKey !== key;
    if (!silent) {
      state.data = { status: "loading", academies: [], meta: null, error: null };
      render();
    }
    try {
      const qs = new URLSearchParams({ atpt: region.atpt, sigun: region.sigun });
      // 기준 위치(약 100m 단위)·반경: 서버리스 서버가 이 근처 학원 주소만 좌표로 바꾸는 데 씀 (저장하지 않음)
      if (state.scope === "radius" && !state.centerPending) {
        qs.set("lat", state.center.lat.toFixed(3)); qs.set("lng", state.center.lng.toFixed(3)); qs.set("radius", String(state.radius));
        nearbySent = { lat: state.center.lat, lng: state.center.lng, radius: state.radius };
      } else nearbySent = { lat: null, lng: null, radius: null };
      const res = await Display.timeoutFetch(`/api/academies?${qs}`, { signal: loadController.signal, timeoutMs: Display.TIMEOUTS.data });
      const body = await res.json().catch(() => ({}));
      if (!res.ok && silent) { scheduleGeoPoll(); return; } // 진행 상황 갱신 실패: 보고 있는 목록 유지
      if (!res.ok) {
        state.data = { status: "error", academies: [], meta: null,
          error: Display.safeMessage(body.error, Display.USER_MSG.data) }; // 서버의 한국어 안내만, 코드·영어 원문은 대체
        loadedKey = null;
      } else {
        const { academies, ...meta } = body;
        state.data = { status: body.status, academies, meta, error: null };
        loadedKey = key;
        // 지역 목록에 중심 좌표가 아직 없어 기준점을 못 정했으면, 서버가 함께 보낸 그 지역 좌표로 정한다
        if (state.centerPending && body.center && body.region?.sigun === state.region.sigun && body.region?.atpt === state.region.atpt) {
          state.center = { lat: body.center.lat, lng: body.center.lng };
          state.centerPending = false;
          state.regionLabel = `${areaLabel()} · ${state.centerLabel}`;
          updateSearchCurrent();
          drawRadius(true);
        }
      }
    } catch (err) {
      if (err.name === "AbortError") return; // 다른 지역을 열어 이전 요청을 취소한 경우
      if (silent) { scheduleGeoPoll(); return; }
      console.warn("[학원 데이터]", err);
      state.data = { status: "error", academies: [], meta: null,
        error: err.name === "TimeoutError" ? Display.USER_MSG.timeout : Display.USER_MSG.network };
      loadedKey = null;
    }
    buildTypeChips();
    render({ keepPage: silent });
    // 지역 전체 모드에서 처음 불러왔으면 학원 분포에 맞게 지도 범위 조정
    if (firstLoad && state.scope === "area" && map) fitArea();
    if (pendingPickId != null) { const pid = pendingPickId; pendingPickId = null; if (academyById(pid)) pickAcademy(pid); }
    scheduleGeoPoll();
  }

  // ── 필터 UI ──
  function buildChips(container, items, set) {
    const el = $(container);
    el.innerHTML = ["전체", ...items].map((v) => `<button type="button" class="chip" data-value="${esc(v)}">${esc(v)}</button>`).join("");
    syncChips(el, set);
  }
  function syncChips(el, set) {
    el.querySelectorAll(".chip").forEach((c) => {
      const v = c.dataset.value;
      const on = v === "전체" ? set.size === 0 : set.has(v);
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", on);
    });
  }
  function bindChips(container, set) {
    $(container).addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      const v = btn.dataset.value;
      if (v === "전체") set.clear();
      else set.has(v) ? set.delete(v) : set.add(v);
      syncChips($(container), set);
      render();
    });
  }
  // 학원 유형: 실제 데이터에 있는 값으로만 만든다
  function buildTypeChips() {
    const types = [...new Set(state.data.academies.map((a) => a.type).filter(Boolean))].sort();
    for (const t of [...state.types]) if (!types.includes(t)) state.types.delete(t);
    buildChips("#typeChips", types.length ? types : [], state.types);
    if (!types.length) $("#typeChips").insertAdjacentHTML("beforeend", '<p class="pop-note">유형 정보가 있는 학원이 없어요.</p>');
  }

  function closePopovers(except) {
    document.querySelectorAll(".popover").forEach((p) => {
      if (p !== except) p.hidden = true;
      p.parentElement.querySelector("[data-pop]")?.setAttribute("aria-expanded", String(!p.hidden)); // 화면 읽기: 열림·닫힘
    });
  }
  $(".filter-bar").addEventListener("click", (e) => {
    const clear = e.target.closest("[data-clear]");
    if (clear) {
      e.stopPropagation();
      const k = clear.dataset.clear;
      if (k === "subject") { state.subjects.clear(); syncChips($("#subjectChips"), state.subjects); }
      if (k === "grade") { state.grades.clear(); syncChips($("#gradeChips"), state.grades); }
      if (k === "type") { state.types.clear(); syncChips($("#typeChips"), state.types); }
      if (k === "fee") {
        state.feeMin = 0; state.budget = BUDGET_UNLIMITED;
        $("#feeMinRange").value = 0; $("#budgetRange").value = BUDGET_UNLIMITED;
      }
      const chipOfClear = clear.closest(".pop-wrap")?.querySelector("[data-pop]");
      const byKeyboard = document.activeElement === clear;
      closePopovers();
      render();
      if (byKeyboard) focusLater(chipOfClear); // ✕ 버튼이 사라져도 포커스는 그 칩으로
      return;
    }
    const chip = e.target.closest("[data-pop]");
    if (!chip) return;
    const pop = $(`#pop-${chip.dataset.pop}`);
    closePopovers(pop);
    pop.hidden = !pop.hidden;
    chip.setAttribute("aria-expanded", String(!pop.hidden));
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".pop-wrap")) closePopovers(); });
  // Esc: 맨 위에 열린 것 하나만 닫고, 연 버튼으로 포커스를 돌려준다
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const pop = [...document.querySelectorAll(".popover")].find((p) => !p.hidden);
    if (pop) { closePopovers(); pop.parentElement.querySelector("[data-pop]")?.focus(); return; }
    if (!$("#compareModal").hidden) { closeOverlays(); return; }
    if (document.body.classList.contains("sheet-open")) { document.body.classList.remove("sheet-open"); return; }
    if (!$("#planPanel").hidden) { $("#planClose").click(); return; }
    if (!$("#myPanel").hidden) closeMyPanel();
  });
  // 비교 화면(모달)이 열려 있으면 Tab이 모달 안에서만 돈다
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || $("#compareModal").hidden) return;
    const items = focusablesIn($("#compareModal"));
    const i = Display.trapIndex(items.indexOf(document.activeElement), items.length, e.shiftKey);
    if (i >= 0) { e.preventDefault(); items[i].focus(); }
  });

  function setRadius(km) {
    state.radius = km;
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      const on = +b.dataset.value === km;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on);
    });
  }

  // ── 지역 선택 (전국 17개 시도교육청 · 시군구) ──
  // 기준 위치(지도 중심)와 조회 지역(NEIS 시도교육청+시군구)을 함께 바꾼다.
  // center가 없으면 시군구 중심 좌표 → 시도 중심 좌표 순으로 사용한다.
  function regionCenter(atpt, sigun) {
    const o = state.catalog?.offices.find((x) => x.code === atpt);
    const r = o?.regions.find((x) => x.sigun === sigun);
    if (r?.lat != null) return { lat: r.lat, lng: r.lng, approx: false };
    if (o?.lat != null) return { lat: o.lat, lng: o.lng, approx: true };
    return null;
  }

  let areaSeq = 0; // 지역을 바꿀 때마다 증가 — 늦게 끝난 자동 위치 찾기가 사용자가 고른 지역을 덮어쓰지 않게
  function setArea(region, { center = null, centerLabel = null } = {}) {
    areaSeq++;
    store.set(LS_LAST_AREA, { atpt: region.atpt, sigun: region.sigun }); // 다음 방문 때 이 지역부터
    const c = center ?? regionCenter(region.atpt, region.sigun);
    // 시군구를 고르면 지역 전체 검색, 특정 위치(동·현 위치)를 고르면 그 위치 기준 반경 검색
    state.scope = center ? "radius" : "area";
    state.region = { atpt: region.atpt, sigun: region.sigun };
    state.selectedId = null;
    infoWindow?.close();
    state.centerPending = !c; // 좌표가 아직 없으면 학원 데이터와 함께 받는다 (서버리스 첫 방문 등)
    if (c) {
      state.center = { lat: c.lat, lng: c.lng };
      state.centerLabel = centerLabel ?? (c.approx ? `${areaLabel()} (시도 중심)` : `${region.sigun} 중심`);
    } else {
      state.centerLabel = `${region.sigun} 중심`; // 이전 지역의 '○○동 기준'이 남지 않게
    }
    state.regionLabel = `${areaLabel()} · ${state.centerLabel}`;
    updateSearchCurrent();
    drawRadius(true);
    loadAcademies(state.region);
    refreshNearby(); // 같은 지역 안에서 기준 위치만 바뀐 경우
  }

  let catalogReady = Promise.resolve();
  async function loadCatalog() {
    try {
      const res = await fetch("/api/regions");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "지역 목록을 불러오지 못했어요.");
      state.catalog = body;
      updateSearchCurrent();
    } catch (err) {
      console.warn("[지역 목록]", err);
      $("#searchMsg").textContent = Display.USER_MSG.catalog;
    }
  }

  // 지역 검색: 빠른 위치(동) → 시도+시군구 → 시군구 이름 순으로 찾는다
  function findArea(input) {
    const q = norm(input);
    // 빠른 위치: 동 이름(괄호 안 별칭 포함)으로만 찾는다. 예) 마두, 마두동, 고양시 마두동, 후곡
    const lmKeys = (l) => {
      const last = l.name.split(" ").pop();
      const inner = last.match(/\((.*)\)/)?.[1];
      return [norm(last.replace(/\(.*\)/, "")), inner ? norm(inner) : null].filter(Boolean);
    };
    const lm = LANDMARKS.find((l) => q === norm(l.name) || lmKeys(l).some((k) => (q.length >= 2 && k.startsWith(q)) || q.endsWith(k)));
    if (lm) return { hits: [{ atpt: lm.atpt, sigun: lm.sigun, center: { lat: lm.lat, lng: lm.lng }, centerLabel: lm.name.split(" ").pop() }] };
    if (!state.catalog) return { hits: [] };
    const all = state.catalog.offices.flatMap((o) => o.regions.map((r) => ({ o, r })));
    const exact = all.filter(({ o, r }) => q === norm(o.name + r.sigun) || q === norm(o.fullName + r.sigun));
    if (exact.length) return { hits: exact.map(({ o, r }) => ({ atpt: o.code, sigun: r.sigun })) };
    // 시도 이름이 들어 있으면 그 시도 안에서만 찾는다
    const sido = state.catalog.offices.find((o) => q.startsWith(norm(o.fullName)) || q.startsWith(norm(o.name)));
    const pool = sido ? all.filter(({ o }) => o === sido) : all;
    const rest = sido ? q.replace(norm(sido.fullName), "").replace(norm(sido.name), "") : q;
    if (!rest && sido) {
      // 시도 이름만 입력: 같은 이름의 시(예: 제주 → 제주시)가 있으면 그곳, 없으면 목록 첫 시군구
      const same = sido.regions.find((r) => norm(r.sigun).startsWith(norm(sido.name)));
      return { hits: [{ atpt: sido.code, sigun: (same ?? sido.regions[0])?.sigun, sidoOnly: true }] };
    }
    // 일치 정도 순: 같은 이름 → 앞부분 일치 → 입력 안에 포함 (예: '강남구'가 '남구'에 걸리지 않도록)
    const tiers = [
      pool.filter(({ r }) => norm(r.sigun) === rest),
      pool.filter(({ r }) => rest.length >= 2 && norm(r.sigun).startsWith(rest)),
      pool.filter(({ r }) => rest.startsWith(norm(r.sigun))),
    ];
    const hits = tiers.find((t) => t.length) ?? [];
    return { hits: hits.map(({ o, r }) => ({ atpt: o.code, sigun: r.sigun, label: `${o.name} ${r.sigun}` })) };
  }

  // 지역 검색어로 바로 이동 (드롭다운에 고를 항목이 없을 때 Enter): 찾으면 true
  function submitRegionQuery(raw) {
    const msg = $("#searchMsg");
    if (!raw) return false;
    const { hits } = findArea(raw);
    if (!hits.length) return false;
    if (hits.length > 1) {
      msg.textContent = `같은 이름의 지역이 ${hits.length}곳 있어요: ${hits.slice(0, 6).map((h) => h.label).join(", ")}${hits.length > 6 ? " …" : ""}. 시도를 함께 입력해 주세요.`;
      return true;
    }
    msg.textContent = "";
    if (state.view !== "explore") go("explore");
    const h = hits[0];
    setArea(h, { center: h.center ?? null, centerLabel: h.centerLabel ?? null });
    return true;
  }

  // 현 위치 → 지역: 서버(NAVER Reverse Geocoding)가 위치가 속한 시군구를 알려 준다.
  // 서버가 답하지 못하면(키·한도·네트워크) 예전처럼 가장 가까운 시군구 중심으로 대신 고른다 (경계 근처는 틀릴 수 있음)
  async function regionAt(here) {
    try {
      const q = `lat=${here.lat.toFixed(3)}&lng=${here.lng.toFixed(3)}`; // 약 100m 단위로만 보냄
      const res = await Display.timeoutFetch(`/api/locate?${q}`, { timeoutMs: Display.TIMEOUTS.locate });
      const b = await res.json();
      if (res.ok && b.atpt && b.sigun) return { atpt: b.atpt, sigun: b.sigun, exact: true };
      if (b.status === "outside") return { outside: true };
    } catch { /* 아래 대체 방법 */ }
    await catalogReady;
    // 시군구 중심 좌표가 대부분(90% 이상) 있을 때만 '가장 가까운 시군구'로 대신 고른다.
    // 일부만 있으면(서버리스처럼 연 지역만 좌표가 있는 경우) 엉뚱한 지역이 뽑히므로 추측하지 않음
    const regions = (state.catalog?.offices ?? []).flatMap((o) => o.regions);
    if (!regions.length || regions.filter((r) => r.lat != null).length / regions.length < 0.9) return null;
    const nearest = (state.catalog?.offices ?? [])
      .flatMap((o) => o.regions.filter((r) => r.lat != null).map((r) => ({ atpt: o.code, sigun: r.sigun, d: haversine(here, r) })))
      .sort((a, b) => a.d - b.d)[0];
    return nearest ? { atpt: nearest.atpt, sigun: nearest.sigun, exact: false } : null;
  }

  // 현 위치: 위치를 그대로 기준점(반경 검색)으로 쓰고, 조회 지역은 위치가 속한 시군구
  // auto: 첫 화면에서 자동 실행 (이미 위치 권한을 허용한 경우만). 실패하면 onFail로 넘기고 오류 문구는 띄우지 않음
  // auto: 첫 화면에서 자동 실행. 실패해도 지금 보이는 지역을 그대로 두고 짧게만 알림
  // ask: 권한을 처음 묻는 경우 — 권한 창이 뜨기 전에 위치를 어디에 쓰는지 먼저 안내
  function useMyLocation({ auto = false, onFail = null, ask = false } = {}) {
    const msg = $("#searchMsg");
    // 자동 실행이 실패하면 짧게 알리고 보이는 지역(마지막 지역 또는 기본 지역)을 유지 — 실패한 결과로 마지막 지역을 덮어쓰지 않음
    const fail = (text) => { msg.textContent = text; onFail?.(); };
    if (!navigator.geolocation) return fail(Display.USER_MSG.geoUnsupported);
    const seq = areaSeq;
    msg.textContent = auto && !ask ? Display.USER_MSG.geoAuto : Display.USER_MSG.geoNotice;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (auto) msg.textContent = Display.USER_MSG.geoAuto;
        const r = await regionAt(here);
        if (auto && seq !== areaSeq) { msg.textContent = ""; return; } // 기다리는 사이 사용자가 다른 지역을 골랐으면 그대로 둠
        if (!r || r.outside) return fail(r?.outside ? Display.USER_MSG.geoOutside : auto ? Display.USER_MSG.geoAutoFail : Display.USER_MSG.geoNoRegion);
        if (state.view !== "explore") go("explore");
        setArea(r, { center: here, centerLabel: "현 위치" });
        msg.textContent = r.exact
          ? `현 위치가 있는 '${areaLabel()}' 학원을 보여 드려요.`
          : `현 위치에서 가장 가까운 시군구 중심 기준으로 '${areaLabel()}' 데이터를 보여 드려요. 경계 근처라면 지역을 직접 검색해 주세요.`;
      },
      (err) => {
        if (auto && seq !== areaSeq) { msg.textContent = ""; return; }
        // 권한 거부 → 권한 안내, 그 밖(시간 초과·위치 못 잡음) → 다시 시도 안내
        fail(err?.code === 1 ? (auto ? Display.USER_MSG.geoAutoDenied : Display.USER_MSG.geoDenied) : Display.USER_MSG.geoAutoFail);
      },
      { timeout: 10_000, maximumAge: 10 * 60_000 }
    );
  }

  // 첫 화면 지역: 이용자의 현 위치 기준
  // ① 위치 권한을 이미 허용했으면 바로 현 위치 지역으로 연다
  // ② 처음 온 사람(아직 묻지 않음)은 먼저 마지막 지역(없으면 기본 지역)을 보여 주고, 곧바로 위치 권한을 물어 허용하면 현 위치 지역으로 바꾼다
  //    (권한 창에 답하지 않아도 화면이 비지 않게)
  // ③ 예전에 거부했으면 다시 묻지 않고 마지막 지역(없으면 기본 지역)
  async function startArea() {
    const seq = areaSeq;
    const fallback = async () => {
      await catalogReady;
      if (seq !== areaSeq) return; // 그사이 사용자가 지역을 골랐으면 그대로
      const saved = store.get(LS_LAST_AREA, null);
      const valid = saved && state.catalog?.offices.some((o) => o.code === saved.atpt && o.regions.some((r) => r.sigun === saved.sigun));
      const isDefault = saved && saved.atpt === DEFAULT_REGION.atpt && saved.sigun === DEFAULT_REGION.sigun;
      if (valid && !isDefault) setArea(saved);
      else loadAcademies(state.region); // 기본 지역 (마두동 기준)
    };
    let perm = "prompt";
    try { perm = (await navigator.permissions?.query({ name: "geolocation" }))?.state ?? "prompt"; } catch { /* 권한 확인을 지원하지 않는 브라우저: 물어봄 */ }
    if (!navigator.geolocation || perm === "denied") return fallback();
    if (perm === "granted") return useMyLocation({ auto: true, onFail: fallback });
    await fallback();                             // 먼저 보여 주고
    useMyLocation({ auto: true, ask: true });     // 위치 권한을 물음 (허용하면 현 위치 지역으로)
  }

  buildChips("#subjectChips", SUBJECTS, state.subjects);
  buildChips("#gradeChips", GRADES, state.grades);
  buildChips("#typeChips", [], state.types);
  bindChips("#subjectChips", state.subjects);
  bindChips("#gradeChips", state.grades);
  bindChips("#typeChips", state.types);

  // 교습비 범위 (최소 ≤ 최대 유지)
  $("#feeMinRange").addEventListener("input", (e) => {
    state.feeMin = +e.target.value;
    if (state.budget < BUDGET_UNLIMITED && state.feeMin >= state.budget) {
      state.budget = Math.min(state.feeMin + 5, BUDGET_UNLIMITED);
      $("#budgetRange").value = state.budget;
    }
    render();
  });
  $("#budgetRange").addEventListener("input", (e) => {
    state.budget = +e.target.value;
    if (state.budget < BUDGET_UNLIMITED && state.feeMin >= state.budget) {
      state.feeMin = Math.max(state.budget - 5, 0);
      $("#feeMinRange").value = state.feeMin;
    }
    render();
  });

  $("#scopeSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.scope = b.dataset.scope;
    render();
    drawRadius(true);
    refreshNearby();
  });
  $("#radiusSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.scope = "radius"; // 반경을 고르면 반경 검색으로 전환
    setRadius(+b.dataset.value);
    render();
    drawRadius(true);
    refreshNearby();
  });

  $("#sortSelect").addEventListener("change", (e) => {
    state.sort = e.target.value;
    render();
  });

  $("#onlyFeeToggle").addEventListener("change", (e) => {
    state.onlyFee = e.target.checked;
    render();
  });
  // ── 통합 검색 (지역 + 학원 이름) ──
  // 지역: 빠른 위치(동) · 시군구 / 학원: 현재 지역의 서비스 대상 학원 전체 (토글·과목 필터와 무관)
  const NAME_MAX = 10, REGION_MAX = 6, RECENT_MAX = 3;
  const LS_RECENT = "hb.recent.v1";
  const ICON_CLOCK = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 8v4.5l3 2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  const ICON_BUILDING = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 20V6.5L12 4l7 2.5V20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 9h1.5M13.5 9H15M9 12.5h1.5M13.5 12.5H15M10 20v-3.5h4V20M3.5 20h17" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  const nameKey = (s) => String(s ?? "").replace(/\s+/g, "").toLowerCase(); // 띄어쓰기 무시
  const searchInput = $("#searchInput");
  const searchPanel = $("#searchPanel");
  let searchRuns = [];      // 드롭다운의 선택 가능한 행 → 실행 함수
  let searchActive = -1;
  let pendingPickId = null; // 최근 검색에서 다른 지역의 학원을 고르면, 그 지역을 불러온 뒤 선택

  // 평소(입력 전)에는 현재 조회 지역을 표시
  function updateSearchCurrent() {
    $("#searchCurrent").textContent = `${areaLabel()} · ${state.centerLabel} 기준`;
  }

  // 일치하는 글자 강조 (띄어쓰기를 무시하고 찾은 위치를 원래 문자열 위치로 되돌려 표시)
  function hl(text, q) {
    const t = String(text ?? ""), k = nameKey(q);
    if (!k) return esc(t);
    const idx = [];
    for (let i = 0; i < t.length; i++) if (!/\s/.test(t[i])) idx.push(i);
    const at = idx.map((i) => t[i]).join("").toLowerCase().indexOf(k);
    if (at < 0) return esc(t);
    const from = idx[at], to = idx[at + k.length - 1] + 1;
    return `${esc(t.slice(0, from))}<mark>${esc(t.slice(from, to))}</mark>${esc(t.slice(to))}`;
  }

  // ── 전국 동 목록 (/api/dongs: NEIS 상세주소의 법정동 · 읍면, 학원 수 포함) — 검색창을 처음 쓸 때 한 번 불러온다
  let DONGS = null, dongsLoading = null;
  function loadDongs() {
    if (DONGS || dongsLoading) return dongsLoading;
    dongsLoading = fetch("/api/dongs").then((r) => (r.ok ? r.json() : null)).then((b) => {
      const i = Object.fromEntries((b?.fields ?? []).map((f, n) => [f, n]));
      DONGS = (b?.items ?? []).map((v) => ({ atpt: v[i.atpt], sigun: v[i.sigun], gu: v[i.gu], dong: v[i.dong], edu: v[i.edu], dkey: nameKey(v[i.dong]) }));
      if (searchPanel && !searchPanel.hidden) renderSearchPanel();
    }).catch(() => { DONGS = []; });
    return dongsLoading;
  }
  // 행정동 표기 → 법정동: '서현1동' → '서현동' (원래 표기와 둘 다 비교)
  const dongVariants = (t) => [...new Set([t, t.replace(/(\D)\d+동$/, "$1동")])];

  // ── 목록에 없는 검색어: NAVER Geocoding으로 보완 ──
  // 입력 중에는 호출하지 않고, 결과가 0개인 상태에서 Enter를 눌렀을 때만 검색어별로 한 번 호출한다
  const placeCache = new Map(); // 검색어 → 결과 | null
  let placePending = null;
  const placeEligible = (q) => q.length >= 2 && !/[ㄱ-ㅎㅏ-ㅣ]/.test(q); // 자모가 섞인 입력 중 글자는 제외
  const sidoKey = (s) => { const m = String(s).match(/^(충청|전라|경상)(남|북)도$/); return m ? m[1][0] + m[2] : String(s).slice(0, 2); };
  // 지오코딩 결과(시도·시군구)를 NEIS 지역 목록의 시도교육청·시군구로 맞춘다
  function regionOfPlace(p) {
    const o = state.catalog?.offices.find((x) => x.fullName === p.sido || x.name === sidoKey(p.sido));
    const toks = String(p.sigungu).split(/\s+/);
    const r = o?.regions.find((x) => toks.includes(x.sigun) || p.sigungu.startsWith(x.sigun.replace(/\(.*\)/, "")));
    return o && r ? { o, r } : null;
  }
  // 지도 검색 결과 → NEIS 지역과 맞춘 후보 목록 (예전 캐시는 results 없이 첫 결과만 있음)
  const placeOptions = (p) => (p ? (Array.isArray(p.results) && p.results.length ? p.results : [p]) : [])
    .map((r) => ({ p: r, m: regionOfPlace(r) })).filter((x) => x.m);
  function goPlace({ p, m }, q) {
    const label = p.dong || q;
    const rec = { type: "place", atpt: m.o.code, sigun: m.r.sigun, lat: p.lat, lng: p.lng, label, sub: p.address };
    recentAdd(rec);
    goRecent(rec);
  }
  // 장소 검색 요청: 결과(ok)·없음(none)만 기억하고, 연결 끊김·서버 오류(retry)는 기억하지 않는다
  const placeRetry = new Set(); // 연결 문제로 실패한 검색어 (드롭다운에 다시 시도 안내)
  async function fetchPlace(q) {
    let r;
    try {
      const res = await fetch(`/api/place?q=${encodeURIComponent(q)}`);
      r = { ok: res.ok, body: await res.json().catch(() => null) };
    } catch (error) { r = { error }; }
    const kind = Display.placeOutcome(r);
    if (kind === "ok") placeCache.set(q, r.body);
    else if (kind === "none") placeCache.set(q, null);
    return kind;
  }
  async function searchPlace(q) {
    if (placePending === q || placeCache.has(q)) return;
    placePending = q;
    renderSearchPanel(); // '찾는 중…'
    const kind = await fetchPlace(q);
    placePending = null;
    if (kind === "retry") placeRetry.add(q); else placeRetry.delete(q);
    if (searchInput.value.trim() !== q) return;
    if (kind === "retry") { renderSearchPanel(); return; }
    const opts = placeOptions(placeCache.get(q));
    // 결과가 1개면 첫 Enter에서 바로 이동, 여러 개면 목록에서 고르게
    if (opts.length === 1) {
      searchInput.value = "";
      $("#searchClear").hidden = true;
      closeSearchPanel();
      searchInput.blur();
      goPlace(opts[0], q);
    } else renderSearchPanel();
  }
  // 동(또는 지도 검색 결과)으로 이동: 동 위치를 찾아 기준 위치로, 못 찾으면 시군구 중심
  async function goDong(d) {
    const o = state.catalog?.offices.find((x) => x.code === d.atpt);
    const q = [o?.fullName, d.sigun.replace(/\(.*\)/, ""), d.gu, d.dong].filter(Boolean).join(" ");
    if (!placeCache.has(q) && (await fetchPlace(q)) === "retry") {
      $("#searchMsg").textContent = Display.USER_MSG.network; // 연결 문제: 지역을 바꾸지 않고 안내만
      return;
    }
    const p = placeCache.get(q);
    if (state.view !== "explore") go("explore");
    if (p) setArea({ atpt: d.atpt, sigun: d.sigun }, { center: { lat: p.lat, lng: p.lng }, centerLabel: d.dong });
    else { setArea({ atpt: d.atpt, sigun: d.sigun }); $("#searchMsg").textContent = `${d.dong} 위치를 찾지 못해 ${d.sigun} 중심으로 보여 드려요.`; }
  }

  function regionSuggest(q) {
    const k = nameKey(q);
    if (!k) return [];
    const out = [];
    const officeOf = (code) => state.catalog?.offices.find((o) => o.code === code);
    // 전국 동: 마지막 단어가 동 이름에 들어 있고, 앞 단어(예: '분당')는 시도·시군구·구 어딘가에 들어 있으면 일치
    const toks = q.trim().split(/\s+/).map(nameKey).filter(Boolean);
    const last = dongVariants(toks.at(-1) ?? "");
    const lmSeen = new Set(LANDMARKS.map((l) => `${l.sigun}|${l.name.split(" ").pop().replace(/\(.*\)/, "")}`));
    for (const d of DONGS ?? []) {
      if (!last.some((t) => d.dkey.includes(t))) continue;
      if (lmSeen.has(`${d.sigun}|${d.dong}`)) continue; // 좌표가 있는 빠른 위치를 우선
      const o = officeOf(d.atpt);
      const full = nameKey(`${o?.name ?? ""}${o?.fullName ?? ""}${d.sigun}${d.gu}${d.dong}`);
      if (!toks.slice(0, -1).every((t) => dongVariants(t).some((v) => full.includes(v)))) continue;
      out.push({
        name: d.dong, score: last.some((t) => d.dkey.startsWith(t)) ? 0 : 1, edu: d.edu,
        sub: `${o ? o.name + " " : ""}${d.sigun}${d.gu ? " " + d.gu : ""} · 학원 ${won(d.edu)}곳`,
        recent: { type: "dong", atpt: d.atpt, sigun: d.sigun, gu: d.gu, dong: d.dong },
      });
    }
    for (const l of LANDMARKS) {
      const parts = l.name.split(" ");
      const dong = parts.pop();
      const keys = [dong, dong.replace(/\(.*\)/, ""), dong.match(/\((.*)\)/)?.[1]].filter(Boolean).map(nameKey);
      // 동 이름으로만 찾는다 ('고양'으로 고양시 안의 모든 동이 나오지 않도록). '고양시 마두동'처럼 끝이 동 이름이어도 일치
      if (!keys.some((x) => dongVariants(k).some((v) => x.includes(v) || (v.length > x.length && v.endsWith(x))))) continue;
      const o = officeOf(l.atpt);
      // 학원 수는 동 목록 기준 (없으면 생략)
      const dn = (DONGS ?? []).find((d) => d.sigun === l.sigun && d.dong === dong.replace(/\(.*\)/, ""));
      out.push({
        name: dong, score: keys.some((x) => x.startsWith(k)) ? 0 : 1, edu: dn?.edu ?? 0,
        sub: `${o ? o.name + " " : ""}${parts.join(" ")}${dn ? ` · 학원 ${won(dn.edu)}곳` : ""}`,
        recent: { type: "landmark", name: l.name },
      });
    }
    for (const o of state.catalog?.offices ?? []) {
      for (const r of o.regions) {
        const keys = [r.sigun, o.name + r.sigun, o.fullName + r.sigun].map(nameKey);
        if (!keys.some((x) => x.includes(k))) continue;
        out.push({
          name: r.sigun, score: nameKey(r.sigun).startsWith(k) ? 0 : keys.some((x) => x.startsWith(k)) ? 1 : 2,
          sub: `${o.name} · 학원 ${won(r.edu)}곳`,
          recent: { type: "region", atpt: o.code, sigun: r.sigun },
        });
      }
    }
    return out.sort((a, b) => a.score - b.score || (b.edu ?? 0) - (a.edu ?? 0) || a.name.length - b.name.length).slice(0, REGION_MAX);
  }

  function searchByName(q) {
    const k = nameKey(q);
    if (!k) return [];
    return state.data.academies
      .filter((a) => nameKey(a.name).includes(k))
      .sort((x, y) => nameKey(y.name).startsWith(k) - nameKey(x.name).startsWith(k) || x.name.length - y.name.length || x.name.localeCompare(y.name, "ko"));
  }
  const guOf = (a) => a.address.split(" ").find((t) => /^[가-힣]+구$/.test(t)) ?? state.region.sigun;

  // 최근 검색 (이 브라우저에만 저장, 최대 3개)
  const recentKey = (r) => JSON.stringify([r.type, r.atpt, r.sigun, r.id, r.name]);
  const recentGet = () => (Array.isArray(store.get(LS_RECENT, [])) ? store.get(LS_RECENT, []) : []).filter((r) => r && r.type).slice(0, RECENT_MAX);
  function recentAdd(item) {
    store.set(LS_RECENT, [item, ...recentGet().filter((r) => recentKey(r) !== recentKey(item))].slice(0, RECENT_MAX));
  }
  // 최근 검색 보조 문구: 학원 수는 저장하지 않고 표시할 때마다 동 목록(data/dongs.json)·지역 목록에서 다시 읽는다
  const recentSub = (r) => Display.recentSub(r, { dongs: DONGS ?? [], offices: state.catalog?.offices ?? [], landmarks: LANDMARKS });

  function goRecent(r) {
    if (state.view !== "explore") go("explore");
    if (r.type === "region") setArea({ atpt: r.atpt, sigun: r.sigun });
    else if (r.type === "landmark") {
      const l = LANDMARKS.find((x) => x.name === r.name);
      if (l) setArea({ atpt: l.atpt, sigun: l.sigun }, { center: { lat: l.lat, lng: l.lng }, centerLabel: l.name.split(" ").pop() });
    } else if (r.type === "dong") {
      goDong(r);
    } else if (r.type === "place") {
      setArea({ atpt: r.atpt, sigun: r.sigun }, { center: { lat: r.lat, lng: r.lng }, centerLabel: r.label });
    } else if (r.type === "academy") {
      if (r.atpt === state.region.atpt && r.sigun === state.region.sigun && academyById(r.id)) pickAcademy(r.id);
      else { pendingPickId = r.id; setArea({ atpt: r.atpt, sigun: r.sigun }); }
    }
  }

  function renderSearchPanel() {
    const q = searchInput.value.trim();
    searchRuns = [];
    const row = (icon, title, sub, run) => {
      const i = searchRuns.push(run) - 1;
      return `<div class="sp-row" role="option" id="sp-${i}" data-opt="${i}" aria-selected="false">
        <span class="sp-ic">${icon}</span><span class="sp-txt"><span class="sp-title">${title}</span>${sub ? `<span class="sp-sub">${sub}</span>` : ""}</span></div>`;
    };
    let html = "";
    if (!q) {
      html += row(ICON.target, "현재 위치로 찾기", "", useMyLocation);
      const rec = recentGet();
      if (rec.length) html += `<div class="sp-head">최근 검색</div>` + rec.map((r) => row(ICON_CLOCK, esc(r.label), esc(recentSub(r)), () => goRecent(r))).join("");
    } else {
      const regions = regionSuggest(q);
      const hits = searchByName(q);
      if (regions.length) {
        html += `<div class="sp-head">지역</div>` + regions.map((r) => row(ICON.pin, `<b>${hl(r.name, q)}</b>`, esc(r.sub), () => {
          recentAdd({ ...r.recent, label: r.name, sub: r.sub });
          goRecent(r.recent);
        })).join("");
      }
      if (hits.length) {
        html += `<div class="sp-head">학원 <span class="sp-scope">${esc(areaLabel())}</span></div>` + hits.slice(0, NAME_MAX).map((a) => {
          const sub = [guOf(a), a.subjects.join("·") || "과목 정보 없음", a.feeItems.length ? "가격 있음" : "가격 정보 없음"].join(" · ");
          return row(ICON_BUILDING, hl(a.name, q), esc(sub), () => {
            recentAdd({ type: "academy", id: a.id, atpt: state.region.atpt, sigun: state.region.sigun, label: a.name, sub });
            pickAcademy(a.id);
          });
        }).join("") + (hits.length > NAME_MAX ? `<div class="sp-more">외 ${hits.length - NAME_MAX}곳 — 이름을 더 입력해 보세요</div>` : "");
      }
      if (!regions.length && !hits.length) {
        // 목록에 없으면 NAVER Geocoding으로 보완 (검색어별 한 번, 2글자 이상)
        const p = placeCache.get(q);
        const opts = placeOptions(p);
        if (opts.length) {
          html = `<div class="sp-head">지역 <span class="sp-scope">지도 검색</span></div>` + opts.map((o) => row(ICON.pin, `<b>${hl(o.p.dong || q, q)}</b>`,
            esc(`${o.p.address} · ${o.m.o.name} ${o.m.r.sigun} 학원 ${won(o.m.r.edu)}곳`), () => goPlace(o, q))).join("");
        } else if (placeRetry.has(q)) {
          html = `<div class="sp-empty">${esc(Display.USER_MSG.placeRetry)}</div>`;
        } else if (placePending === q) {
          html = `<div class="sp-empty">지도에서 '${esc(q)}' 찾는 중…</div>`;
        } else if (Display.looksLikeAcademyName(q)) {
          html = `<div class="sp-empty">${esc(Display.academyNotHereText(q, areaLabel()))}</div>`; // 지도 검색은 주소만 찾아 학원 이름으로는 못 찾음
        } else if (p === undefined && placeEligible(q)) {
          html = `<div class="sp-empty">'${esc(q)}'와 일치하는 지역이나 학원이 없어요<small class="sp-hint">Enter를 누르면 주소·동네 이름으로 지도에서 찾아봐요</small></div>`;
        } else {
          html = `<div class="sp-empty">'${esc(q)}'와 일치하는 지역이나 학원이 없어요</div>`;
        }
      }
    }
    searchPanel.innerHTML = html;
    searchPanel.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
    setSearchActive(q && searchRuns.length ? 0 : -1);
  }
  function closeSearchPanel() {
    searchPanel.hidden = true;
    searchPanel.innerHTML = "";
    searchInput.setAttribute("aria-expanded", "false");
    searchInput.removeAttribute("aria-activedescendant");
    searchRuns = [];
    searchActive = -1;
  }
  function setSearchActive(i) {
    searchActive = searchRuns.length ? (i < 0 ? -1 : (i + searchRuns.length) % searchRuns.length) : -1;
    searchPanel.querySelectorAll("[data-opt]").forEach((el) => el.setAttribute("aria-selected", +el.dataset.opt === searchActive));
    const cur = searchPanel.querySelector(`[data-opt="${searchActive}"]`);
    if (cur) { searchInput.setAttribute("aria-activedescendant", cur.id); cur.scrollIntoView({ block: "nearest" }); }
    else searchInput.removeAttribute("aria-activedescendant");
  }
  function runSearchOption(i) {
    const run = searchRuns[i];
    if (!run) return;
    searchInput.value = "";
    $("#searchClear").hidden = true;
    closeSearchPanel();
    searchInput.blur();
    run();
  }

  // 검색 결과 선택: 목록·지도에 포함 → 지도 이동 → 마커 강조 → 상세 시트 열기
  function pickAcademy(id) {
    const target = academyById(id);
    if (!target) return;
    if (state.view !== "explore") go("explore");
    state.pinnedId = id;
    state.selectedId = id;
    state.flashId = id;
    render();
    if (map && target.lat != null) { map.setCenter(toLatLng(target)); if (map.getZoom() < 16) map.setZoom(16); }
    select(id);
    document.querySelector(`.card[data-id="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    if (target.lat == null) toast("위치 정보가 없는 학원이라 지도에는 표시되지 않아요");
    setTimeout(() => { if (state.flashId === id) { state.flashId = null; refreshMarker(id); } }, 2600);
  }

  searchInput.addEventListener("focus", () => { loadDongs(); renderSearchPanel(); });
  searchInput.addEventListener("input", () => { loadDongs(); $("#searchClear").hidden = !searchInput.value; renderSearchPanel(); });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (searchPanel.hidden) renderSearchPanel(); else setSearchActive(searchActive + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSearchActive(searchActive <= 0 ? searchRuns.length - 1 : searchActive - 1); }
    else if (e.key === "Escape" && !searchPanel.hidden) { e.stopPropagation(); closeSearchPanel(); } // 포커스는 검색창에 그대로
  });
  $("#searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = searchInput.value.trim();
    if (searchActive >= 0) { runSearchOption(searchActive); return; }
    // 고를 항목이 없으면 지역 이름 직접 해석 → 그래도 없으면 이때만 지도 검색(지오코딩) 1회
    if (!q || submitRegionQuery(q)) return;
    if (placeEligible(q) && !placeCache.has(q) && !Display.looksLikeAcademyName(q)) { // 학원 이름은 지도 검색(지오코딩)하지 않음
      if (searchPanel.hidden) { searchPanel.hidden = false; searchInput.setAttribute("aria-expanded", "true"); }
      searchPlace(q);
    }
  });
  // mousedown: 입력창 blur보다 먼저 처리해야 목록이 닫히기 전에 선택됨
  searchPanel.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const row = e.target.closest("[data-opt]");
    if (row) runSearchOption(+row.dataset.opt);
  });
  searchPanel.addEventListener("mousemove", (e) => {
    const row = e.target.closest("[data-opt]");
    if (row && +row.dataset.opt !== searchActive) setSearchActive(+row.dataset.opt);
  });
  searchInput.addEventListener("blur", () => setTimeout(closeSearchPanel, 120));
  // 검색 영역 바깥을 누르면 드롭다운 닫기 (blur가 오지 않는 환경 대비)
  document.addEventListener("mousedown", (e) => {
    if (!searchPanel.hidden && !(e.target instanceof Element && e.target.closest(".usearch"))) closeSearchPanel();
  });
  $("#searchClear").addEventListener("mousedown", (e) => {
    e.preventDefault();
    searchInput.value = "";
    $("#searchClear").hidden = true;
    searchInput.focus();
    renderSearchPanel();
  });

  $("#noLocToggle").addEventListener("change", (e) => {
    state.includeNoLoc = e.target.checked;
    render();
  });

  $("#dataInfoBtn").addEventListener("click", (e) => {
    state.showDataInfo = !state.showDataInfo;
    e.currentTarget.setAttribute("aria-expanded", state.showDataInfo);
    renderDataStatus();
  });

  document.querySelectorAll("[data-scroll]").forEach((b) => b.addEventListener("click", () => {
    const list = $("#resultList");
    list.scrollBy({ left: Number(b.dataset.scroll) * list.clientWidth * 0.8, behavior: "smooth" });
  }));

  // 공통 위임: 관심 학원 · 비교 버튼 (카드·상세·비교함·마이페이지)
  document.addEventListener("click", (e) => {
    const fav = e.target.closest("[data-fav]");
    if (fav) {
      e.stopPropagation();
      toggleFav(Number(fav.dataset.fav));
      if (!$("#myPanel").hidden) renderMyPage();
      return;
    }
    const cmp = e.target.closest("[data-cmp]");
    if (cmp) {
      e.stopPropagation();
      toggleCompare(Number(cmp.dataset.cmp));
      return;
    }
  }, true);

  $("#resultList").addEventListener("click", (e) => {
    if (e.target.closest('[data-action="more"]')) {
      state.shown += PAGE;
      renderList();
      return;
    }
    if (e.target.closest('[data-action="storage-detail"]')) { openStorageDetail(); return; }
    const gr = e.target.closest("[data-go-region]");
    if (gr) { const [atpt, sigun] = gr.dataset.goRegion.split("|"); goFavRegion(atpt, sigun); return; }
    const card = e.target.closest(".card");
    if (card) select(+card.dataset.id);
  });
  $("#resultList").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const card = e.target.closest(".card");
    if (card && e.target === card) {
      e.preventDefault();
      select(+card.dataset.id);
      if (document.body.classList.contains("sheet-open")) focusLater($("#detail .detail-back")); // 상세 안으로 포커스
    }
  });
  // 상세가 열려 있는 동안 뒤쪽 목록은 Tab으로 갈 수 없게(inert), 닫힌 상세도 마찬가지. 닫히면 선택한 카드로 포커스 복귀
  let sheetWasOpen = false;
  function syncSheetFocus() {
    const open = document.body.classList.contains("sheet-open");
    $(".strip").inert = open;
    $("#detail").inert = !open;
    if (sheetWasOpen && !open && ($("#detail").contains(document.activeElement) || focusLost())) {
      focusLater(document.querySelector(`#resultList .card[data-id="${state.selectedId}"]`) ?? $("#resultList"));
    }
    sheetWasOpen = open;
  }
  new MutationObserver(syncSheetFocus).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncSheetFocus();
  $("#detail").addEventListener("click", (e) => {
    const act = e.target.closest("[data-action]")?.dataset.action;
    if (act === "close-sheet") {
      document.body.classList.remove("sheet-open");
      // 검색으로 고정했던 학원은 목록으로 돌아가면 고정 해제 (필터 결과 그대로)
      if (state.pinnedId != null) { state.pinnedId = null; render({ keepPage: true }); }
      return;
    }
    if (act === "toggle-detail") { state.detailOpen = !state.detailOpen; renderDetail(); return; }
    if (act === "focus") {
      const a = currentList.find((x) => x.id === state.selectedId);
      if (a && map && a.lat != null) { map.morph(toLatLng(a), Math.max(map.getZoom(), 16)); openPopup(a); }
      else if (a) toast("이 학원은 위치 정보(좌표)가 없어 지도에 표시할 수 없어요.");
      document.body.classList.remove("sheet-open");
    }
  });
  document.addEventListener("click", (e) => {
    // 시트 바깥 클릭 시 닫기 (지도 마커·검색·카드 클릭은 제외)
    if (document.body.classList.contains("sheet-open") && !e.target.closest(".detail, .card, .mk, .mk-pt, .mk-cl, .modal, .toast, .usearch, .rs-handle")) {
      document.body.classList.remove("sheet-open");
    }
  });
  $("#emptyState").addEventListener("click", (e) => {
    if (e.target.closest('[data-action="reload"]')) loadAcademies(state.region, { force: true });
    const gr = e.target.closest("[data-go-region]");
    if (gr) { const [atpt, sigun] = gr.dataset.goRegion.split("|"); goFavRegion(atpt, sigun); return; }
    if (e.target.closest('[data-action="reset-filters"]')) { // 필터와 '교습비 확인 가능한 곳만 보기'를 처음 상태로
      state.onlyFee = Display.ONLY_FEE_DEFAULT;
      $("#resetBtn").click();
    }
  });

  $("#trayOpen").addEventListener("click", openCompare);
  $("#compareModal").addEventListener("click", (e) => {
    if (e.target === e.currentTarget || e.target.closest('[data-close="compareModal"]')) { closeOverlays(); return; }
    if (e.target.closest("#cmpClearAll")) { clearCompare(); return; }
    const s = e.target.closest("[data-cmp-subject]");
    if (s) { state.cmpSubject = s.dataset.cmpSubject; renderCompare(); return; }
    const g = e.target.closest("[data-cmp-grade]");
    if (g) { state.cmpGrade = g.dataset.cmpGrade; renderCompare(); }
  });
  $("#myPanel").addEventListener("click", (e) => {
    if (e.target.closest('[data-close="myPanel"]')) { closeMyPanel(); return; }
    const goto = e.target.closest("[data-goto]");
    if (goto) go(goto.dataset.goto);
    const clr = e.target.closest("[data-clear-store]");
    if (clr) clearStored(clr.dataset.clearStore);
    const ff = e.target.closest("[data-fav-file]");
    if (ff) (ff.dataset.favFile === "export" ? exportFavFile : () => favFileInput.click())();
    const fo = e.target.closest("[data-fav-open]");
    if (fo) openFavorite(Number(fo.dataset.favOpen));
    const gr = e.target.closest("[data-go-region]");
    if (gr) { const [atpt, sigun] = gr.dataset.goRegion.split("|"); goFavRegion(atpt, sigun); }
  });

  // 마이페이지에서 관심 학원 열기: 지금 지역에 있으면 바로, 다른 지역이면 주소로 지역을 찾아 연 뒤 선택
  function openFavorite(id) {
    const f = state.favorites.get(id);
    if (!f) return;
    closeMyPanel({ restore: false });
    if (academyById(id)) { pickAcademy(id); return; }
    const r = Display.regionFromAddress(f.address, state.catalog?.offices);
    if (!r) { toast("이 학원의 지역을 찾지 못했어요. 학원이 있는 동네를 먼저 검색해 주세요."); return; }
    if (state.view !== "explore") go("explore");
    pendingPickId = id; // 지역을 불러온 뒤 선택
    setArea(r);
  }

  // 관심 학원 내보내기: CSV 파일로 저장 (서버로 보내지 않음, 브라우저에서 바로 다운로드)
  function exportFavFile() {
    const favs = [...state.favorites.values()];
    if (!favs.length) { toast("내보낼 관심 학원이 없어요."); return; }
    const blob = new Blob([Display.exportFavoritesCsv(favs)], { type: "text/csv;charset=utf-8" }); // 엑셀에서 바로 열리는 CSV
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: Display.favFileName() });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`관심 학원 ${favs.length}곳을 CSV 파일로 저장했어요. 엑셀에서도 열 수 있어요.`);
  }
  // 관심 학원 가져오기: 기존 목록과 합치고 같은 학원은 한 번만
  const favFileInput = Object.assign(document.createElement("input"), { type: "file", accept: ".csv,text/csv,.json,application/json", hidden: true }); // 예전 .json 파일도 가져오기 가능
  favFileInput.setAttribute("aria-hidden", "true");
  document.body.append(favFileInput);
  favFileInput.addEventListener("change", async () => {
    const file = favFileInput.files?.[0];
    favFileInput.value = "";
    if (!file) return;
    const incoming = file.size <= 200_000 ? Display.parseFavoritesFile(await file.text().catch(() => "")) : null;
    const msg = (t) => { const el = $("#favFileMsg"); if (el) el.textContent = t; toast(t); };
    if (!incoming) { msg("가져올 수 없는 파일이에요. 학원 Bee에서 내보낸 관심 학원 파일인지 확인해 주세요."); return; }
    const { list, added } = Display.mergeFavorites([...state.favorites.values()], incoming);
    state.favorites = new Map(list.map((f) => [f.id, f]));
    store.set(LS_FAV, list);
    updateNavCounts();
    render({ keepPage: true });
    renderMyPage();
    msg(`관심 학원 ${incoming.length}곳을 가져왔어요. 새로 추가된 곳은 ${added}곳이에요.`);
    const elsewhere = incoming.filter((f) => !academyById(f.id)).length;
    if (elsewhere) { // 지금 보는 지역에 없는 학원이 있으면 그 지역으로 가는 버튼
      $("#favFileMsg").insertAdjacentHTML("beforeend", `<span class="fav-elsewhere"> ${elsewhere}곳은 다른 지역에 있어요.</span>${favRegionButtons()}`);
    }
  });

  // 마이페이지: 최근 검색 기록만, 또는 이 브라우저에 저장한 정보 전체(관심·비교함·최근 검색·마지막 지역·화면 크기) 지우기
  function clearStored(which) {
    const K = Display.STORAGE_KEYS;
    if (which === "all" && !confirm("관심 학원, 비교함, 최근 검색, 마지막으로 본 지역, 화면 크기 설정을 모두 지울까요?")) return;
    try {
      if (which === "recent") localStorage.removeItem(K.recent);
      else Object.values(K).forEach((k) => localStorage.removeItem(k));
    } catch { /* 저장 불가 환경 */ }
    if (which === "all") {
      state.favorites.clear();
      state.compare = [];
      renderTray();
      updateNavCounts();
      render({ keepPage: true });
    }
    renderMyPage();
    toast(which === "recent" ? "최근 검색 기록을 지웠어요." : "저장한 정보를 모두 지웠어요.");
  }

  // 건너뛰기 링크: 지도·검색·필터를 건너뛰고 학원 목록으로
  $("#skipLink").addEventListener("click", (e) => {
    e.preventDefault();
    if (!$("#compareModal").hidden) closeOverlays();
    document.body.classList.remove("sheet-open");
    if (state.view !== "explore" && state.view !== "favorites") go("explore");
    focusLater(document.querySelector("#resultList .card") ?? $("#emptyState:not([hidden])") ?? $("#resultList"));
  });

  $("#resetBtn").addEventListener("click", () => {
    state.subjects.clear();
    state.grades.clear();
    state.types.clear();
    syncChips($("#subjectChips"), state.subjects);
    syncChips($("#gradeChips"), state.grades);
    syncChips($("#typeChips"), state.types);
    state.feeMin = 0;
    state.budget = BUDGET_UNLIMITED;
    $("#feeMinRange").value = 0;
    $("#budgetRange").value = BUDGET_UNLIMITED;
    setRadius(2);
    state.scope = state.centerLabel.endsWith("중심") ? "area" : "radius";
    state.sort = "distance";
    $("#sortSelect").value = "distance";
    state.includeNoLoc = true;
    $("#noLocToggle").checked = true;
    closePopovers();
    render();
    drawRadius(true);
  });

  // ── AI 수강 플랜 (/api/plan) ──
  const planBtn = $("#planBtn");
  const planRun = $("#planRun");
  const planPanel = $("#planPanel");
  const planBody = $("#planBody");
  let planController = null;

  function setPlanLoading(on) {
    planRun.disabled = on;
    planRun.innerHTML = on
      ? '<span class="spinner"></span><span class="btn-label">만드는 중…</span>'
      : '<span class="btn-label">플랜 만들기</span>';
  }

  // 문장 단위 줄바꿈: '. ' 등 문장부호 + 공백에서만 나눈다 (0.6km, 2026.07.12 같은 숫자 속 마침표는 그대로)
  const sentencesHtml = (text) => String(text ?? "").split(/(?<=[.!?。])\s+/).filter((s) => s.trim())
    .map((s) => `<span class="sent">${esc(s.trim())}</span>`).join("");

  let planCanceledByUser = false;
  function showPlanLoading(n) {
    planBody.innerHTML = `
      <div class="plan-loading">
        <span class="spinner dark"></span>
        <div>교습비가 확인된 학원 ${n}곳을 분석해 플랜을 만들고 있어요.</div>
        <small>보통 10~30초 정도 걸려요.</small>
        <button type="button" class="link-btn" data-action="cancel-plan">취소</button>
      </div>`;
  }

  function showPlanError(message) {
    planBody.innerHTML = `
      <div class="plan-error" role="alert">
        <strong>플랜을 만들지 못했어요</strong>
        ${esc(message)}
        <div><button type="button" class="link-btn" data-action="retry">다시 시도</button></div>
      </div>`;
  }

  function showPlan(plan) {
    const budgetWon = state.budget >= BUDGET_UNLIMITED ? null : state.budget * 10000;
    const budgetTag = budgetWon
      ? `<span class="budget-tag ${plan.withinBudget ? "ok" : "over"}">${plan.withinBudget ? "예산 이내" : "예산 초과"}</span>`
      : "";
    const fetchedAt = state.data.meta?.fetchedAt;
    const recs = plan.recommendations;
    const alt = plan.mode === "alternatives";
    const fees = recs.map((r) => r.monthlyFee);
    // 요청한 수보다 적게 나왔으면 안내
    const shortNote = plan.requestedCount && recs.length < plan.requestedCount
      ? `<p class="plan-short">조건에 맞는 곳이 ${recs.length}곳뿐이에요.</p>` : "";
    planBody.innerHTML = `${planBasisNote ? `<p class="plan-basis">${esc(planBasisNote)}</p>` : ""}
      <p class="plan-summary" tabindex="-1">${sentencesHtml(plan.summary)}</p>
      <div class="plan-total">
        <span class="plan-total-label">${alt ? `추천 ${recs.length}곳 월 교습비` : "월 예상 합계"}${budgetTag}</span>
        <span class="plan-total-value${alt && fees.length > 1 ? " range" : ""}">${alt && fees.length > 1 && Math.max(...fees) > Math.min(...fees)
          ? `${won(Math.min(...fees))}~${won(Math.max(...fees))}원` : `${won(alt && fees.length ? fees[0] : plan.totalMonthlyFee)}원`}</span>
      </div>
      <div>
        <h4 class="plan-section-title">추천 학원${plan.requestedCount ? ` <small>${plan.requestedCount}곳 요청</small>` : ""}</h4>
        ${shortNote}
        <ul class="rec-list">
          ${recs.map((r) => `
            <li class="rec" data-id="${Number(r.academyId)}" tabindex="0" title="지도에서 보기">
              <div class="rec-art">${art(r.subject, `p${Number(r.academyId)}`)}</div>
              <div>
                <div class="rec-head">
                  <span class="rec-name">${esc(r.name)}</span>
                  <span class="rec-fee">${won(r.monthlyFee)}원</span>
                </div>
                <div class="rec-subject">${esc(r.subject)} · ${esc(r.course)}
                  <span class="rec-date">교육청 자료 날짜 ${r.feeUpdatedAt ? esc(updatedText(r.feeUpdatedAt)) : "정보 없음"}</span></div>
                <p class="rec-reason">${sentencesHtml(r.reason)}</p>
              </div>
            </li>`).join("") || '<li class="plan-text">조건에 맞는 추천 학원이 없어요.</li>'}
        </ul>
      </div>
      <div>
        <h4 class="plan-section-title">주간 구성</h4>
        <p class="plan-text">${esc(plan.weeklySchedule)}</p>
      </div>
      <div>
        <h4 class="plan-section-title">비용 절감 팁</h4>
        <ul class="plan-tips">${plan.tips.flatMap((t) => String(t).split(/(?<=[.!?。])\s+/).filter((x) => x.trim())).map((t) => `<li>${esc(t.trim())}</li>`).join("")}</ul>
      </div>
      <div class="plan-caution"><strong>상담 시 확인하세요</strong>${sentencesHtml(plan.caution)}</div>
      <div class="plan-foot">${sentencesHtml(`NEIS 교육청 신고 교습비 공공데이터(조회 ${fetchedAt ? fmtDateTime(fetchedAt) : "-"})로 AI가 만든 참고용 플랜이에요. 교습시간은 데이터에 없으며 실제 교습비는 학원에 확인하세요.`)}</div>`;
  }

  let planBasisNote = ""; // 질문 속 과목으로 계산했을 때 결과 위에 한 줄 안내
  async function requestPlan() {
    const note = $("#noteInput").value;
    const noteSubject = state.subjects.size ? null : Display.subjectFromNote(note, window.SUBJECTS);
    const subjects = noteSubject ? new Set([noteSubject]) : state.subjects;
    const planList = noteSubject ? computeWith({ subjects: [noteSubject] }) : currentList;
    const statsList = noteSubject || feeRangeLabel() ? computeWith({ subjects: noteSubject ? [noteSubject] : null, applyRange: false }) : currentList;
    planBasisNote = noteSubject ? `질문에 있는 '${noteSubject}' 기준으로 학원과 지역 시세를 골랐어요.` : "";
    const withFee = planList.filter((a) => a.fee != null);
    if (withFee.length === 0) {
      showPlanError("현재 반경·조건에 교습비 정보가 있는 학원이 없어요. 반경이나 교습비 범위를 넓힌 뒤 다시 시도해 주세요.");
      return;
    }
    planController?.abort();
    planController = new AbortController();
    planCanceledByUser = false;
    const hadFocus = planPanel.contains(document.activeElement);
    setPlanLoading(true);
    showPlanLoading(Math.min(withFee.length, 40));
    if (hadFocus) planBody.querySelector('[data-action="cancel-plan"]')?.focus(); // 버튼이 비활성화돼도 포커스가 사라지지 않게

    try {
      const res = await Display.timeoutFetch("/api/plan", {
        timeoutMs: Display.TIMEOUTS.plan,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: planController.signal,
        body: JSON.stringify({
          region: state.regionLabel,
          subjects: [...subjects],
          grades: [...state.grades],
          budget: state.budget >= BUDGET_UNLIMITED ? null : state.budget * 10000,
          radius: state.radius,
          note,
          candidates: withFee.slice(0, 40).map((a) => ({ id: a.id, distance: a.distance })),
          priceStats: (({ label, n, p25, median: med, p75 }) => ({ label, n, p25, median: med, p75 }))(priceStats(statsList, subjects)), // 교습비 필터 전 · 질문 과목 기준
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.quota) showQuota(data.quota); // 오늘 남은 횟수
      if (!res.ok) throw Object.assign(new Error(Display.safeMessage(data.error, Display.USER_MSG.plan)), { fromServer: true });
      showPlan(data.plan);
    } catch (err) {
      if (err.name === "AbortError") { // 취소 버튼(안내) 또는 패널 닫기(조용히)
        if (planCanceledByUser) showPlanError(Display.USER_MSG.planCanceled);
        return;
      }
      if (!err.fromServer) console.warn("[AI 플랜]", err);
      const msg = err.fromServer ? err.message : err.name === "TimeoutError" ? Display.USER_MSG.planTimeout
        : Display.isNetworkError(err) ? Display.USER_MSG.network : Display.USER_MSG.plan;
      showPlanError(msg);
    } finally {
      setPlanLoading(false);
      // 결과·오류가 나오면 포커스를 그 내용으로 (패널 안에 있었거나 사라졌을 때만)
      if (!planPanel.hidden && (focusLost() || planBody.contains(document.activeElement))) {
        planBody.querySelector('[data-action="retry"], .plan-summary')?.focus();
      }
    }
  }

  // 오늘 남은 횟수 (서버 /api/plan/quota, OpenAI 호출 없음)
  function showQuota(q) {
    const el = $("#planQuota");
    if (!q || !Number.isFinite(q.remaining)) { el.textContent = ""; return; }
    el.textContent = q.globalRemaining === 0 ? "오늘은 AI 플랜 이용이 많아 잠시 쉬어요" : `오늘 남은 횟수 ${q.remaining}번`;
  }
  async function loadQuota() {
    try { showQuota(await (await fetch("/api/plan/quota")).json()); } catch { /* 표시만 생략 */ }
  }
  // 요청사항 글자 수 (최대 200자, 서버에서도 한 번 더 검사)
  const NOTE_MAX = 200;
  $("#noteInput").addEventListener("input", (e) => {
    $("#noteCount").textContent = `${e.target.value.length}/${NOTE_MAX}`;
    $("#noteCount").classList.toggle("full", e.target.value.length >= NOTE_MAX);
  });
  planBtn.addEventListener("click", () => {
    closeMyPanel({ restore: false });
    if (planPanel.hidden) returnFocus.plan = document.activeElement;
    planPanel.hidden = false; $("#noteInput").focus(); loadQuota();
  });
  planRun.addEventListener("click", requestPlan);
  $("#planClose").addEventListener("click", () => {
    planController?.abort();
    planPanel.hidden = true;
    restoreFocus("plan", planBtn); // 연 버튼으로 복귀
  });
  planBody.addEventListener("click", (e) => {
    if (e.target.closest('[data-action="retry"]')) return requestPlan();
    if (e.target.closest('[data-action="cancel-plan"]')) { planCanceledByUser = true; planController?.abort(); return; }
    const rec = e.target.closest(".rec");
    if (rec) { planPanel.hidden = true; select(+rec.dataset.id); }
  });
  planBody.addEventListener("keydown", (e) => {
    const rec = e.target.closest(".rec");
    if (rec && e.key === "Enter") { planPanel.hidden = true; select(+rec.dataset.id); }
  });

  // 비교 화면: 다른 지역 학원을 비교함에서 빼기
  $("#compareBody").addEventListener("click", (e) => {
    if (e.target.closest('[data-action="storage-detail"]')) { closeOverlays(); openStorageDetail(); return; }
    if (!e.target.closest('[data-action="drop-missing"]')) return;
    state.compare = state.compare.filter((id) => academyById(id));
    store.set(LS_CMP, state.compare);
    renderTray(); renderList(); updateNavCounts(); renderCompare();
  });
  // 인터넷 연결 끊김·복구 알림
  window.addEventListener("offline", () => toast(Display.USER_MSG.offline));
  window.addEventListener("online", () => toast(Display.USER_MSG.online));

  // ── 크기 조절: 오른쪽 교습비 패널(데스크톱) · 상세 '월 교습비' 박스 ──
  // Pointer Events로 마우스·터치를 함께 처리. 크기는 이 브라우저에만 기억(localStorage), 더블클릭하면 기본 크기
  const LS_LAYOUT = "hb.layout.v1";
  const layout = Object.assign({ panelW: null, panelH: null, heroW: null, heroH: null }, store.get(LS_LAYOUT, {}) || {});
  const saveLayout = () => store.set(LS_LAYOUT, layout);
  const stageEl = document.querySelector(".stage");
  const stageSize = () => ({ stageW: stageEl.clientWidth, stageH: stageEl.clientHeight });

  // 지도 영역 너비가 바뀌면 네이버 지도에 새 크기를 알려 타일·마커를 다시 그리게 한다
  function refreshMapSize() {
    if (!map) return;
    const el = $("#map");
    try { map.setSize(new naver.maps.Size(el.clientWidth, el.clientHeight)); } catch { /* 지도 준비 전 */ }
  }
  function applyPanelSize() {
    if (isMobile()) { // 휴대폰·태블릿: 지도 아래로 쌓이는 구조라 패널 크기 조절 없음
      stageEl.style.removeProperty("--side");
      stageEl.classList.remove("has-side-h");
      return;
    }
    const c = Display.clampPanel({ w: layout.panelW, h: layout.panelH }, stageSize());
    if (c.w != null) stageEl.style.setProperty("--side", `${c.w}px`); else stageEl.style.removeProperty("--side");
    if (c.h != null && c.h < stageSize().stageH) { stageEl.style.setProperty("--side-h", `${c.h}px`); stageEl.classList.add("has-side-h"); }
    else stageEl.classList.remove("has-side-h");
  }
  function heroLimits(box) {
    // 최소 높이 = 내용 높이 (줄어들어도 글자가 겹치지 않게)
    const prev = box.style.height;
    box.style.height = "auto";
    const minH = Math.ceil(box.getBoundingClientRect().height);
    box.style.height = prev;
    return { maxW: box.parentElement.clientWidth, minH };
  }
  function applyHeroSize() {
    const box = document.querySelector("#detail .price-hero");
    if (!box) return;
    box.style.width = ""; box.style.height = "";
    if (layout.heroW == null && layout.heroH == null) return;
    const c = Display.clampHero({ w: layout.heroW, h: layout.heroH }, heroLimits(box));
    if (c.w != null) box.style.width = `${c.w}px`;
    if (c.h != null) box.style.height = `${c.h}px`;
  }

  let drag = null, dragFrame = 0;
  function sizeBadge(box, w, h) {
    let b = box.querySelector(":scope > .rs-badge");
    if (!b) { b = document.createElement("div"); b.className = "rs-badge"; b.setAttribute("aria-hidden", "true"); box.append(b); }
    b.textContent = `${Math.round(w)} × ${Math.round(h)}`;
  }
  function resizeBy(kind, box, base, dx, dy) {
    if (kind === "hero") {
      const c = Display.clampHero({ w: base.w + dx, h: base.h + dy }, heroLimits(box));
      layout.heroW = c.w; layout.heroH = c.h;
      box.style.width = `${c.w}px`; box.style.height = `${c.h}px`;
      return c;
    }
    // 패널은 오른쪽에 붙어 있어 왼쪽으로 끌수록 넓어진다. 모서리는 아래로 끌수록 높아진다
    const c = Display.clampPanel({ w: base.w - dx, h: kind === "panel-xy" ? base.h + dy : layout.panelH }, stageSize());
    layout.panelW = c.w;
    if (kind === "panel-xy") layout.panelH = c.h;
    applyPanelSize();
    return { w: c.w, h: kind === "panel-xy" ? c.h : $(".side").getBoundingClientRect().height };
  }
  document.addEventListener("pointerdown", (e) => {
    const h = e.target.closest("[data-resize]");
    if (!h || (e.pointerType === "mouse" && e.button !== 0)) return;
    const kind = h.dataset.resize;
    if (kind.startsWith("panel") && isMobile()) return;
    const box = kind === "hero" ? h.closest(".price-hero") : $(".side");
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    const r = box.getBoundingClientRect();
    drag = { kind, box, x: e.clientX, y: e.clientY, base: { w: r.width, h: r.height } };
    try { h.setPointerCapture(e.pointerId); } catch { /* 일부 환경 */ }
    document.body.classList.add("resizing", `resizing-${kind}`);
    box.classList.add("is-resizing");
    sizeBadge(box, r.width, r.height);
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    e.preventDefault();
    const { kind, box, base } = drag, dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    cancelAnimationFrame(dragFrame);
    dragFrame = requestAnimationFrame(() => { const c = resizeBy(kind, box, base, dx, dy); sizeBadge(box, c.w, c.h); });
  });
  function endDrag() {
    if (!drag) return;
    cancelAnimationFrame(dragFrame);
    const { kind, box } = drag;
    drag = null;
    document.body.classList.remove("resizing", `resizing-${kind}`);
    box.classList.remove("is-resizing");
    box.querySelector(":scope > .rs-badge")?.remove();
    saveLayout();
    if (kind.startsWith("panel")) refreshMapSize();
  }
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  // 더블클릭: 기본 크기로
  document.addEventListener("dblclick", (e) => {
    const h = e.target.closest("[data-resize]");
    if (!h) return;
    if (h.dataset.resize === "hero") { layout.heroW = layout.heroH = null; applyHeroSize(); }
    else { layout.panelW = layout.panelH = null; applyPanelSize(); refreshMapSize(); }
    saveLayout();
  });
  // 키보드: 화살표 16px씩 (패널 너비는 ←가 넓게)
  document.addEventListener("keydown", (e) => {
    const h = e.target.closest?.("[data-resize]");
    if (!h || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    const kind = h.dataset.resize;
    if (kind.startsWith("panel") && isMobile()) return;
    e.preventDefault();
    const box = kind === "hero" ? h.closest(".price-hero") : $(".side");
    const r = box.getBoundingClientRect(), step = 16;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (kind === "panel-x" && dy) return;
    resizeBy(kind, box, { w: r.width, h: r.height }, dx, dy);
    saveLayout();
    if (kind.startsWith("panel")) refreshMapSize();
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { applyPanelSize(); applyHeroSize(); refreshMapSize(); }, 150);
  });
  applyPanelSize();

  // ── 초기화 ──
  updateNavCounts();
  updateSearchCurrent();
  $("#sourceNote").textContent = Display.SOURCE_TEXT; // 출처·면책 (항상 표시)
  // 처음 방문 안내: 검색 → 과목 → 가격 세 단계와 '교습소'·가격 뜻. 닫으면 이 브라우저에서는 다시 보이지 않음
  const LS_WELCOME = "hb.welcome.v1";
  $("#welcomeSteps").innerHTML = Display.WELCOME_STEPS.map(([t, d]) => `<li><b>${esc(t)}</b> <span class="welcome-desc">${esc(d)}</span></li>`).join("");
  $("#welcomeNote").textContent = Display.WELCOME_NOTE;
  $("#welcomeCard").hidden = Boolean(store.get(LS_WELCOME, false));
  $("#welcomeLocate").addEventListener("click", () => useMyLocation());
  $("#welcomeClose").addEventListener("click", () => {
    $("#welcomeCard").hidden = true;
    store.set(LS_WELCOME, true);
    $("#searchInput").focus(); // 바로 첫 단계(동네 찾기)로
  });
  // 화면 읽기: 필터 칩은 창을 여는 버튼, 상단 탭은 현재 위치 표시
  document.querySelectorAll("[data-pop]").forEach((b) => { b.setAttribute("aria-haspopup", "true"); b.setAttribute("aria-expanded", "false"); b.setAttribute("aria-controls", `pop-${b.dataset.pop}`); });
  setNavActive(state.view);
  $("#sortSelect").value = state.sort;
  $("#onlyFeeToggle").checked = state.onlyFee;
  catalogReady = loadCatalog();  // 전국 시도·시군구 목록 (선택 상자·검색용)
  loadDongs();                   // 전국 동 목록 (지역 검색용, 약 70KB)
  startArea();                   // 첫 지역 하나만 조회 (현 위치 → 마지막 지역 → 기본 지역, 전국을 한 번에 불러오지 않음)
  loadNaverMap()
    .then(() => { drawRadius(true); renderMarkers(currentList); renderMarkerNote(); })
    .catch((err) => showMapError(err?.message ?? err));
})();
