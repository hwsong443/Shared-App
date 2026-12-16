/** Abstract, scalable decorative motifs. Hidden from assistive technology. */

export function LunchArt() {
  return (
    <svg className="card-art" viewBox="0 0 300 200" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">
      <g fill="none" stroke="#FFF6E2" strokeOpacity="0.85">
        <circle cx="200" cy="92" r="62" strokeWidth="1" />
        <circle cx="200" cy="92" r="50" strokeWidth="1" />
      </g>
      <circle cx="200" cy="92" r="36" fill="#FFF7E4" />
      <path d="M40 200 C120 170 190 120 300 92 L300 200 Z" fill="#F6BD7A" />
      <path d="M90 200 C160 182 230 150 300 128 L300 200 Z" fill="#EE9A5F" />
      <path d="M150 200 C210 190 260 172 300 158 L300 200 Z" fill="#DC7448" />
    </svg>
  );
}

export function DinnerArt() {
  return (
    <svg className="card-art" viewBox="0 0 300 200" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">
      <g fill="#F6E7B0">
        <path d="M216 56a42 42 0 1 0 30 70 34 34 0 1 1-30-70Z" />
        <path d="M150 52l2.4 6.6 6.6 2.4-6.6 2.4-2.4 6.6-2.4-6.6-6.6-2.4 6.6-2.4Z" />
        <path d="M262 64l2 5.4 5.4 2-5.4 2-2 5.4-2-5.4-5.4-2 5.4-2Z" />
        <path d="M188 118l1.4 3.6 3.6 1.4-3.6 1.4-1.4 3.6-1.4-3.6-3.6-1.4 3.6-1.4Z" />
        <circle cx="112" cy="34" r="2" />
        <circle cx="178" cy="22" r="1.6" />
        <circle cx="284" cy="38" r="2" />
        <circle cx="244" cy="22" r="1.4" />
        <circle cx="156" cy="104" r="1.6" />
      </g>
      <path d="M30 200 C120 176 200 120 300 96 L300 200 Z" fill="#2F6F5E" opacity="0.75" />
      <path d="M110 200 C180 186 240 160 300 146 L300 200 Z" fill="#1E5446" />
    </svg>
  );
}

export function NeutralLines() {
  return (
    <svg className="detail-art" viewBox="0 0 300 120" preserveAspectRatio="xMaxYMax slice" aria-hidden="true" focusable="false">
      <g fill="none" stroke="#FFFFFF" strokeOpacity="0.14" strokeWidth="1">
        {Array.from({ length: 7 }, (_, i) => (
          <path key={i} d={`M${120 + i * 10} 120 C${180 + i * 8} ${96 - i * 6} ${240 + i * 4} ${78 - i * 6} 300 ${70 - i * 8}`} />
        ))}
      </g>
    </svg>
  );
}
