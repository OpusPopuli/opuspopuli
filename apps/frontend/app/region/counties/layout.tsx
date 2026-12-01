import type { Metadata } from "next";

/** The page's own title and canonical address (#1477). */
export const metadata: Metadata = {
  title: "All counties",
  alternates: { canonical: "/region/counties" },
};

export default function CountiesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
