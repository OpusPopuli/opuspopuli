import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = {
  title: sectionTitle("Legislative committees"),
};

export default function LegislativeCommitteesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
