/* 과목별 3D(아이소메트릭) 일러스트 — 외부 이미지 없이 SVG로 그린다.
   window.illustration(subject, uid) → SVG 문자열 */
(function () {
  "use strict";

  // 과목별 색 (hue, saturation, lightness) + 배경
  const THEMES = {
    수학: { h: 340, s: 72, l: 66, bg: ["#fde8ef", "#f8d3df"] },
    영어: { h: 205, s: 70, l: 62, bg: ["#e5f2fc", "#cfe5f6"] },
    국어: { h: 32, s: 85, l: 62, bg: ["#fdf0e1", "#f8e0c3"] },
    과학: { h: 160, s: 48, l: 52, bg: ["#e2f5ee", "#c9eadd"] },
    사회: { h: 258, s: 55, l: 68, bg: ["#efeafd", "#ddd3f7"] },
    논술: { h: 45, s: 90, l: 58, bg: ["#fdf6dc", "#f7e9b5"] },
    코딩: { h: 222, s: 45, l: 46, bg: ["#e6eaf4", "#cfd6ea"] },
    기타: { h: 350, s: 45, l: 70, bg: ["#f6eef0", "#ead9de"] },
  };
  const hsl = (h, s, l) => `hsl(${h} ${s}% ${Math.max(4, Math.min(97, l))}%)`;
  const shades = (t, dh = 0, dl = 0) => ({
    top: hsl(t.h + dh, t.s, t.l + 14 + dl),
    left: hsl(t.h + dh, t.s, t.l + dl),
    right: hsl(t.h + dh, t.s, t.l - 13 + dl),
  });

  // 아이소메트릭 투영 (X: 오른쪽 아래, Y: 왼쪽 아래, Z: 위)
  const O = { x: 100, y: 64 };
  const iso = (X, Y, Z) => [O.x + (X - Y) * 0.866, O.y + (X + Y) * 0.5 - Z];
  const pts = (arr) => arr.map((p) => iso(...p).map((v) => v.toFixed(1)).join(",")).join(" ");

  function box(X, Y, Z, w, d, h, c) {
    return `
      <polygon points="${pts([[X, Y + d, Z], [X + w, Y + d, Z], [X + w, Y + d, Z + h], [X, Y + d, Z + h]])}" fill="${c.left}"/>
      <polygon points="${pts([[X + w, Y, Z], [X + w, Y + d, Z], [X + w, Y + d, Z + h], [X + w, Y, Z + h]])}" fill="${c.right}"/>
      <polygon points="${pts([[X, Y, Z + h], [X + w, Y, Z + h], [X + w, Y + d, Z + h], [X, Y + d, Z + h]])}" fill="${c.top}"/>`;
  }

  function sphere(cx, cy, r, color, id) {
    return `
      <defs><radialGradient id="${id}" cx="35%" cy="30%" r="75%">
        <stop offset="0" stop-color="#fff" stop-opacity=".95"/>
        <stop offset=".35" stop-color="${color}"/>
        <stop offset="1" stop-color="${color}" stop-opacity="1"/>
      </radialGradient></defs>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${id})"/>`;
  }

  function bubble(x, y, w, text, fill, id) {
    return `
      <g filter="url(#${id}-soft)">
        <rect x="${x}" y="${y}" width="${w}" height="26" rx="9" fill="${fill}"/>
        <path d="M${x + 12} ${y + 25} l-4 9 l12 -9z" fill="${fill}"/>
      </g>
      <text x="${x + w / 2}" y="${y + 17.5}" text-anchor="middle" font-family="Pretendard Variable, sans-serif" font-size="13" font-weight="800" fill="#fff">${text}</text>`;
  }

  const SCENES = {
    수학(t, id) {
      const a = shades(t), b = shades(t, 30, 6), c = shades(t, -40, -4);
      return box(-30, -6, 0, 24, 24, 24, a) + box(-2, -6, 0, 24, 24, 24, b) + box(-16, -18, 24, 24, 24, 24, c)
        + sphere(150, 30, 12, hsl(t.h + 30, 80, 70), `${id}-s`)
        + `<text x="150" y="35" text-anchor="middle" font-family="Pretendard Variable, sans-serif" font-size="14" font-weight="900" fill="#fff">+</text>`
        + `<polygon points="44,38 56,16 68,38" fill="${hsl(t.h + 60, 70, 72)}"/><polygon points="56,16 68,38 62,40" fill="${hsl(t.h + 60, 70, 60)}"/>`;
    },
    영어(t, id) {
      return box(-26, -14, 0, 44, 30, 9, shades(t)) + box(-22, -12, 9, 40, 28, 9, shades(t, 150, 6))
        + box(-24, -16, 18, 42, 30, 9, shades(t, 40, 10))
        + bubble(118, 12, 50, "ABC", hsl(t.h, t.s, t.l - 6), id);
    },
    국어(t, id) {
      const L = shades(t, 0, 10);
      return box(-24, -10, 0, 48, 30, 6, shades(t, 0, -6))
        + `<polygon points="${pts([[-22, -8, 6], [0, -8, 6], [0, 18, 14], [-22, 18, 14]])}" fill="${L.top}"/>`
        + `<polygon points="${pts([[0, -8, 6], [22, -8, 6], [22, 18, 14], [0, 18, 14]])}" fill="#fff"/>`
        + `<line x1="${iso(0, -8, 6)[0]}" y1="${iso(0, -8, 6)[1]}" x2="${iso(0, 18, 14)[0]}" y2="${iso(0, 18, 14)[1]}" stroke="${L.right}" stroke-width="1.5"/>`
        + bubble(122, 12, 34, "가", hsl(t.h, t.s, t.l - 4), id);
    },
    과학(t, id) {
      const g = `${id}-liq`;
      return `<defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hsl(t.h, t.s, t.l + 18)}"/><stop offset="1" stop-color="${hsl(t.h, t.s, t.l - 10)}"/></linearGradient></defs>
        <path d="M88 22 h24 v22 l20 40 q4 10 -8 10 h-48 q-12 0 -8 -10 l20 -40z" fill="#fff" opacity=".85"/>
        <path d="M74 70 l8 -16 h36 l8 16 q4 10 -8 10 h-36 q-12 0 -8 -10z" fill="url(#${g})"/>
        <rect x="84" y="16" width="32" height="8" rx="3" fill="${hsl(t.h, 25, 80)}"/>
        ${sphere(98, 64, 4, "#fff", `${id}-b1`)}${sphere(110, 58, 3, "#fff", `${id}-b2`)}
        <g fill="none" stroke="${hsl(t.h + 40, 60, 55)}" stroke-width="2.2" opacity=".85">
          <ellipse cx="152" cy="34" rx="20" ry="8"/><ellipse cx="152" cy="34" rx="20" ry="8" transform="rotate(60 152 34)"/><ellipse cx="152" cy="34" rx="20" ry="8" transform="rotate(-60 152 34)"/>
        </g>${sphere(152, 34, 5, hsl(t.h + 40, 70, 55), `${id}-n`)}`;
    },
    사회(t, id) {
      return box(-14, -14, 0, 28, 28, 8, shades(t, 0, -10))
        + `<rect x="98" y="52" width="4" height="12" fill="${hsl(t.h, 20, 55)}"/>`
        + sphere(100, 34, 24, hsl(t.h, t.s, t.l), `${id}-g`)
        + `<g fill="none" stroke="#fff" stroke-width="1.6" opacity=".7"><ellipse cx="100" cy="34" rx="10" ry="24"/><line x1="76" y1="34" x2="124" y2="34"/><path d="M80 22 q20 6 40 0 M80 46 q20 -6 40 0"/></g>`
        + `<path d="M90 24 q6 -4 10 2 q-2 6 -8 6z M106 38 q8 -2 8 6 q-6 4 -10 -2z" fill="${hsl(150, 45, 55)}" opacity=".9"/>`;
    },
    논술(t, id) {
      return `<polygon points="${pts([[-30, -20, 0], [22, -20, 0], [22, 24, 0], [-30, 24, 0]])}" fill="#fff"/>`
        + `<g stroke="${hsl(t.h, 30, 78)}" stroke-width="2">${[0, 1, 2, 3].map((i) => `<line x1="${iso(-24, -14 + i * 10, 0)[0]}" y1="${iso(-24, -14 + i * 10, 0)[1]}" x2="${iso(14, -14 + i * 10, 0)[0]}" y2="${iso(14, -14 + i * 10, 0)[1]}"/>`).join("")}</g>`
        + box(-6, 20, 4, 60, 7, 7, shades(t))
        + `<polygon points="${pts([[54, 20, 4], [66, 23.5, 7.5], [54, 27, 4]])}" fill="${hsl(30, 50, 80)}"/>`
        + box(-12, 20, 4, 6, 7, 7, shades(t, 320, 4));
    },
    코딩(t, id) {
      const scr = shades(t, 0, -18);
      return box(-30, -18, 0, 56, 40, 4, shades(t, 0, 18))
        + `<polygon points="${pts([[-30, -18, 4], [26, -18, 4], [26, -18, 44], [-30, -18, 44]])}" fill="${scr.right}"/>`
        + `<polygon points="${pts([[-26, -18, 8], [22, -18, 8], [22, -18, 40], [-26, -18, 40]])}" fill="${hsl(t.h, 60, 22)}"/>`
        + `<text x="${iso(-2, -18, 22)[0]}" y="${iso(-2, -18, 22)[1] + 4}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="13" font-weight="800" fill="${hsl(160, 70, 65)}">&lt;/&gt;</text>`
        + sphere(156, 26, 9, hsl(45, 90, 60), `${id}-c`);
    },
    기타(t, id) {
      const wall = shades(t, 0, 8), roof = shades(t, 0, -16);
      const win = (X, Z) => `<polygon points="${pts([[X, 20, Z], [X + 8, 20, Z], [X + 8, 20, Z + 8], [X, 20, Z + 8]])}" fill="#fff" opacity=".85"/>`;
      return box(-24, -12, 0, 48, 32, 34, wall)
        + `<polygon points="${pts([[-26, -14, 34], [26, -14, 34], [26, 4, 50], [-26, 4, 50]])}" fill="${roof.top}"/>`
        + `<polygon points="${pts([[-26, 4, 50], [26, 4, 50], [26, 22, 34], [-26, 22, 34]])}" fill="${roof.left}"/>`
        + win(-18, 8) + win(-4, 8) + win(10, 8) + win(-18, 22) + win(10, 22)
        + `<polygon points="${pts([[-4, 20, 0], [4, 20, 0], [4, 20, 14], [-4, 20, 14]])}" fill="${roof.right}"/>`
        + `<polygon points="${pts([[24, -6, 34], [24, -2, 34], [24, -2, 60], [24, -6, 60]])}" fill="${hsl(0, 0, 70)}"/>`
        + `<polygon points="${pts([[24, -2, 60], [24, 12, 55], [24, -2, 50]])}" fill="${hsl(t.h, 80, 60)}"/>`;
    },
  };

  window.ILLUSTRATION_SUBJECTS = Object.keys(THEMES);

  window.illustration = function (subject, uid) {
    const key = THEMES[subject] ? subject : "기타";
    const t = THEMES[key];
    const id = `il${uid}`;
    return `<svg class="illust" viewBox="0 0 200 140" role="img" aria-label="${key} 일러스트" preserveAspectRatio="xMidYMid meet" overflow="visible">
      <defs>
        <linearGradient id="${id}-bg" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="${t.bg[0]}"/><stop offset="1" stop-color="${t.bg[1]}"/></linearGradient>
        <filter id="${id}-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
        <filter id="${id}-soft" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="3" stdDeviation="3" flood-opacity=".18"/></filter>
      </defs>
      <rect x="-300" y="-300" width="800" height="740" fill="url(#${id}-bg)"/>
      <circle cx="170" cy="12" r="46" fill="#fff" opacity=".35"/>
      <circle cx="18" cy="130" r="38" fill="#fff" opacity=".25"/>
      <ellipse cx="100" cy="118" rx="70" ry="12" fill="${hsl(t.h, 30, 30)}" opacity=".22" filter="url(#${id}-blur)"/>
      <g transform="translate(100 92) scale(1.32) translate(-100 -58)">${SCENES[key](t, id)}</g>
    </svg>`;
  };
})();
