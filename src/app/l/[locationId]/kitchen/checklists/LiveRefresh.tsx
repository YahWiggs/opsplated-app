"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

const EVERY_MS = 15_000;
/** Stop asking once nobody has touched the page for this long, so a forgotten tab doesn't load the server all day. */
const IDLE_MS = 15 * 60_000;

/** Keeps the page current while it's on screen, so tasks one person checks off show up for everyone else. */
export function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    let last = Date.now();
    let touched = Date.now();
    const update = () => {
      last = Date.now();
      router.refresh();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - touched < IDLE_MS) update();
    }, EVERY_MS);
    /** Coming back to the page, or touching it after a break, catches up right away. */
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      touched = Date.now();
      if (touched - last > EVERY_MS) update();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [router]);
  return null;
}
