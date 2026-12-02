"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth-context";
import { LanguageToggle } from "@/components/LanguageToggle";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Sunflower } from "@/components/brand";
import { InstallAppButton } from "@/components/install/InstallAppButton";
import { HeaderSearch } from "@/components/search/HeaderSearch";
import { LocationChip } from "@/components/region/LocationChip";
import { buttonVariants } from "@/components/ui/Button";

export function Header() {
  const { t } = useTranslation();
  const { user, isAuthenticated, isLoading } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  // Close menu on Escape key
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === "Escape") setMenuOpen(false);
  }, []);

  useEffect(() => {
    if (menuOpen) {
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [menuOpen, handleKeyDown]);

  const navLinkClass =
    "text-sm text-content-dim hover:text-content transition-colors";

  function renderDesktopNav() {
    if (isLoading) {
      return <span className="text-sm text-content-dim">Loading...</span>;
    }
    if (isAuthenticated && user) {
      return (
        <>
          <HeaderSearch />
          <Link href="/me/briefing" className={navLinkClass}>
            Briefing
          </Link>
          <Link href="/region" className={navLinkClass}>
            {t("navigation.whereYouLive")}
          </Link>
          <Link
            href="/settings"
            className="text-content-dim hover:text-content transition-colors"
            aria-label="Profile settings"
            title={user.email}
          >
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          </Link>
        </>
      );
    }
    // Signed out (#1456): the civic record is open, so the way in is to
    // explore it. An account is offered, not required.
    return (
      <>
        <HeaderSearch />
        <Link href="/region" className={navLinkClass}>
          {t("navigation.explore")}
        </Link>
        <Link href="/login" className={navLinkClass}>
          {t("navigation.signIn")}
        </Link>
        <Link
          href="/register"
          className={buttonVariants({ variant: "gold", size: "sm" })}
        >
          {t("navigation.createAccount")}
        </Link>
      </>
    );
  }

  function renderMobileNav() {
    if (isLoading) {
      return <span className="text-sm text-content-dim">Loading...</span>;
    }
    if (isAuthenticated && user) {
      return (
        <>
          <Link
            href="/region/search"
            className={navLinkClass}
            onClick={closeMenu}
          >
            Search
          </Link>
          <Link
            href="/me/briefing"
            className={navLinkClass}
            onClick={closeMenu}
          >
            Briefing
          </Link>
          <Link href="/region" className={navLinkClass} onClick={closeMenu}>
            {t("navigation.whereYouLive")}
          </Link>
          <Link
            href="/settings"
            className="flex items-center gap-2 text-sm text-content-dim hover:text-content transition-colors"
            onClick={closeMenu}
          >
            <svg
              className="w-5 h-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            Profile
          </Link>
        </>
      );
    }
    return (
      <>
        <Link href="/region" className={navLinkClass} onClick={closeMenu}>
          {t("navigation.explore")}
        </Link>
        <Link
          href="/region/search"
          className={navLinkClass}
          onClick={closeMenu}
        >
          {t("navigation.search")}
        </Link>
        <Link href="/login" className={navLinkClass} onClick={closeMenu}>
          {t("navigation.signIn")}
        </Link>
        <Link
          href="/register"
          className={buttonVariants({ variant: "gold", size: "sm" })}
          onClick={closeMenu}
        >
          {t("navigation.createAccount")}
        </Link>
      </>
    );
  }

  return (
    // Sticky so account state and the way back are always one glance away.
    //
    // Opaque, not the frosted bg-surface/85 + backdrop-blur this used to be.
    // A translucent bar has no fixed background colour: its effective one is
    // whatever happens to be scrolled behind it, so no foreground token can
    // be guaranteed to clear 4.5:1. See #1213, where the same treatment on
    // the region breadcrumb bar put a link at 3.78:1 whenever a dark element
    // passed underneath.
    <header className="sticky top-0 z-40 border-b border-line bg-surface">
      <div className="max-w-6xl mx-auto px-8 py-4 flex items-center justify-between">
        <Link
          // prefetch-ok: the masthead, one per page, to a static route
          href={isAuthenticated ? "/me/briefing" : "/"}
          className="group flex items-center gap-2.5 hover:opacity-90 transition-opacity"
          aria-label="Opus Populi — home"
        >
          <Sunflower state="idle" size={34} title="Opus Populi" />
          <span className="flex flex-col leading-none">
            <span className="font-display text-lg font-bold text-content">
              Opus Populi
            </span>
            <span className="font-display text-[11px] italic text-content-dim">
              The Work of the People
            </span>
          </span>
        </Link>

        {/* Desktop nav */}
        <nav className="hidden md:flex items-center gap-4">
          <LocationChip />
          <ThemeToggle />
          <LanguageToggle />
          {renderDesktopNav()}
        </nav>

        {/* Mobile hamburger button */}
        <button
          type="button"
          className="md:hidden p-2 text-content-dim hover:text-content"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
        >
          {menuOpen ? (
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          ) : (
            <svg
              className="w-6 h-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 6h16M4 12h16M4 18h16"
              />
            </svg>
          )}
        </button>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <nav
          id="mobile-menu"
          className="md:hidden border-t border-line bg-surface animate-layer-enter"
        >
          <div className="max-w-6xl mx-auto px-8 py-4 flex flex-col gap-3">
            <div className="flex items-center justify-end gap-2">
              <span className="mr-auto">
                <LocationChip onNavigate={closeMenu} />
              </span>
              <ThemeToggle />
              <LanguageToggle />
            </div>
            {renderMobileNav()}
            {/* Renders nothing unless the browser can actually install the
                app — a permanent path to it once the banner is dismissed. */}
            <InstallAppButton />
          </div>
        </nav>
      )}
    </header>
  );
}
