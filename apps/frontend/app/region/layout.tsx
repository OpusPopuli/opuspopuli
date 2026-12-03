"use client";

import { Suspense } from "react";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { ReadingNotice } from "@/components/ReadingNotice";
import { CivicsProvider } from "@/components/civics/CivicsContext";
import { LoadingSkeleton } from "@/components/region/ListStates";

/**
 * The civic record, open to everyone (#1456).
 *
 * There is no ProtectedRoute here on purpose. Every civic read the region
 * pages make is public on the server; only location needed the account, and
 * a visitor now sets that on their own device (`JurisdictionsProvider`).
 * Personal features stay behind sign-in: `/petition` and `/me/briefing`
 * keep their own guards, and the region pages offer an account where it
 * adds something (`AccountPrompt`), never as a wall.
 */
export default function RegionLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The reader's location comes from the root layout's
    // JurisdictionsProvider, which the header's chip shares (#1480).
    <>
      <Header />
      {/* Before anything else on a first visit, what kind of record this is
          (#962). Dismissed once, per device. */}
      <ReadingNotice />
      <CivicsProvider>
        {/* Pages here now render at build time: with the wall gone,
            nothing stops them. A page that reads the query string
            (useSearchParams) needs a Suspense boundary to do that, or the
            build fails; one here covers them all, and keeps the header,
            notice and footer server-rendered. */}
        {/* The page's one main landmark. At least a screen tall, so the
            footer starts below the fold: the server's HTML is a loading
            state, and whatever replaces it would otherwise push a visible
            footer down (#1111). */}
        <main id="main-content" className="min-h-svh">
          <Suspense
            fallback={
              <div className="mx-auto max-w-3xl px-8 py-12">
                <LoadingSkeleton count={3} height="h-20" />
              </div>
            }
          >
            {children}
          </Suspense>
        </main>
      </CivicsProvider>
      <Footer />
    </>
  );
}
