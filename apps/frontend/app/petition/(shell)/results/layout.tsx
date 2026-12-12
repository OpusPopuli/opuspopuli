import type { Metadata } from "next";

export const metadata: Metadata = { title: "Scan results" };

export default function ResultsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
