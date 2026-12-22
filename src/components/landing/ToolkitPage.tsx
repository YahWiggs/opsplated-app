"use client";
/* eslint-disable @next/next/no-img-element -- small static previews; plain <img> keeps them simple */
import Link from "next/link";
import { useRef } from "react";
import { Calculators } from "./Calculators";
import { SiteHeader } from "./SiteHeader";
import { CHECKOUT_URL, LAUNCH_PRICE, REGULAR_PRICE } from "./toolkitOffer";
import s from "./toolkit.module.css";

const PREVIEWS = [
  ["home", 718, "Start Here tab with a row of six live numbers and colored cards linking to each tool", "Start Here:", "a live snapshot of your numbers, then a card for every tool."],
  ["labor", 632, "Labor Calculator tab showing inputs, results and an Over target flag", "Labor Calculator:", "labor % against your target and the hours to cut."],
  ["menu", 761, "Menu Engineering tab with menu items classed as Star, Plowhorse, Puzzle or Dog", "Menu Engineering:", "every item sorted into Star, Plowhorse, Puzzle or Dog."],
  ["schedule", 826, "Printable Schedule tab with a week of shift times by employee and weekly hours", "Printable Schedule:", "shift times for every day, ready to save as a PDF and text to the team."],
  ["temp", 778, "Temp Log tab with readings marked PASS or FAIL and a corrective action column", "Temp Log:", "PASS or FAIL on every reading, with a place for the fix."],
  ["receiving", 762, "Receiving Log tab with deliveries marked ACCEPT or REJECT", "Receiving Log:", "accept or reject every delivery at the door."],
  ["clean", 755, "Cleaning Schedule tab with a daily sign-off grid and a due-date list", "Cleaning Schedule:", "owners, standards and daily sign-offs."],
  ["catering", 744, "Catering Quote tab with order details, a quote total and estimated profit", "Catering Quote:", "your profit before you send the quote."],
  ["orders", 780, "Catering Order Tracker tab with orders, balances due and packout flags", "Catering Orders:", "every event from inquiry to follow-up, with a packout check."],
] as const;

