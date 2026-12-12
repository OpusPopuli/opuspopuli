import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";

export const metadata: Metadata = { title: sectionTitle("Create an account") };

export default function RegisterLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
