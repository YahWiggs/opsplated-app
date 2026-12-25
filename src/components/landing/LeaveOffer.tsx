"use client";
/* eslint-disable @next/next/no-img-element -- one static preview */
import { useEffect, useRef } from "react";
import { CHECKOUT_URL, LAUNCH_PRICE } from "./toolkitOffer";
import s from "./home.module.css";

const SEEN_KEY = "opsplated-leave-offer";
const QUIET_DAYS = 7;

function seenRecently(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(SEEN_KEY) ?? 0) < QUIET_DAYS * 86_400_000;
  } catch {
    return false; // storage blocked: the offer still shows at most once per page load
  }
}

/**
 * Offers the spreadsheets when a visitor is about to leave: the mouse goes out the top of the
 * window, or on a touch screen they scroll quickly back up after reading at least half the page.
 */
export function LeaveOffer() {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (seenRecently()) return;
    let done = false;
    let deepest = 0;
    let from = { y: window.scrollY, at: 0 };

    function show() {
      if (done) return;
      done = true;
      try {
        localStorage.setItem(SEEN_KEY, String(Date.now()));
      } catch {}
      dialog.current?.showModal();
    }
    const onLeave = (e: MouseEvent) => {
      if (e.clientY <= 0) show();
    };
    const onScroll = () => {
      const y = window.scrollY;
      const now = Date.now();
      deepest = Math.max(deepest, (y + window.innerHeight) / document.documentElement.scrollHeight);
      if (y >= from.y || now - from.at > 600) from = { y, at: now };
      else if (deepest > 0.5 && from.y - y > window.innerHeight) show();
    };
    const touch = window.matchMedia("(hover: none)").matches;
    if (touch) window.addEventListener("scroll", onScroll, { passive: true });
    else document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("scroll", onScroll);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  const close = () => dialog.current?.close();
  return (
    <dialog ref={dialog} className={s.offer} aria-labelledby="offer-h" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className={s.offerIn}>
        <div className={s.offerPic}>
          <img src="/toolkit/labor.webp" width={1100} height={632} alt="The Labor Calculator spreadsheet" loading="lazy" />
        </div>
        <div className={s.offerText}>
          <h2 id="offer-h">Not ready for an app? Try the spreadsheets first.</h2>
          <p>41 Excel tools and a manager&apos;s playbook. Pay once, keep the files, and move up to the app whenever you want.</p>
          <a className={s.btn} href={CHECKOUT_URL}>
            Get the Toolkit for {LAUNCH_PRICE}
          </a>
          <button type="button" className={s.textBtn} onClick={close}>
            Keep looking at the app
          </button>
        </div>
        <button type="button" className={s.offerClose} aria-label="Close" onClick={close}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M3 3 L15 15 M15 3 L3 15" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </dialog>
  );
}
