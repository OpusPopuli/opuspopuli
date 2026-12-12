import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("Bills") };

export default function BillsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
