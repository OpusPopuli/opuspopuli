"use client";

import Link from "next/link";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useDates } from "@/lib/use-dates";
import type { DataSource, DataSourceGap } from "@/lib/graphql/data-sources";

/**
 * Where a region's data comes from, when we last read it, and what we
 * can't read and why (#1600). Every word a reader sees here is from the
 * locale files or the region's public config: status, reasons and gaps are
 * fixed vocabularies, so no upstream error text can appear.
 */

const KNOWN_TYPES = new Set([
  "meetings",
  "representatives",
  "propositions",
  "campaign_finance",
  "bills",
  "civics",
  "election_dates",
  "county_statistics",
  "county_thresholds",
]);
const KNOWN_REASONS = new Set([
  "browser-check",
  "scanned-behind-form",
  "no-dates",
  "login-required",
  "not-found",
]);
const KNOWN_GAPS = new Set([
  "upcomingMeetings",
  "photos",
  "phone",
  "email",
  "website",
  "bio",
  "electionDate",
  "districtBoundaries",
]);

/** A data type's name, in the reader's language. */
export function typeLabel(t: TFunction, dataType: string): string {
  return t(
    `dataSources.type.${KNOWN_TYPES.has(dataType) ? dataType : "other"}`,
  );
}

function reasonText(t: TFunction, reason: string | null): string {
  return t(
    `dataSources.reason.${reason && KNOWN_REASONS.has(reason) ? reason : "not-found"}`,
  );
}

