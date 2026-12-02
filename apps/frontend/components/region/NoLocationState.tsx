"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/ui/cn";
import { buttonVariants } from "@/components/ui/Button";
import { useJurisdictions } from "./JurisdictionsContext";

/** The where-flow (#1479): one way to say where you live, from anywhere. */
export const WHERE_HREF = "/region/where";

/** Where a signed-in reader's location comes from, and changes. */
export const ADDRESSES_HREF = "/settings/addresses";

/**
 * What a region page shows when it doesn't know where the reader lives.
 *
 * A visitor without an account (#1456) can fix that now, so they're sent to
 * "Where do you live?" (#1479), the one place a location is set. A
 * signed-in reader's location is their saved address, so they're pointed
 * at settings, as before.
 */
export function NoLocationState({
  framed = false,
}: {
  /** The region home draws this as a card; the layer pages don't. */
  readonly framed?: boolean;
}) {
  const { t } = useTranslation(["region", "map"]);
  const { source } = useJurisdictions();
  const visitor = source === "device";

  return (
    <div
      className={cn(framed && "rounded-lg border border-line bg-surface p-6")}
    >
      <p className="font-semibold text-content">
        {visitor ? t("map:where.invite.title") : t("stack.noAddress.title")}
      </p>
      <p className="mt-1 text-sm text-content-dim">
        {visitor ? t("map:where.invite.body") : t("stack.noAddress.body")}
      </p>
      {visitor && (
        <Link
          href={WHERE_HREF}
          prefetch={false}
          className={cn(
            buttonVariants({ variant: "gold", size: "sm" }),
            "mt-4",
          )}
        >
          {t("map:where.title")}
        </Link>
      )}
    </div>
  );
}
