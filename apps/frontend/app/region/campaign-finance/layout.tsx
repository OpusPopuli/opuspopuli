import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("Campaign finance") };

export default function CampaignFinanceLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
