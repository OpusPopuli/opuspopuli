import type { Metadata } from "next";

export const metadata: Metadata = { title: "Federal government" };

export default function FederalLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