type Item = [string, string, string];
const MENU: { title: string; color: string; items: Item[] }[] = [
  {
    title: "The numbers",
    color: "#16233f",
    items: [
      ["Labor Calculator", "Hours to cut", "Labor % of sales against your target, and the hours you can afford."],
      ["Food Cost", "Price to profit", "Cost every plate and find the price that hits your target."],
      ["Menu Engineering", "Stars and dogs", "Sorts every item by popularity and profit, with an action for each."],
      ["KPI Tracker", "Prime cost trend", "Twelve weeks of sales, labor and food cost, charted."],
      ["Inventory", "Auto order list", "Set par levels and the order quantity calculates itself."],
      ["Waste Log", "Where dollars go", "Log what you throw out and see which reasons cost the most."],
      ["Break-Even", "Your daily target", "What you must sell each month and day to cover your costs."],
      ["Daily Sales", "Average check", "Sales by channel, guests and a comparison with last year."],
      ["Monthly P&L", "Twelve months", "Prime cost and profit for the year at a glance."],
      ["Labor Forecast", "Hours you can afford", "Forecast sales, then compare scheduled hours to your budget."],
      ["Labor Deployment", "Staff by the hour", "Plan headcount hour by hour from forecast sales."],
      ["Prep & Production", "Batches and waste", "Turn demand and stock into prep batches and track waste."],
    ],
  },
  {
    title: "Scheduling and people",
    color: "#c2410c",
    items: [
      ["Weekly Schedule", "Shift times", "Enter start and end times; hours, overtime and labor % calculate."],
      ["Printable Schedule", "Send it out", "A clean weekly schedule, no wages, ready to save as a PDF."],
      ["Availability", "Who can work", "A grid of who is free when, with daily coverage counts."],
      ["Overtime Tracker", "Near and over", "See who is close to overtime before the week ends."],
      ["Time Off Requests", "Who else is off", "Log requests and see who is already off on those dates."],
      ["Hiring Tracker", "Candidate pipeline", "Every candidate from application to hire."],
      ["Interview Guide", "Same questions", "Score every candidate on the same questions."],
      ["Onboarding", "30 and 90 days", "A new hire checklist that flags overdue check-ins."],
      ["Training Tracker", "Cards and modules", "Who is trained on what, and whose food handler card is expiring."],
      ["Cross-Training", "Coverage gaps", "Skills by station and a pay progression suggestion."],
      ["Performance Review", "Score and set goals", "A clean, printable review with an average and a rating."],
      ["Write-Up Form", "Print and sign", "A factual notice with expectations and signature lines."],
      ["Write-Up Log", "Spot patterns", "Every notice and follow-up date in one place."],
    ],
  },
  {
    title: "Food safety and cleaning",
    color: "#15803d",
    items: [
      ["Temp Log", "Pass or fail", "Enter the reading and the sheet checks it against the limit."],
      ["Receiving Log", "Accept or reject", "Check every delivery for temperature, packaging and dates."],
      ["Sanitizer Log", "Test strip readings", "Log sanitizer strength at the sink, dish machine and buckets."],
      ["Checklists", "Open to close", "Opening, closing, front of house, kitchen line, restrooms, receiving and packout."],
      ["Cleaning Schedule", "Owners and sign-offs", "Daily tasks plus monthly and quarterly due dates."],
      ["Ice Machine Log", "Safe ice", "Scheduled cleaning and service with due-date alerts."],
      ["Equipment Maintenance", "Before it breaks", "Every machine, its schedule, last service and cost."],
    ],
  },
  {
    title: "Guests, catering and growth",
    color: "#7c3aed",
    items: [
      ["Guest Feedback", "Days to resolve", "Log complaints, compliments and what you did about them."],
      ["Review Replies", "Ten templates", "Calm, kind replies for the reviews you will get."],
      ["Catering Quote", "Profit before you quote", "Price an order from your food cost and see your margin."],
      ["Catering Orders", "Packout checks", "Track every event and flag orders that need a packout check."],
      ["Catering CRM", "Who to call next", "Every catering customer, their last order and follow-up date."],
      ["Outreach Tracker", "Win rate", "Track each local business you contact and what happened."],
      ["Promo Calendar", "Plan and measure", "Schedule promotions, budgets and results."],
      ["Vendor Tracker", "Renewal alerts", "Costs, contract dates, insurance and review reminders."],
      ["Manager Log", "Shift handoffs", "One row per shift so nothing slips between managers."],
    ],
  },
];

const PLAYBOOK = [
  "The numbers that run your restaurant",
  "Scheduling and labor control",
  "Food cost, inventory and waste",
  "Cleaning procedures and food safety",
  "Opening, shift handoffs and closing",
  "Customer satisfaction and service recovery",
  "Sales conversion tips",
  "Catering",
  "Hiring, training and retention",
  "Outsourcing and getting help",
  "Your 30-60-90 day plan",
];

const FAQ: [string, string][] = [
  ["What do I need to open it?", "Microsoft Excel on a computer. The files are .xlsx for the workbook and a PDF for the playbook."],
  ["Is it for independent restaurants or chains?", "Both. Every tool runs on your own numbers and targets. If you work for a company, follow its policies where they apply."],
  ["Can I change it?", "Yes. Yellow cells are where you type. Black cells hold formulas. You can rename, add or remove rows and tabs to fit your operation."],
  ["Is the temperature log a legal standard?", "The default limits follow common FDA Food Code minimums and you can edit them. Your local health department sets the rules that apply to you, so confirm them there."],
  ["What's the difference between the Toolkit and the app?", "The Toolkit is a set of Excel files you buy once and keep. The OpsPlated app runs online, so your whole team can log in from any phone, and it reads your invoices, sales and payroll files for you."],
];

