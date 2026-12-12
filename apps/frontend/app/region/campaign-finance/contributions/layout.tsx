import type { Metadata } from "next";

export const metadata: Metadata = { title: "Contributions" };

export default function ContributionsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
