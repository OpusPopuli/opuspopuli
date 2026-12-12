import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("My scans") };

export default function ScansLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
