import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("Propositions") };

export default function PropositionsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
