/* eslint-disable @next/next/no-img-element -- static, already-sized previews; plain <img> keeps them simple */
import Link from "next/link";
import { PLANS, planPrice, TRIAL_DAYS } from "@/domain/billing";
import { FEATURES } from "./features";
import { LeaveOffer } from "./LeaveOffer";
import { Showcase } from "./Showcase";
import { SiteHeader, Wordmark } from "./SiteHeader";
import { LAUNCH_PRICE } from "./toolkitOffer";
import s from "./home.module.css";

function Points({ items }: { items: string[] }) {
  return (
    <ul className={s.points}>
      {items.map((x) => (
        <li key={x}>
          <svg width="20" height="24" viewBox="0 0 20 24" aria-hidden="true">
            <path d="M3 13 L8 18 L17 7" fill="none" stroke="#c07f00" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {x}
        </li>
      ))}
    </ul>
  );
}

export function Landing({ signedIn, showPricing }: { signedIn: boolean; showPricing: boolean }) {
  const cta = signedIn ? { href: "/app", label: "Go to my dashboard" } : { href: "/sign-up", label: showPricing ? `Start ${TRIAL_DAYS}-day free trial` : "Create an account" };
  const faq: [string, string][] = [
    ["Do I need to install anything?", "No. It runs in the browser on any phone, tablet or computer. Your team just logs in."],
    ["How do my numbers get in?", "Upload vendor invoices, POS sales reports and payroll exports, or type them in. You review everything before it counts."],
    ["Can I choose what my team sees?", "Yes. Owners pick what managers, shift leads and crew can open, down to each section."],
  ];
  if (showPricing) faq.push([`What happens after the ${TRIAL_DAYS} days?`, "Your plan starts at the price you picked. Cancel before then and you pay nothing."]);

  return (
    <div className={s.page}>
      <header className={s.top}>
        <SiteHeader signedIn={signedIn} showPricing={showPricing} />
        <div className={s.wrap}>
          <h1>Know your food cost every week, not at month end.</h1>
          <div className={s.heroRow}>
            <p className={s.sub}>
              OpsPlated puts your invoices, sales, inventory, schedule, tips and temp logs in one app that your whole team can use from a
              phone.
            </p>
            <div className={s.heroCta}>
              <div className={s.btns}>
                <Link className={s.btn} href={cta.href}>{cta.label}</Link>
                <a className={`${s.btn} ${s.ghost}`} href="#features">See how it works</a>
              </div>
              {showPricing && !signedIn && <p>Then {planPrice(PLANS.monthly)} a month per location, plus tax where it applies. Cancel any time.</p>}
            </div>
          </div>
          <div className={s.heroPic}>
            <img src="/landing/hero-overview.webp" width={2200} height={1375} fetchPriority="high" alt="The OpsPlated overview: past week net sales, purchasing ratio, food purchases, average check and top five sellers" />
          </div>
        </div>
      </header>

      <main>
        <Showcase />

        <div className={`${s.band} ${s.rows}`}>
          <section className={`${s.wrap} ${s.row}`}>
            <div className={s.rowText}>
              <h2>See the gap between what you used and what you should have</h2>
              <p>
                Count at the start and end of the week, post your invoices, and OpsPlated compares your actual food cost with what your
                recipes say it should be. The gap is waste, over-portioning or a bad count, and now you can go find it.
              </p>
              <Points items={["Actual and theoretical food cost, side by side", "Counts by case, pack or unit, from your phone"]} />
            </div>
            <img className={s.shot} src="/landing/week-food-cost.webp" width={1800} height={756} loading="lazy" alt="Food cost for one week: 29.46% actual, 28.40% theoretical, a gap of 1.06 points" />
          </section>
          <section className={`${s.wrap} ${s.row} ${s.flip}`}>
            <div className={s.rowText}>
              <h2>Catch the bad invoice before you pay it</h2>
              <p>
                Upload the invoice when the truck leaves. The app adds up every line, checks it against the total, and stops the same
                invoice from being entered twice.
              </p>
              <Points items={["Line-by-line math check", "Duplicates blocked", "Stock updates when you approve"]} />
            </div>
            <img className={s.shot} src="/landing/invoice-review.webp" width={1315} height={1255} loading="lazy" alt="Invoice review screen with the lines adding up and marked Balanced" />
          </section>
        </div>

        <section className={s.gold}>
          <div className={s.wrap}>
            <div className={s.goldHead}>
              <h2>Build the week and watch the labor cost as you go</h2>
              <p>
                Drag shifts, post the week, and let people ask for time off or swap in the app. You see hours, cost and overtime warnings
                before the week starts.
              </p>
            </div>
            <div className={s.goldPic}>
              <img src="/landing/schedule-board.webp" width={2200} height={1410} loading="lazy" alt="Weekly schedule board with color-coded shifts, 252 scheduled hours and $4,135 labor cost" />
            </div>
          </div>
        </section>

        {showPricing && (
          <section id="pricing" className={`${s.band} ${s.pale}`}>
            <div className={`${s.wrap} ${s.pricing}`}>
              <div className={s.rowText}>
                <h2>One price per location. Try it free for {TRIAL_DAYS} days.</h2>
                <p>
                  All {FEATURES.length} features and a login for everyone on your team, on any phone, tablet or computer. You add a card to
                  start, and you are not charged until the trial ends.
                </p>
              </div>
              <div className={s.priceCard}>
                <div className={s.prices}>
                  <p>
                    Monthly <b>{planPrice(PLANS.monthly)}</b> <span>a month</span>
                  </p>
                  <p>
                    Yearly <b>{planPrice(PLANS.annual)}</b> <span>a year, two months free</span>
                  </p>
                </div>
                <Link className={s.btn} href={cta.href}>{cta.label}</Link>
                <p className={s.taxNote}>Sales tax is added where it applies.</p>
              </div>
            </div>
          </section>
        )}

        <div className={`${s.band} ${s.wrap} ${s.about}`}>
          <section>
            <h2>Built by a restaurant manager</h2>
            <p>
              I&apos;m Ben Wiggins. I spent over a decade in restaurants and worked my way up from entry level to General Manager. I know
              what it&apos;s like to build schedules and spreadsheets when you&apos;d rather be with your team or at home. That&apos;s why I
              made OpsPlated.
            </p>
            <p className={s.sig}>Ben Wiggins, Founder</p>
          </section>
          <section>
            <h2>Questions</h2>
            {faq.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </section>
        </div>

        <section className={`${s.wrap} ${s.toolkit}`}>
          <div className={s.toolkitText}>
            <h2>Want to start with a spreadsheet?</h2>
            <p>
              The Excel Toolkit has 41 tools and a manager&apos;s playbook for {LAUNCH_PRICE}, paid once. It&apos;s a good way to see what
              the app does for you automatically.
            </p>
            <Link href="/toolkit">See the Excel Toolkit</Link>
          </div>
          <div className={s.toolkitPic}>
            <img src="/toolkit/home.webp" width={1100} height={718} loading="lazy" alt="The Start Here tab of the Excel Toolkit" />
          </div>
        </section>
      </main>

      <footer className={s.foot}>
        <div className={s.wrap}>
          <Wordmark />
          <p>
            Screens show a made-up restaurant with sample numbers. They are not benchmarks or promises of results. OpsPlated is a management
            aid, not legal, tax, accounting or payroll advice. Food safety, labor and scheduling rules vary by location. OpsPlated is not
            affiliated with any restaurant brand. © OpsPlated
          </p>
        </div>
      </footer>
      {!signedIn && <LeaveOffer />}
    </div>
  );
}
