"use client";
/* eslint-disable @next/next/no-img-element -- static, already-sized previews; plain <img> keeps them simple */
import { useEffect, useRef, useState } from "react";
import { FEATURE_GROUPS, FEATURES } from "./features";
import s from "./home.module.css";

function Arrow({ d }: { d: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Click, use the arrows, or swipe through a real screen of every feature. */
export function Showcase() {
  const track = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [active, setActive] = useState(0);

  useEffect(() => () => clearTimeout(settle.current), []);

  const slideLeft = (t: HTMLElement, i: number) => (t.children[i] as HTMLElement).offsetLeft - (t.children[0] as HTMLElement).offsetLeft;

  function select(i: number) {
    setActive(i);
    // On phones the names are one sideways row: keep the current one in view.
    const row = tabs.current;
    const b = row?.querySelectorAll("button")[i];
    if (row && b && row.scrollWidth > row.clientWidth) {
      row.scrollTo({ left: row.scrollLeft + b.getBoundingClientRect().left - row.getBoundingClientRect().left - 60 });
    }
  }

  function go(to: number) {
    const i = (to + FEATURES.length) % FEATURES.length;
    const t = track.current;
    if (t) {
      const jump = Math.abs(i - active) > 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      t.scrollTo({ left: slideLeft(t, i), behavior: jump ? "instant" : "smooth" });
    }
    select(i);
  }

  /** After a swipe comes to rest, mark the feature it landed on. */
  function onScroll() {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      const t = track.current;
      if (!t) return;
      const i = Math.round(t.scrollLeft / slideLeft(t, 1));
      if (i !== active) select(i);
    }, 120);
  }

  return (
    <section id="features" className={`${s.band} ${s.pale}`} aria-labelledby="features-h">
      <div className={s.wrap}>
        <div className={s.showHead}>
          <h2 id="features-h">Click through the whole app</h2>
          <div className={s.arrows}>
            <span aria-live="polite">
              {active + 1} of {FEATURES.length}
            </span>
            <button type="button" aria-label="Previous feature" onClick={() => go(active - 1)}>
              <Arrow d="M12.5 4 L6.5 10 L12.5 16" />
            </button>
            <button type="button" aria-label="Next feature" onClick={() => go(active + 1)}>
              <Arrow d="M7.5 4 L13.5 10 L7.5 16" />
            </button>
          </div>
        </div>
        <div className={s.show}>
          <div ref={tabs} className={s.showTabs}>
            {FEATURE_GROUPS.map((g) => (
              <div key={g} className={s.showGroup} role="group" aria-label={g}>
                <p>{g}</p>
                {FEATURES.map((f, i) =>
                  f.group === g ? (
                    <button key={f.name} type="button" aria-pressed={i === active} onClick={() => go(i)}>
                      {f.name}
                    </button>
                  ) : null,
                )}
              </div>
            ))}
          </div>
          <div ref={track} className={s.track} onScroll={onScroll} tabIndex={0} role="region" aria-label="App screens, scroll sideways">
            {FEATURES.map((f) => (
              <figure key={f.name}>
                <img src={`/landing/${f.image}.webp`} width={1640} height={1050} alt={`The ${f.name} screen in OpsPlated`} loading="lazy" />
                <figcaption>
                  <b>{f.name}</b>
                  <span>{f.line}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
