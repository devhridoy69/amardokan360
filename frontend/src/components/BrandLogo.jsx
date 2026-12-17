export default function BrandLogo({ cls = '' }) {
  return (
    <span className={`brand-logo ${cls}`} aria-label="AmarDokan360 logo">
      <span className="logo-line logo-line1">আমার
        <svg className="logo-pulse" viewBox="0 0 44 16" aria-hidden="true">
          <path d="M1 8h10l3-6 5 12 4-8 2 2h18" fill="none" stroke="#35b558"
            strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="logo-line logo-line2">দোকান<span className="logo360">360</span></span>
    </span>
  );
}