/** The publisher, linked only to an https page (the schema requires one). */
function Publisher({ source }: Readonly<{ source: DataSource }>) {
  const name = source.publisherName ?? "";
  if (!source.publisherUrl?.startsWith("https://")) return <>{name}</>;
  return (
    <a
      href={source.publisherUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2"
    >
      {name}
    </a>
  );
}

/**
 * What a source lacks, one line per reason: "Missing photos, phone numbers
 * and websites: …" rather than the same reason three times.
 */
function GapLines({ gaps }: Readonly<{ gaps: readonly DataSourceGap[] }>) {
  const { t, i18n } = useTranslation("region");
  const byReason = new Map<string, string[]>();
  for (const gap of gaps) {
    const reason = KNOWN_REASONS.has(gap.reason) ? gap.reason : "not-found";
    const what = t(
      `dataSources.gapField.${KNOWN_GAPS.has(gap.field) ? gap.field : "other"}`,
    );
    const fields = byReason.get(reason) ?? [];
    if (!fields.includes(what)) fields.push(what);
    byReason.set(reason, fields);
  }
  const list = new Intl.ListFormat(i18n.language, { type: "conjunction" });
  return (
    <>
      {Array.from(byReason.entries()).map(([reason, fields]) => (
        <p key={reason} className="text-content-dim">
          {t("dataSources.gap", {
            what: list.format(fields),
            reason: reasonText(t, reason),
          })}
        </p>
      ))}
    </>
  );
}

/** When we last checked a readable source, and when we last read it. */
function Reads({ source }: Readonly<{ source: DataSource }>) {
  const { t } = useTranslation("region");
  const { retrievedOn } = useDates();
  if (!source.lastCheckedAt) {
    return <p className="text-content-dim">{t("dataSources.neverChecked")}</p>;
  }
  return (
    <p className="text-content-dim">
      {t("dataSources.lastChecked", {
        date: retrievedOn(source.lastCheckedAt),
      })}
      {" · "}
      {source.lastReadAt
        ? t("dataSources.lastRead", { date: retrievedOn(source.lastReadAt) })
        : t("dataSources.neverRead")}
    </p>
  );
}

/** What we tried, and what's in the way. */
function Unavailable({ source }: Readonly<{ source: DataSource }>) {
  const { t } = useTranslation("region");
  const { formatDate } = useDates();
  return (
    <>
      <p>
        <Trans
          t={t}
          i18nKey="dataSources.tried"
          values={{ publisher: source.publisherName ?? "" }}
          components={[<Publisher key="publisher" source={source} />]}
        />
      </p>
      <p>
        {t("dataSources.inTheWay", { reason: reasonText(t, source.reason) })}
      </p>
      {source.checkedOn && (
        <p className="text-content-dim">
          {t("dataSources.checkedOn", { date: formatDate(source.checkedOn) })}
        </p>
      )}
    </>
  );
}

function Details({ source }: Readonly<{ source: DataSource }>) {
  const { t } = useTranslation("region");
  switch (source.status) {
    case "NOT_CONFIGURED":
      return <p>{t("dataSources.notConfigured")}</p>;
    case "UNAVAILABLE":
      return <Unavailable source={source} />;
    default:
      return (
        <>
          <p>
            <Trans
              t={t}
              i18nKey="dataSources.publisher"
              values={{
                publisher: source.publisherName ?? "",
                method: t(`dataSources.method.${source.method ?? "WEB_PAGE"}`),
              }}
              components={[<Publisher key="publisher" source={source} />]}
            />
          </p>
          <Reads source={source} />
        </>
      );
  }
}

/**
 * One kind of data: its name and status, then where it comes from and when
 * we read it, or what we tried and what's in the way, and any gaps.
 */
export function DataSourceItem({ source }: Readonly<{ source: DataSource }>) {
  const { t } = useTranslation("region");
  return (
    <li className="space-y-1 py-3 text-sm" data-testid="data-source">
      <p className="font-semibold text-content">
        {typeLabel(t, source.dataType)}
        {" — "}
        <span
          className={
            source.status === "READ" ? "font-normal text-content-dim" : ""
          }
        >
          {t(`dataSources.status.${source.status}`)}
        </span>
      </p>
      <Details source={source} />
      <GapLines gaps={source.gaps} />
    </li>
  );
}

export function DataSourceList({
  sources,
}: Readonly<{ sources: readonly DataSource[] }>) {
  return (
    <ul className="divide-y divide-line">
      {sources.map((source) => (
        <DataSourceItem
          key={`${source.dataType}|${source.publisherName}|${source.publisherUrl}`}
          source={source}
        />
      ))}
    </ul>
  );
}

/**
 * "Source: <publisher> · read Dec 20, 2026", under a county section (#1600).
 * Only for sources we read: one we can't read is said in "Where this comes
 * from", where the reason has room.
 */
export function SourceLine({
  sources,
}: Readonly<{ sources: readonly DataSource[] }>) {
  const { t } = useTranslation("region");
  const { retrievedOn } = useDates();
  const read = sources.filter(
    (s) => s.status === "READ" || s.status === "NOT_READ_RECENTLY",
  );
  if (read.length === 0) return null;
  return (
    <div
      className="mt-3 space-y-0.5 text-xs text-content-dim"
      data-testid="source-line"
    >
      {read.map((source) => (
        <p key={`${source.publisherName}|${source.publisherUrl}`}>
          <Trans
            t={t}
            i18nKey={
              source.status === "READ" && source.lastReadAt
                ? "dataSources.line"
                : "dataSources.lineNotRecent"
            }
            values={{
              publisher: source.publisherName ?? "",
              date: source.lastReadAt ? retrievedOn(source.lastReadAt) : "",
            }}
            components={[<Publisher key="publisher" source={source} />]}
          />
        </p>
      ))}
    </div>
  );
}

/**
 * "Where this comes from" at the foot of a county's page (#1600): every kind
 * of data, read or not, and a link to the county's full sources page.
 */
export function CountySourcesSection({
  fips,
  sources,
  failed = false,
}: Readonly<{
  fips: string;
  sources: readonly DataSource[] | null;
  failed?: boolean;
}>) {
  const { t } = useTranslation("region");
  if (!failed && !sources) return null;
  return (
    <section aria-labelledby="county-sources">
      <h2 id="county-sources" className="font-serif text-xl text-content">
        {t("dataSources.title")}
      </h2>
      {failed ? (
        <p role="status" className="mt-3 text-sm text-content-dim">
          {t("dataSources.failed")}
        </p>
      ) : (
        <div className="mt-1">
          <DataSourceList sources={sources ?? []} />
        </div>
      )}
      <p className="mt-2 text-sm">
        <Link
          href={`/region/county/${fips}/sources`}
          prefetch={false}
          className="underline underline-offset-2"
        >
          {t("dataSources.allSources")}
        </Link>
      </p>
    </section>
  );
}
