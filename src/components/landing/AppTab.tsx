"use client";
import Link from "next/link";
import { PLANS, planPrice, TRIAL_DAYS } from "@/domain/billing";
import s from "./landing.module.css";

const GROUPS: { title: string; color: string; items: [string, string][] }[] = [
  {
    title: "Money",
    color: "#16233f",
    items: [
      ["Overview", "Past week next to year to date, average check and your top 5 sellers at a glance."],
      ["Invoices", "Upload vendor invoices and receipts. Math and duplicate checks catch mistakes before they post."],
      ["Sales", "Import your POS sales reports. Daily or by period, with tips and check counts."],
      ["Food cost", "Actual against theoretical food cost from your counts, recipes and product mix."],
      ["Budget", "Track equipment, upgrades and upcoming expenses so nothing sneaks up on you."],
    ],
  },
  {
    title: "Kitchen",
    color: "#15803d",
    items: [
      ["Temp logs", "Four checks a day with initials. Readings glow green or red, with a corrective action for every miss."],
      ["Inventory counts", "Count on your phone by case, pack or unit, in the order your shelves are set up."],
      ["Recipes", "Versioned recipe books, so you can see what changed and when."],
      ["Prep sheet", "What to make today, worked out from recent sales and what's on hand."],
      ["Waste", "Log what gets thrown out and see what it costs."],
    ],
  },
  {
    title: "People",
    color: "#c2410c",
    items: [
      ["Schedule", "A week board with shift notes, requests and swaps, and a one-page print."],
      ["Labor", "Import payroll and labor files. Hours, overtime and labor % calculate for you."],
      ["Tip tracker", "Split in-store tips by hours worked, and catering tips with just the crew on that order."],
      ["Checklists", "Opening, closing, cleaning and stocking lists by shift and position."],
      ["Team logins", "Owners choose what managers and team members can see. Crew get a simple phone view."],
    ],
  },
];

const STEPS: [string, string][] = [
  ["Create your account", "Add your restaurant and set your food cost and labor targets."],
  ["Upload what you already have", "Invoices, POS sales reports and payroll exports. The app reads them for you."],
  ["Hand your team a login", "Crew log temps, counts and checklists from their phones. You see it all in one place."],
];

export function AppTab({ signedIn, showPricing, onSeeToolkit }: { signedIn: boolean; showPricing: boolean; onSeeToolkit: () => void }) {
  return (
    <>
      <div className={s.opener}>
        <div className={s.wrap}>
          <header className={s.hero}>
            <p className={s.kicker}>The OpsPlated app</p>
            <h1>Run your restaurant. Not your spreadsheets.</h1>
            <p className={s.sub}>
              Everything from the Toolkit and more, online. Invoices, sales, inventory, food cost, labor, tips, scheduling and
              temp logs in one place, on any phone, with a login for every member of your team.
            </p>
            <div className={s.cta}>
              {signedIn ? (
                <Link className={s.btn} href="/app">
                  Go to my dashboard
                </Link>
              ) : (
                <>
                  <Link className={s.btn} href="/sign-in">
                    Log in
                  </Link>
                  <Link className={`${s.btn} ${s.ghost}`} href="/sign-up">
                    {showPricing ? `Start ${TRIAL_DAYS}-day free trial` : "Create an account"}
                  </Link>
                </>
              )}
            </div>
            <p className={s.fine}>
              Prefer files you own?{" "}
              <button type="button" className={s.inlineLink} onClick={onSeeToolkit}>
                The Excel Toolkit is still available
              </button>
              .
            </p>
          </header>
        </div>
      </div>

      <main className={s.wrap}>
        <section className={s.block} aria-labelledby="feat-h">
          <div className={s.head}>
            <h2 id="feat-h">What&apos;s inside</h2>
            <p className={s.lead}>Use what you need and leave the rest. Every section works on its own.</p>
          </div>
          <div className={s.menu}>
            {GROUPS.map((g) => (
              <div key={g.title} className={s.mg} style={{ "--gc": g.color } as React.CSSProperties}>
                <h3>{g.title}</h3>
                <ul>
                  {g.items.map(([name, desc]) => (
                    <li key={name}>
                      <div className={s.mtop}>
                        <b>{name}</b>
                      </div>
                      <p>{desc}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className={s.block} aria-labelledby="how-h">
          <div className={s.head}>
            <h2 id="how-h">Up and running in an afternoon</h2>
          </div>
          <ol className={s.steps}>
            {STEPS.map(([t, d]) => (
              <li key={t}>
                <b>{t}</b>
                <p>{d}</p>
              </li>
            ))}
          </ol>
        </section>

        {showPricing && (
          <section className={s.block} aria-labelledby="price-h">
            <div className={s.head}>
              <h2 id="price-h">One price, everything included</h2>
              <p className={s.lead}>Free for {TRIAL_DAYS} days. Every feature, with logins for your whole team. Cancel any time. Sales tax is added where it applies.</p>
            </div>
            <div className={s.cmpGrid}>
              <div className={s.price}>
                <h3>Monthly</h3>
                <p><b>{planPrice(PLANS.monthly)}</b> a month per location</p>
              </div>
              <div className={s.price}>
                <h3>Annual</h3>
                <p><b>{planPrice(PLANS.annual)}</b> a year per location. That&apos;s two months free.</p>
              </div>
            </div>
            {!signedIn && (
              <div className={s.cta} style={{ marginTop: 24 }}>
                <Link className={s.btn} href="/sign-up">Start {TRIAL_DAYS}-day free trial</Link>
              </div>
            )}
          </section>
        )}

        <section className={s.compare} aria-labelledby="cmp-h">
          <h2 id="cmp-h">Toolkit or app?</h2>
          <div className={s.cmpGrid}>
            <div>
              <h3>Excel Toolkit</h3>
              <ul>
                <li>Files you buy once and keep</li>
                <li>Works offline in Excel</li>
                <li>You type the numbers in</li>
                <li>Best for one manager</li>
              </ul>
              <button type="button" className={`${s.btn} ${s.secondary}`} onClick={onSeeToolkit}>
                See the Toolkit
              </button>
            </div>
            <div>
              <h3>OpsPlated app</h3>
              <ul>
                <li>Online, on any phone or computer</li>
                <li>Reads your invoices, sales and payroll files</li>
                <li>Logins for owners, managers and crew</li>
                <li>Best for a whole team</li>
              </ul>
              {signedIn ? (
                <Link className={s.btn} href="/app">
                  Go to my dashboard
                </Link>
              ) : (
                <Link className={s.btn} href="/sign-in">
                  Log in
                </Link>
              )}
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
