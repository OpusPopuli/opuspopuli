"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/ui/cn";

/** Set once any view heading has mounted in this page session. */
let viewHeadingMounted = false;

/**
 * True when this mount follows an in-app navigation rather than the page
 * the browser loaded. On first load the browser puts the reader at the top
 * already; moving focus there too would skip the header and the skip link.
 */
function isInAppNavigation(): boolean {
  if (viewHeadingMounted) return true;
  const [entry] =
    globalThis.performance?.getEntriesByType?.("navigation") ?? [];
  return entry !== undefined && entry.name !== globalThis.location?.href;
}

/** Test seam: forget that a heading has mounted. */
export function resetViewHeadingForTests(): void {
  viewHeadingMounted = false;
}

/**
 * A view's H1, which takes focus when the reader arrives from another view
 * (decision 5 in docs/plans/county-map-first.md). A screen reader then
 * starts reading the new view instead of wherever focus was left, which a
 * client-side navigation otherwise keeps.
 */
export function ViewHeading({
  children,
  className,
}: Readonly<{ children: React.ReactNode; className?: string }>) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (isInAppNavigation()) ref.current?.focus();
    viewHeadingMounted = true;
  }, []);

  return (
    <h1
      ref={ref}
      // Focusable from script only: it isn't a control, so it stays out of
      // the tab order.
      tabIndex={-1}
      className={cn("focus:outline-none", className)}
    >
      {children}
    </h1>
  );
}
