"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/ui/cn";

/**
 * Whether the reader has pressed a key or a pointer since the page loaded.
 * A view that appears after that appeared because of something they did —
 * a link, a "Clear location", a lookup — so focus follows them to it. One
 * that appears without it is the page loading (data arriving, a stored
 * location resolving), where moving focus would pull a screen reader away
 * from the top and skip the header.
 */
let readerHasActed = false;

function markActed(): void {
  readerHasActed = true;
}

if (typeof window !== "undefined") {
  // Capture phase, so a handler that stops propagation can't hide it.
  window.addEventListener("pointerdown", markActed, { capture: true });
  window.addEventListener("keydown", markActed, { capture: true });
}

/** Test seam: back to a freshly loaded page. */
export function resetViewHeadingForTests(): void {
  readerHasActed = false;
}

/**
 * A view's H1, which takes focus when the view appears because of something
 * the reader did (decision 5 in docs/plans/county-map-first.md). A screen
 * reader then starts reading the new view instead of wherever focus was
 * left, which a client-side change of view otherwise keeps.
 *
 * Decided by what the reader did, not by counting mounts, so it behaves the
 * same in development, where React runs effects twice, as in production.
 */
export function ViewHeading({
  children,
  className,
  describedBy,
}: Readonly<{
  children: React.ReactNode;
  className?: string;
  /** What's read with the heading when it takes focus: "Step 2 of 3". */
  describedBy?: string;
}>) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    // The router restores or resets scroll on navigation; focus must not
    // fight it.
    if (readerHasActed) ref.current?.focus({ preventScroll: true });
  }, []);

  return (
    <h1
      ref={ref}
      // Focusable from script only: it isn't a control, so it stays out of
      // the tab order.
      tabIndex={-1}
      aria-describedby={describedBy}
      className={cn("focus:outline-none", className)}
    >
      {children}
    </h1>
  );
}
