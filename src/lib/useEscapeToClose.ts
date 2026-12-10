"use client";

/**
 * useEscapeToClose.ts — close a pop-up with Esc, unless something inside it
 * used the key first.
 *
 * A pop-up holds things that answer Esc themselves: the ID box editor, a
 * sheet's box editor and right-click menu, the passport / visa viewer. Each
 * marks the key as handled with preventDefault(). They listen on document or
 * window, and may have been registered before or after this, so the decision
 * waits until the whole key event has been dispatched — then the pop-up closes
 * only if nothing inside claimed it. So Esc backs out one layer at a time: the
 * open editor first, the pop-up on the next press.
 */

import { useEffect, useRef } from "react";

export function useEscapeToClose(active: boolean, onEscape: () => void): void {
  // Always the latest handler, without re-subscribing on every render
  const handler = useRef(onEscape);
  useEffect(() => { handler.current = onEscape; });

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      // Held keys and IME composition (typing Chinese, say) are not a request
      if (e.key !== "Escape" || e.repeat || e.isComposing) return;
      window.setTimeout(() => { if (!e.defaultPrevented) handler.current(); }, 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}