/** The Excel Toolkit sales page. The home page is about the app and links here. */
export function ToolkitPage({ signedIn, showPricing }: { signedIn: boolean; showPricing: boolean }) {
  const gallery = useRef<HTMLDivElement>(null);
  const slide = (dir: number) => {
    const g = gallery.current;
    const fig = g?.querySelector("figure");
    if (g && fig) g.scrollBy({ left: dir * (fig.getBoundingClientRect().width + 18), behavior: "smooth" });
  };

  return (
    <div className={s.page}>
      <div className={s.opener}>
        <SiteHeader signedIn={signedIn} showPricing={showPricing} />
        <div className={s.wrap}>
          <header className={s.hero}>
            <h1>Your restaurant is busy. Find out where the money goes.</h1>
            <p className={s.sub}>
              Forty-one working Excel tools, a manager&apos;s playbook and printable posters, built by a General Manager. Try
              four of them below with your own numbers before you pay anything.
            </p>
            <div className={s.cta}>
              <a className={s.btn} href={CHECKOUT_URL}>
                Get the Toolkit for {LAUNCH_PRICE}
              </a>
              <a className={s.linkish} href="#tools">
                Try the tools first
              </a>
            </div>
            <p className={s.fine}>One payment. Instant download. Nothing you type below leaves your device.</p>
          </header>

          <Link className={s.appTeaser} href="/">
            <span>
              <b>OpsPlated is now an app too.</b> Your team can log temps, counts and checklists from any phone.
            </span>
            <span className={s.arrow} aria-hidden="true">
              See the app →
            </span>
          </Link>

          <section id="tools" aria-labelledby="tools-h" className={s.toolsSection}>
            <h2 id="tools-h" className={s.h2sm}>
              Four tickets, four tools
            </h2>
            <p className={s.railnote}>These run the same math as the matching tabs in the workbook. Change any yellow number.</p>
            <Calculators />
          </section>
        </div>
      </div>

      <main className={s.wrap}>
        <section className={s.block} aria-labelledby="pv-h">
          <div className={s.head}>
            <h2 id="pv-h">This is the real file</h2>
            <p className={s.lead}>Screenshots of the workbook with its sample data. You swap in your numbers, and the colors and totals update.</p>
          </div>
          <div ref={gallery} className={s.gallery} tabIndex={0} role="region" aria-label="Workbook previews, scroll sideways"
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") { e.preventDefault(); slide(1); }
              if (e.key === "ArrowLeft") { e.preventDefault(); slide(-1); }
            }}
          >
            {PREVIEWS.map(([file, h, alt, title, cap], i) => (
              <figure key={file}>
                <img src={`/toolkit/${file}.webp`} width={1100} height={h} alt={alt} loading={i === 0 ? "eager" : "lazy"} />
                <figcaption>
                  <b>{title}</b> {cap}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className={s.gnav}>
            <button type="button" onClick={() => slide(-1)} aria-label="Previous preview">Previous</button>
            <button type="button" onClick={() => slide(1)} aria-label="Next preview">Next</button>
          </div>
          <p className={s.gfine}>Previews come from the workbook as rendered here. Excel will look slightly different.</p>
        </section>

        <section className={s.block} id="inside" aria-labelledby="in-h">
          <div className={s.head}>
            <h2 id="in-h">What&apos;s on the menu</h2>
            <p className={s.lead}>Forty-one tools in one workbook, all connected. Set your labor and food cost targets once and every tab reads them.</p>
          </div>
          <div className={s.menu}>
            {MENU.map((g) => (
              <div key={g.title} className={s.mg} style={{ "--gc": g.color } as React.CSSProperties}>
                <h3>{g.title}</h3>
                <ul>
                  {g.items.map(([name, tag, desc]) => (
                    <li key={name}>
                      <div className={s.mtop}>
                        <b>{name}</b>
                        <i aria-hidden="true" />
                        <em>{tag}</em>
                      </div>
                      <p>{desc}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className={s.block} aria-labelledby="pb-h">
          <div className={s.head}>
            <h2 id="pb-h">Plus the playbook</h2>
            <p className={s.lead}>The tools do the math. The 25-page playbook tells you what to do with the answers. Every chapter ends with one thing to do this week.</p>
          </div>
          <ol className={s.pb}>
            {PLAYBOOK.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
        </section>

        <section className={s.block} id="buy" aria-labelledby="buy-h">
          <div className={s.checkwrap}>
            <div>
              <h2 id="buy-h">Pay once. Run a tighter restaurant this week.</h2>
              <p className={s.lead}>Download the workbook and the playbook the moment you check out. Open it, replace the sample numbers with yours, and do your first weekly review in fifteen minutes.</p>
              <p className={s.lead}>You are buying files you can edit. Employees do not need accounts or logins.</p>
            </div>
            <div className={s.receipt}>
              <div className={s.paper}>
                <h3>Your check</h3>
                <p className={s.rsub}>OpsPlated Toolkit</p>
                {["Excel workbook, 41 tools", "Manager's Playbook, 25 pages", "Printable posters and guides, 11 pages", "Sample data on every tab"].map((l) => (
                  <div key={l} className={s.ln}>
                    <span>1</span>
                    <em>{l}</em>
                    <b>included</b>
                  </div>
                ))}
                <div className={s.total}>
                  <span>Total</span>
                  <span>
                    <s>{REGULAR_PRICE}</s>
                    <strong>{LAUNCH_PRICE}</strong>
                  </span>
                </div>
                <a className={`${s.btn} ${s.blockBtn}`} href={CHECKOUT_URL}>
                  Pay and download
                </a>
                <p className={s.after}>One payment. No subscription.</p>
              </div>
            </div>
          </div>
        </section>

        <section className={s.appBand} aria-labelledby="app-h">
          <h2 id="app-h">Want it online instead? The OpsPlated app is here.</h2>
          <p>The same kind of tools, online and on any phone, with logins for your team. It reads your invoices, sales and payroll files, so the numbers fill in for you.</p>
          <div>
            <Link className={s.btn} href="/">
              See the app
            </Link>
          </div>
        </section>

        <section className={s.block} aria-labelledby="ab-h">
          <div className={s.about}>
            <div className={s.badge} aria-hidden="true">BW</div>
            <div className={s.txt}>
              <h2 id="ab-h">Built by a restaurant manager, for restaurant managers</h2>
              <p>Hi, I&apos;m Ben Wiggins, founder of OpsPlated.</p>
              <p>With over a decade of hands-on restaurant industry experience, I&apos;ve worked my way up from an entry-level employee to General Manager. I&apos;ve experienced firsthand the challenges of managing employees, controlling labor costs, maintaining food safety standards, managing inventory, and keeping a restaurant running smoothly.</p>
              <p>I know what it&apos;s like to spend hours creating schedules, building spreadsheets from scratch, and handling paperwork when you&apos;d rather be focusing on your team, your customers, or simply enjoying your time off. That&apos;s exactly why I created OpsPlated.</p>
              <p>I believe running a successful restaurant shouldn&apos;t mean sacrificing your entire personal life.</p>
              <p className={s.sig}>Ben Wiggins, Founder, OpsPlated</p>
            </div>
          </div>
        </section>

        <section className={s.block} aria-labelledby="fq-h">
          <div className={s.head}>
            <h2 id="fq-h">Questions</h2>
          </div>
          {FAQ.map(([q, a]) => (
            <details key={q} className={s.faq}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </section>
      </main>

      <div className={s.sticky}>
        <div>
          <b>{LAUNCH_PRICE}</b>
          <small>One payment. Instant download.</small>
        </div>
        <a className={`${s.btn} ${s.sm}`} href={CHECKOUT_URL}>
          Get the Toolkit
        </a>
      </div>

      <footer className={s.footer}>
        <div className={s.wrap}>
          <p>The calculators on this page run in your browser. Nothing you type in them is sent anywhere or saved.</p>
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
