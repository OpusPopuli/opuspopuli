import type { Metadata } from "next";

/** The page's own title and canonical address (#1600). */
export const metadata: Metadata = {
  title: "Data sources",
  description:
    "Every source Opus Populi reads, statewide and for each county it covers: who publishes it, when it was last checked and read, and what can't be read yet, and why.",
  alternates: { canonical: "/region/sources" },
};

export default function SourcesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
