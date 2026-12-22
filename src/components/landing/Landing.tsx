"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AppTab } from "./AppTab";
import { ToolkitTab } from "./ToolkitTab";
import s from "./landing.module.css";

type Tab = "toolkit" | "app";

function LogoMark({ size = 44 }: { size?: number }) {
  return (
    <svg className={s.logo} width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="58" fill="#16233f" />
      <circle cx="60" cy="60" r="43" fill="none" stroke="#f5b83d" strokeWidth="7" />
      <circle cx="60" cy="60" r="31" fill="none" stroke="#f5b83d" strokeWidth="2" opacity=".55" />
      <path d="M39 61 L54 76 L84 43" fill="none" stroke="#fff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Landing({ signedIn, showPricing }: { signedIn: boolean; showPricing: boolean }) {
  const [tab, setTab] = useState<Tab>("toolkit");

  // #app opens the app tab, so the link can be shared or bookmarked.
  useEffect(() => {
    const read = () => setTab(window.location.hash === "#app" ? "app" : "toolkit");
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  function choose(next: Tab) {
    setTab(next);
    history.replaceState(null, "", next === "app" ? "#app" : window.location.pathname);
    window.scrollTo({ top: 0 });
  }

  return (
    <div className={s.page}>
      <div className={s.topbar}>
        <div className={s.wrap}>
          <div className={s.bar}>
            <Link className={s.brand} href="/">
              <LogoMark />
              <b>
                Ops<span>Plated</span>
              </b>
            </Link>
            <div className={s.barActions}>
              {signedIn ? (
                <Link className={`${s.btn} ${s.sm}`} href="/app">
                  Go to my dashboard
                </Link>
              ) : (
                <>
                  <Link className={`${s.loginLink}`} href="/sign-in">
                    Log in
                  </Link>
                  <Link className={`${s.btn} ${s.sm} ${s.hideXs}`} href="/sign-up">
                    Create account
                  </Link>
                </>
              )}
            </div>
          </div>

          <div className={s.tabs} role="tablist" aria-label="Choose a product">
            <button
              type="button"
              role="tab"
              id="tab-toolkit"
              aria-controls="panel-toolkit"
              aria-selected={tab === "toolkit"}
              className={s.tab}
              onClick={() => choose("toolkit")}
            >
              <span className={s.tabTitle}>Excel Toolkit</span>
              <span className={s.tabSub}>41 spreadsheets · one payment</span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-app"
              aria-controls="panel-app"
              aria-selected={tab === "app"}
              className={s.tab}
              onClick={() => choose("app")}
            >
              <span className={s.tabTitle}>
                OpsPlated App <em className={s.newBadge}>New</em>
              </span>
              <span className={s.tabSub}>Online · any phone · team logins</span>
            </button>
          </div>
        </div>
      </div>

      <div role="tabpanel" id="panel-toolkit" aria-labelledby="tab-toolkit" hidden={tab !== "toolkit"}>
        <ToolkitTab onSeeApp={() => choose("app")} />
      </div>
      <div role="tabpanel" id="panel-app" aria-labelledby="tab-app" hidden={tab !== "app"}>
        <AppTab signedIn={signedIn} showPricing={showPricing} onSeeToolkit={() => choose("toolkit")} />
      </div>

      <footer className={s.footer}>
        <div className={s.wrap}>
          <p>
            The calculators on this page run in your browser. Nothing you type in them is sent anywhere or saved.
          </p>
          <p>
            Sample numbers are illustrative only and are not benchmarks or promises of results. OpsPlated is a management aid,
            not legal, tax, accounting or payroll advice. Food safety, labor and scheduling rules vary by location. OpsPlated is
            not affiliated with any restaurant brand.
          </p>
          <p>© OpsPlated</p>
        </div>
      </footer>
    </div>
  );
}
