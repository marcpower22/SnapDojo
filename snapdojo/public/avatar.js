// "Code monster" avatars. users.avatar is either a numeric seed (a random monster, deterministic)
// or a character built in the maker: "m1.color.shape.eyes.top.mouth.belly.extra.background" (part indexes).
(function () {
  function rng(seed) {
    let a = Number(seed) >>> 0 || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const COLORS = ['#c04bf2', '#70f63f', '#d53f88', '#7fbcf9', '#a23ad6', '#56d128', '#e0609f', '#5aa6f2', '#d17af5', '#93f86c', '#b02c6c', '#a6d0fb'];
  
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.max(0, Math.min(255, Math.round(v + amt))));
    return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  }

  const BACKGROUNDS = [null, '#f2f2f2', '#fff2c1', '#cfe5fd', '#e6c4f7', '#f8cfe1', '#d4fcc5'];
  // The maker's parts, in the order they are stored. Only ever append options: saved avatars hold indexes.
  const PARTS = [
    { key: 'color', label: 'Colour', options: COLORS.map((c, i) => `Colour ${i + 1}`), swatches: COLORS },
    { key: 'shape', label: 'Body', options: ['Round', 'Square', 'Drop'] },
    { key: 'eyes', label: 'Eyes', options: ['One', 'Two', 'Three'] },
    { key: 'top', label: 'Head', options: ['Plain', 'Horns', 'Antennae', 'Ears'] },
    { key: 'mouth', label: 'Mouth', options: ['Smile', 'Grin', 'Surprised', 'Wavy'] },
    { key: 'belly', label: 'Belly', options: ['None', 'Patch'] },
    { key: 'extra', label: 'Accessory', options: ['None', 'Glasses', 'Bow tie', 'Party hat', 'Crown', 'Headphones', 'Cap'] },
    { key: 'bg', label: 'Background', options: ['None', 'Grey', 'Cream', 'Blue', 'Purple', 'Pink', 'Green'], swatches: BACKGROUNDS },
  ];

  // the order of the r() calls must not change, or everybody's random monster would change
  function fromSeed(seed) {
    const r = rng(seed);
    const color = Math.floor(r() * COLORS.length);
    const shape = Math.floor(r() * 3);
    const eyes = Math.floor(r() * 3);
    const top = Math.floor(r() * 4);
    const mouth = Math.floor(r() * 4);
    const belly = r() > 0.5 ? 1 : 0;
    return { color, shape, eyes, top, mouth, belly, extra: 0, bg: 0 };
  }
  function parse(value) {
    const v = String(value);
    if (!v.startsWith('m1.')) return fromSeed(v);
    const n = v.split('.').slice(1);
    return Object.fromEntries(PARTS.map((p, i) => [p.key, Number(n[i]) < p.options.length ? Number(n[i]) : 0]));
  }
  const serialize = cfg => `m1.${PARTS.map(p => cfg[p.key]).join('.')}`;

  function accessory(extra, eyeXs, eyeY, er) {
    const ink = '#24132e';
    if (extra === 1) { // one frame around each eye
      const y = x => (eyeXs.length === 3 && x === 50 ? eyeY - 8 : eyeY);
      return eyeXs.map(x => `<circle cx="${x}" cy="${y(x)}" r="${er + 2}" fill="none" stroke="${ink}" stroke-width="2.5"/>`).join('')
        + eyeXs.slice(1).map((x, i) => `<line x1="${eyeXs[i] + er + 2}" y1="${y(eyeXs[i])}" x2="${x - er - 2}" y2="${y(x)}" stroke="${ink}" stroke-width="2.5"/>`).join('');
    }
    if (extra === 2) return `<path d="M50 90 L35 83 L35 97 Z M50 90 L65 83 L65 97 Z" fill="#d53f88" stroke="${ink}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="50" cy="90" r="4" fill="${ink}"/>`;
    if (extra === 3) return `<path d="M50 2 L36 28 Q50 34 64 28 Z" fill="#7fbcf9" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/><circle cx="50" cy="4" r="4" fill="#d53f88"/>`;
    if (extra === 4) return `<path d="M32 28 L30 8 L41 18 L50 4 L59 18 L70 8 L68 28 Z" fill="#ffd23f" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/>`;
    if (extra === 5) return `<path d="M13 54 C10 6 90 6 87 54" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/><rect x="5" y="44" width="13" height="24" rx="6" fill="${ink}"/><rect x="82" y="44" width="13" height="24" rx="6" fill="${ink}"/>`;
    if (extra === 6) return `<path d="M28 30 C28 6 72 6 72 30 Z" fill="#8a24b8"/><rect x="50" y="25" width="38" height="7" rx="3.5" fill="#6d1a93"/>`;
    return '';
  }

  function avatarSVG(value) {
    const cfg = parse(value);
    const body = COLORS[cfg.color], dark = shade(body, -45), light = shade(body, 60);
    const { shape, top, mouth, belly, extra } = cfg;
    const eyes = 1 + cfg.eyes;
    let s = cfg.bg ? `<circle cx="50" cy="50" r="50" fill="${BACKGROUNDS[cfg.bg]}"/>` : '';

    // top decoration (behind body)
    if (top === 1) s += `<path d="M30 30 L22 6 L42 24 Z M70 30 L78 6 L58 24 Z" fill="${dark}"/>`;
    if (top === 2) s += `<line x1="38" y1="26" x2="30" y2="6" stroke="${dark}" stroke-width="4" stroke-linecap="round"/><circle cx="30" cy="6" r="5" fill="${light}"/>
                         <line x1="62" y1="26" x2="70" y2="6" stroke="${dark}" stroke-width="4" stroke-linecap="round"/><circle cx="70" cy="6" r="5" fill="${light}"/>`;
    if (top === 3) s += `<circle cx="24" cy="30" r="12" fill="${dark}"/><circle cx="76" cy="30" r="12" fill="${dark}"/>`;

    // body
    if (shape === 0) s += `<ellipse cx="50" cy="58" rx="38" ry="38" fill="${body}"/>`;
    if (shape === 1) s += `<rect x="13" y="20" width="74" height="76" rx="26" fill="${body}"/>`;
    if (shape === 2) s += `<path d="M50 16 C80 16 90 46 90 70 C90 92 72 96 50 96 C28 96 10 92 10 70 C10 46 20 16 50 16 Z" fill="${body}"/>`;
    if (belly) s += `<ellipse cx="50" cy="80" rx="22" ry="14" fill="${light}" opacity=".55"/>`;

    // eyes
    const eyeY = 50;
    const eyeXs = eyes === 1 ? [50] : eyes === 2 ? [36, 64] : [30, 50, 70];
    const er = eyes === 1 ? 14 : eyes === 2 ? 10 : 8;
    for (const x of eyeXs) {
      const y = eyes === 3 && x === 50 ? eyeY - 8 : eyeY;
      s += `<circle cx="${x}" cy="${y}" r="${er}" fill="white"/><circle cx="${x + er * 0.25}" cy="${y + er * 0.15}" r="${er * 0.5}" fill="#24132e"/><circle cx="${x + er * 0.4}" cy="${y - er * 0.1}" r="${er * 0.17}" fill="white"/>`;
    }

    // mouth
    const my = 72;
    if (mouth === 0) s += `<path d="M38 ${my} Q50 ${my + 12} 62 ${my}" stroke="#24132e" stroke-width="4" fill="none" stroke-linecap="round"/>`;
    if (mouth === 1) s += `<path d="M36 ${my - 2} Q50 ${my + 16} 64 ${my - 2} Z" fill="#24132e"/><rect x="45" y="${my - 2}" width="5" height="5" fill="white"/><rect x="51" y="${my - 2}" width="5" height="5" fill="white"/>`;
    if (mouth === 2) s += `<circle cx="50" cy="${my + 2}" r="6" fill="#24132e"/>`;
    if (mouth === 3) s += `<path d="M38 ${my} Q44 ${my + 6} 50 ${my} Q56 ${my + 6} 62 ${my}" stroke="#24132e" stroke-width="4" fill="none" stroke-linecap="round"/>`;

    s += accessory(extra, eyeXs, eyeY, er);

    return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">${s}</svg>`;
  }

  window.avatarMaker = { PARTS, parse, serialize };
  window.avatarHTML = function (seed, size = 64) {
    return `<span class="avatar" style="width:${size}px;height:${size}px">${avatarSVG(seed)}</span>`;
  };
})();
