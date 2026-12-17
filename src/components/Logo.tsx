export function Logo({ size = 36 }: { size?: number }) {
  return (
    <span className="brand">
      <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="58" fill="#16233f" />
        <circle cx="60" cy="60" r="43" fill="none" stroke="#f5b83d" strokeWidth="7" />
        <circle cx="60" cy="60" r="31" fill="none" stroke="#f5b83d" strokeWidth="2" opacity=".55" />
        <path d="M39 61 L54 76 L84 43" fill="none" stroke="#fff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <b>
        Ops<span>Plated</span>
      </b>
    </span>
  );
}
