"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useJurisdictions } from "@/components/region/JurisdictionsContext";
import {
  ADDRESSES_HREF,
  WHERE_HREF,
} from "@/components/region/NoLocationState";
import { useHomeCounty } from "@/components/region/useHomeCounty";
import { useCountyLabel } from "@/components/region/statewide/useCountyLabel";
import { countyHref } from "@/lib/region/counties";

const CHIP =
  "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-sm text-content hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-offset-2";

/**
 * The reader's county, in the header (#1479), with Change and Clear.
 *
 * Renders nothing outside a `JurisdictionsProvider` (the root layout has
 * one, so that's only ever a test), and nothing while sign-in is still being
 * read, so it never flashes the wrong state.
 */
export function LocationChip({
  onNavigate,
}: Readonly<{
  /** Called when one of its links is followed: the phone menu closes. */
  onNavigate?: () => void;
}>) {
  const { available, source } = useJurisdictions();
  if (!available || source === null) return null;
  return <Chip onNavigate={onNavigate} />;
}

function Chip({ onNavigate }: Readonly<{ onNavigate?: () => void }>) {
  const { t } = useTranslation("map");
  const label = useCountyLabel();
  const { source, homeFips, clearLocation } = useJurisdictions();
  const home = useHomeCounty();
  const visitor = source === "device";

  const [open, setOpen] = useState(false);
  const [cleared, setCleared] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const invite = useRef<HTMLAnchorElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // A county set again ends the "cleared" state, so a later clear from
  // another tab doesn't pull focus here or announce it as this one's.
  // Only on that change: right after Clear the old county may still show.
  const [shownHome, setShownHome] = useState(homeFips);
  if (shownHome !== homeFips) {
    setShownHome(homeFips);
    if (homeFips && !shownHome) setCleared(false);
  }

  // After Clear the chip becomes the invitation: focus follows it, rather
  // than falling to the top of the page with the button that was removed.
  useEffect(() => {
    if (cleared && !homeFips) invite.current?.focus();
  }, [cleared, homeFips]);

  useEffect(() => {
    if (!open) return;
    // Escape closes this, not the phone menu around it: caught first, on
    // the way down, and stopped there. The menu closing too would remove
    // the chip with focus on it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    globalThis.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("pointerdown", onPointer);
    return () => {
      globalThis.removeEventListener("keydown", onKey, { capture: true });
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const status = (
    <span role="status" className="sr-only">
      {cleared && !homeFips ? t("chip.cleared") : ""}
    </span>
  );

  // One wrapper for both states, so the status region stays mounted and
  // "Location cleared" is announced when it changes.
  return (
    <div ref={root} className="relative">
      {homeFips ? (
        <Menu
          county={home ? label(home.name) : null}
          visitor={visitor}
          open={open}
          setOpen={setOpen}
          toggle={toggle}
          homeHref={countyHref(homeFips)}
          onNavigate={onNavigate}
          onClear={() => {
            setOpen(false);
            setCleared(true);
            clearLocation();
          }}
        />
      ) : (
        <Link
          ref={invite}
          href={visitor ? WHERE_HREF : ADDRESSES_HREF}
          prefetch={false}
          className={CHIP}
          onClick={onNavigate}
        >
          <PinIcon />
          {t("where.title")}
        </Link>
      )}
      {status}
    </div>
  );
}

function Menu({
  county,
  visitor,
  open,
  setOpen,
  toggle,
  homeHref,
  onNavigate,
  onClear,
}: Readonly<{
  /** Null while the name loads: then the chip just says "Your county". */
  county: string | null;
  visitor: boolean;
  open: boolean;
  setOpen: (update: (was: boolean) => boolean) => void;
  toggle: React.RefObject<HTMLButtonElement | null>;
  /** Your county's page: the header's way back to it (#1480). */
  homeHref: string;
  onNavigate?: () => void;
  onClear: () => void;
}>) {
  const { t } = useTranslation("map");
  const panelId = useId();
  return (
    <>
      <button
        ref={toggle}
        type="button"
        className={CHIP}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={county ? t("chip.label", { county }) : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        <PinIcon />
        {county ?? t("chip.yourCounty")}
      </button>
      {open && (
        <div
          id={panelId}
          className="absolute left-0 md:left-auto md:right-0 z-50 mt-2 w-64 rounded-lg border border-line bg-surface p-4 text-sm shadow-lg"
        >
          <p className="text-content-dim">
            {visitor ? t("chip.onDevice") : t("chip.fromAccount")}
          </p>
          <ul className="mt-3 flex flex-col gap-2">
            <li>
              <Link
                href={homeHref}
                prefetch={false}
                className="font-semibold underline underline-offset-2"
                onClick={() => {
                  setOpen(() => false);
                  onNavigate?.();
                }}
              >
                {county
                  ? t("chip.toCounty", { county })
                  : t("chip.toYourCounty")}
              </Link>
            </li>
            <li>
              <Link
                href={visitor ? WHERE_HREF : ADDRESSES_HREF}
                prefetch={false}
                className="underline underline-offset-2"
                onClick={() => {
                  setOpen(() => false);
                  onNavigate?.();
                }}
              >
                {visitor ? t("chip.change") : t("chip.changeInSettings")}
              </Link>
            </li>
            {visitor && (
              <li>
                <button
                  type="button"
                  className="underline underline-offset-2"
                  onClick={onClear}
                >
                  {t("chip.clear")}
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </>
  );
}

function PinIcon() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11Z"
      />
      <circle cx="12" cy="10" r="2.5" strokeWidth={2} />
    </svg>
  );
}
