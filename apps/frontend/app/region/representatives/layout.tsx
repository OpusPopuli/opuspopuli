import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("Representatives") };

export default function RepresentativesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
