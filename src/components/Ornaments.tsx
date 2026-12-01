/** Original decorative SVGs for the Atelier theme (no external assets). */

export function Laurel({ className = "", flip = false }: { className?: string; flip?: boolean }) {
  const leaves = Array.from({ length: 7 }, (_, i) => i);
  return (
    <svg viewBox="0 0 60 120" className={className} aria-hidden style={flip ? { transform: "scaleX(-1)" } : undefined}>
      <path d="M40 115 C 18 90, 14 50, 34 6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      {leaves.map((i) => {
        const y = 100 - i * 13;
        const x = 30 - Math.sin(i / 2.2) * 9 + (i > 4 ? 4 : 0);
        return (
          <g key={i}>
            <ellipse cx={x - 9} cy={y} rx="9" ry="3.6" transform={`rotate(-35 ${x - 9} ${y})`} fill="currentColor" opacity="0.85" />
            <ellipse cx={x + 7} cy={y - 5} rx="8" ry="3.2" transform={`rotate(30 ${x + 7} ${y - 5})`} fill="currentColor" opacity="0.6" />
          </g>
        );
      })}
    </svg>
  );
}

export function WaxSeal({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 120" className={className} aria-hidden>
      <defs>
        <radialGradient id="wax" cx="38%" cy="32%" r="75%">
          <stop offset="0%" stopColor="#9b3446" />
          <stop offset="55%" stopColor="#6d1f2f" />
          <stop offset="100%" stopColor="#3e0e19" />
        </radialGradient>
        <linearGradient id="goldline" x1="0" x2="1">
          <stop offset="0%" stopColor="#b8914a" />
          <stop offset="50%" stopColor="#f1dfb4" />
          <stop offset="100%" stopColor="#9c7a3c" />
        </linearGradient>
      </defs>
      <path
        d="M60 6 C 74 4, 80 14, 92 16 C 104 20, 106 32, 112 42 C 118 54, 112 64, 114 76 C 114 90, 102 96, 94 106 C 84 114, 72 112, 60 116 C 46 116, 38 108, 26 104 C 14 98, 12 86, 8 74 C 4 62, 10 52, 8 40 C 10 26, 22 22, 30 14 C 40 6, 48 8, 60 6 Z"
        fill="url(#wax)"
      />
      <circle cx="60" cy="60" r="38" fill="none" stroke="url(#goldline)" strokeWidth="1.6" opacity="0.9" />
      <circle cx="60" cy="60" r="33" fill="none" stroke="url(#goldline)" strokeWidth="0.6" strokeDasharray="2 3" opacity="0.8" />
      <text x="60" y="70" textAnchor="middle" fontFamily="Georgia, serif" fontStyle="italic" fontSize="28" fill="url(#goldline)">
        B&amp;B
      </text>
    </svg>
  );
}

export function Candles({ className = "" }: { className?: string }) {
  const c = [
    { x: 40, h: 70 },
    { x: 70, h: 92 },
    { x: 100, h: 60 },
  ];
  return (
    <svg viewBox="0 0 140 170" className={className} aria-hidden>
      <defs>
        <radialGradient id="glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#f6dca0" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#f6dca0" stopOpacity="0" />
        </radialGradient>
      </defs>
      {c.map((k, i) => (
        <g key={i}>
          <circle cx={k.x} cy={150 - k.h - 14} r="18" fill="url(#glow)">
            <animate attributeName="r" values="16;19;16" dur={`${2.4 + i * 0.5}s`} repeatCount="indefinite" />
          </circle>
          <path d={`M${k.x} ${150 - k.h - 22} C ${k.x + 5} ${150 - k.h - 12}, ${k.x + 3} ${150 - k.h - 4}, ${k.x} ${150 - k.h - 3} C ${k.x - 3} ${150 - k.h - 4}, ${k.x - 5} ${150 - k.h - 12}, ${k.x} ${150 - k.h - 22} Z`} fill="#f3c66b" />
          <rect x={k.x - 7} y={150 - k.h} width="14" height={k.h} rx="2" fill="#f7ecd9" />
          <rect x={k.x - 7} y={150 - k.h} width="4" height={k.h} rx="2" fill="#ffffff" opacity="0.5" />
        </g>
      ))}
      <path d="M14 152 H126" stroke="#c4a46a" strokeWidth="2" />
      <path d="M30 158 H110" stroke="#c4a46a" strokeWidth="1" opacity="0.6" />
    </svg>
  );
}
