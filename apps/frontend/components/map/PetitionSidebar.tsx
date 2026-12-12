"use client";

import type {
  PetitionMapMarker,
  PetitionMapStats,
} from "../../lib/graphql/documents";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useDates } from "@/lib/use-dates";
import { localeOf } from "@/lib/format";

interface PetitionSidebarProps {
  markers: PetitionMapMarker[];
  stats: PetitionMapStats | null;
  selectedMarker: PetitionMapMarker | null;
  onSelect: (marker: PetitionMapMarker | null) => void;
  loading: boolean;
}

export function PetitionSidebar({
  markers,
  stats,
  selectedMarker,
  onSelect,
  loading,
}: PetitionSidebarProps) {
  const { t, i18n } = useTranslation("petition");
  const { formatDate } = useDates();
  const nf = useMemo(
    () => new Intl.NumberFormat(localeOf(i18n.language)),
    [i18n.language],
  );
  const count = (n: number | undefined | null) =>
    n === undefined || n === null ? "—" : nf.format(n);
  const sorted = [...markers].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  return (
    <div
      style={{
        width: 320,
        background: "rgba(8,13,22,0.95)",
        borderLeft: "1px solid #1e2d45",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        fontFamily: "'Georgia', serif",
      }}
    >
      {/* Selected Petition Detail */}
      {selectedMarker && (
        <div
          style={{
            padding: 20,
            borderBottom: "1px solid #1e2d45",
            background: "rgba(200,168,75,0.05)",
            animation: "fadeIn 0.2s ease",
          }}
        >
          <div
            style={{
              fontSize: 10,
              color: "#c8a84b",
              letterSpacing: "2px",
              textTransform: "uppercase",
              marginBottom: 8,
            }}
          >
            {t("map.selected")}
          </div>
          <div
            style={{
              fontSize: 15,
              color: "#e8dcc8",
              lineHeight: 1.4,
              marginBottom: 12,
            }}
          >
            {documentTypeOf(selectedMarker.documentType, t)}
          </div>
          <div style={{ display: "flex", gap: 16 }}>
            <div>
              <div
                style={{
                  fontSize: 13,
                  color: "#c8a84b",
                  fontFamily: "monospace",
                }}
              >
                {selectedMarker.id.substring(0, 8)}...
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: "#4a6080",
                  letterSpacing: "1px",
                  textTransform: "uppercase",
                }}
              >
                {t("map.documentId")}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 13, color: "#4a8fa8" }}>
                {formatDate(selectedMarker.createdAt)}
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: "#4a6080",
                  letterSpacing: "1px",
                  textTransform: "uppercase",
                }}
              >
                {t("map.scanned")}
              </div>
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 11, color: "#4a6080" }}>
            {selectedMarker.latitude.toFixed(4)},{" "}
            {selectedMarker.longitude.toFixed(4)}
          </div>
        </div>
      )}

      {/* Petition List */}
      <div style={{ overflowY: "auto", flex: 1 }}>
        <div
          style={{
            padding: "16px 20px 8px",
            fontSize: 10,
            color: "#4a6080",
            letterSpacing: "2px",
            textTransform: "uppercase",
          }}
        >
          {t("map.all", { n: count(markers.length) })}
        </div>

        {loading && markers.length === 0 && (
          <div
            style={{
              padding: "40px 20px",
              textAlign: "center",
              color: "#4a6080",
              fontSize: 13,
            }}
          >
            {t("map.loading")}
          </div>
        )}

        {!loading && markers.length === 0 && (
          <div
            style={{
              padding: "40px 20px",
              textAlign: "center",
              color: "#4a6080",
              fontSize: 13,
            }}
          >
            {t("map.empty")}
          </div>
        )}

        {sorted.map((marker) => {
          const isSelected = selectedMarker?.id === marker.id;
          return (
            <div
              key={marker.id}
              role="option"
              aria-selected={isSelected}
              tabIndex={0}
              onClick={() => onSelect(isSelected ? null : marker)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(isSelected ? null : marker);
                }
              }}
              style={{
                padding: "12px 20px",
                borderBottom: "1px solid #111a28",
                cursor: "pointer",
                background: isSelected
                  ? "rgba(200,168,75,0.08)"
                  : "transparent",
                borderLeft: isSelected
                  ? "2px solid #c8a84b"
                  : "2px solid transparent",
                transition: "all 0.15s",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    fontSize: 12,
                    color: isSelected ? "#e8dcc8" : "#8a9db5",
                    lineHeight: 1.4,
                    flex: 1,
                  }}
                >
                  {documentTypeOf(marker.documentType, t)} &middot;{" "}
                  {marker.id.substring(0, 8)}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: "#c8a84b",
                    whiteSpace: "nowrap",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {formatDate(marker.createdAt)}
                </div>
              </div>
              <div
                style={{
                  marginTop: 4,
                  display: "flex",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ fontSize: 10, color: "#2a4060" }}>
                  {marker.latitude.toFixed(3)}, {marker.longitude.toFixed(3)}
                </span>
              </div>
              {/* Subtle activity bar */}
              <div
                style={{
                  marginTop: 6,
                  height: 2,
                  background: "#1a2535",
                  borderRadius: 1,
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: "60%",
                    background: isSelected ? "#c8a84b" : "#4a8fa8",
                    borderRadius: 1,
                    transition: "width 0.3s ease",
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Stats Footer */}
      <div
        style={{
          padding: "14px 20px",
          borderTop: "1px solid #1e2d45",
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 12,
        }}
      >
        {[
          {
            label: t("map.stats.total"),
            value: count(stats?.totalPetitions),
          },
          {
            label: t("map.stats.withLocation"),
            value: count(stats?.totalWithLocation),
          },
          {
            label: t("map.stats.recent"),
            value: count(stats?.recentPetitions),
          },
          {
            label: t("map.stats.inView"),
            value: count(markers.length),
          },
        ].map((s) => (
          <div key={s.label}>
            <div style={{ fontSize: 14, color: "#c8a84b", fontWeight: 600 }}>
              {s.value}
            </div>
            <div
              style={{
                fontSize: 10,
                color: "#2a4060",
                letterSpacing: "0.5px",
              }}
            >
              {s.label}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A scanned document's kind in the reader's words. A kind the catalog
 * doesn't name reads as a document, rather than as its raw key.
 */
function documentTypeOf(type: string | undefined, t: TFunction): string {
  const other = t("map.documentTypes.other");
  const key = type ?? "petition";
  // A plain key only: a dot would be read as a path into the catalog.
  if (!/^[a-z_]+$/.test(key)) return other;
  return t(`map.documentTypes.${key}`, { defaultValue: other });
}
