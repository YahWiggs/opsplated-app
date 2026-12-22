import Link from "next/link";
import s from "./home.module.css";

function LogoMark({ size = 40 }: { size?: number }) {
  return (
    <svg className={s.logo} width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="58" fill="#16233f" />
      <circle cx="60" cy="60" r="43" fill="none" stroke="#f5b83d" strokeWidth="7" />
      <path d="M39 61 L54 76 L84 43" fill="none" stroke="#fff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <Link className={s.brand} href="/">
      <LogoMark />
      <b>
        Ops<span>Plated</span>
      </b>
    </Link>
  );
}

/** Top bar shared by the home page and the Excel Toolkit page. */
export function SiteHeader({ signedIn, showPricing }: { signedIn: boolean; showPricing: boolean }) {
  return (
    <nav className={`${s.wrap} ${s.nav}`} aria-label="Main">
      <Wordmark />
      <div className={s.navLinks}>
        <Link className={s.wideOnly} href="/#features">Features</Link>
        {showPricing && <Link className={s.wideOnly} href="/#pricing">Pricing</Link>}
        {signedIn ? (
          <Link className={`${s.btn} ${s.sm}`} href="/app">Go to my dashboard</Link>
        ) : (
          <>
            <Link href="/sign-in">Log in</Link>
            <Link className={`${s.btn} ${s.sm} ${s.wideOnly}`} href="/sign-up">{showPricing ? "Start free trial" : "Create account"}</Link>
          </>
        )}
      </div>
    </nav>
  );
}
