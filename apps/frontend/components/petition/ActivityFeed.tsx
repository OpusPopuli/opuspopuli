"use client";

import { useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useActivityFeed } from "@/lib/hooks";
import { localeOf } from "@/lib/format";
import { PetitionActivityItem } from "@/lib/graphql/documents";
import { useDates } from "@/lib/use-dates";

/** Counts grouped as the reader's language groups them. */
function useCount(): (n: number) => string {
  const { i18n } = useTranslation("petition");
  return useMemo(() => {
    const nf = new Intl.NumberFormat(localeOf(i18n.language));
    return (n: number) => nf.format(n);
  }, [i18n.language]);
}

/** A count in the sentence, set in ink so it stands out from the words. */
const BOLD = { b: <span className="text-content font-semibold" /> };

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max).trimEnd() + "\u2026";
}

function Sparkline({
  hourlyTrend,
}: {
  hourlyTrend: { hour: Date | string; scanCount: number }[];
}) {
  const { t } = useTranslation("petition");
  const count = useCount();
  const maxCount = Math.max(...hourlyTrend.map((b) => b.scanCount), 1);
  return (
    <div
      className="flex items-end gap-px h-10"
      aria-label={t("activityFeed.hourlyTrendLabel")}
    >
      {hourlyTrend.map((bucket, i) => {
        const heightPct = (bucket.scanCount / maxCount) * 100;
        return (
          <div
            key={i}
            className="flex-1 bg-accent rounded-t-sm min-w-[2px] transition-all"
            style={{ height: `${Math.max(heightPct, 4)}%` }}
            title={t("activityFeed.hourScans", {
              count: bucket.scanCount,
              n: count(bucket.scanCount),
            })}
          />
        );
      })}
    </div>
  );
}

function ActivityItem({ item }: { item: PetitionActivityItem }) {
  const { t } = useTranslation("petition");
  const count = useCount();
  const { relativeTime } = useDates();
  return (
    // A hairline card. Semantic tokens throughout so it reads correctly both
    // inside the camera shell (where `.on-fixed-dark` remaps them to paper) and
    // on the normal app surface once subtask 7 lifts that shell off (#1075).
    <div className="px-4 py-3 rounded-lg border border-line">
      <p className="text-sm text-content mb-1">
        {truncate(item.summary || t("activityFeed.untitled"), 120)}
      </p>
      <div className="flex items-center gap-3 text-xs text-content-dim">
        <span>
          {t("activityFeed.scannedTimes", {
            count: item.scanCount,
            n: count(item.scanCount),
          })}{" "}
          {t("activityFeed.inLocations", {
            count: item.locationCount,
            n: count(item.locationCount),
          })}
        </span>
        <span>{relativeTime(item.latestScanAt)}</span>
      </div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div
      className="space-y-3 animate-pulse"
      data-testid="activity-feed-loading"
    >
      <div className="h-4 bg-surface-alt rounded w-3/4" />
      <div className="h-10 bg-surface-alt rounded" />
      <div className="h-16 bg-surface-alt rounded" />
      <div className="h-16 bg-surface-alt rounded" />
    </div>
  );
}

export function ActivityFeed() {
  const { t } = useTranslation("petition");
  const count = useCount();
  const { feed, loading, error } = useActivityFeed();

  if (error) return null;

  if (loading && !feed) {
    return (
      <section className="w-full max-w-sm mt-8">
        <LoadingSkeleton />
      </section>
    );
  }

  if (!feed || (feed.totalScansLast24h === 0 && feed.items.length === 0)) {
    return (
      <section className="w-full max-w-sm mt-8 text-center">
        <p className="text-sm text-content-dim">
          {t("activityFeed.noActivity")}
        </p>
      </section>
    );
  }

  return (
    <section className="w-full max-w-sm mt-8" data-testid="activity-feed">
      <div className="flex items-center gap-2 mb-3">
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-positive-solid opacity-75" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-positive-solid" />
        </span>
        <span className="text-xs font-medium text-positive">
          {t("activityFeed.live")}
        </span>
      </div>

      <p className="text-sm text-content-dim mb-3">
        <Trans
          t={t}
          i18nKey="activityFeed.scansLast24h"
          count={feed.totalScansLast24h}
          values={{ n: count(feed.totalScansLast24h) }}
          components={BOLD}
        />{" "}
        <Trans
          t={t}
          i18nKey="activityFeed.activePetitions"
          count={feed.activePetitionsLast24h}
          values={{ n: count(feed.activePetitionsLast24h) }}
          components={BOLD}
        />
      </p>

      {feed.hourlyTrend.length > 0 && (
        <div className="mb-4">
          <Sparkline hourlyTrend={feed.hourlyTrend} />
          <p className="text-sm text-content-dim mt-1">
            {t("activityFeed.hourlyTrend")}
          </p>
        </div>
      )}

      {feed.items.length > 0 && (
        <div className="space-y-2">
          {feed.items.map((item) => (
            <ActivityItem key={item.contentHash} item={item} />
          ))}
        </div>
      )}
    </section>
  );
}
