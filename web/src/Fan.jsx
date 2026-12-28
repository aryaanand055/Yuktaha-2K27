// The peacock from the Yuktaha logo, reduced to its tail. Three rows of feathers open once, on load.
const rows = [
  { count: 15, length: 520, spread: 168, scale: 1.12 },
  { count: 12, length: 400, spread: 150, scale: 1 },
  { count: 9, length: 285, spread: 128, scale: 0.86 },
];

export const Fan = () => (
  <svg className="fan" viewBox="-640 -640 1280 660" aria-hidden="true">
    <defs>
      <g id="eye">
        <path d="M0-74C46-40 50 12 0 66-50 12-46-40 0-74Z" fill="var(--yellow)" />
        <path d="M0-50C31-26 34 12 0 48-34 12-31-26 0-50Z" fill="var(--teal)" />
        <path d="M0-28C18-14 20 10 0 30-20 10-18-14 0-28Z" fill="#9fd8d3" />
        <circle r="12" cy="4" fill="var(--ink)" />
      </g>
    </defs>
    {rows.map((row, r) =>
      Array.from({ length: row.count }, (_, i) => {
        const angle = -row.spread / 2 + (row.spread * i) / (row.count - 1);
        return (
          <g key={`${r}-${i}`} className="feather" style={{ '--to': `${angle}deg`, '--wait': `${r * 90}ms` }}>
            <path d={`M0 0V${-row.length + 40}`} stroke="var(--yellow)" strokeWidth="4" />
            <use href="#eye" transform={`translate(0 ${-row.length}) scale(${row.scale})`} />
          </g>
        );
      }),
    )}
    <circle r="205" fill="var(--ink)" stroke="var(--yellow)" strokeWidth="6" />
  </svg>
);
