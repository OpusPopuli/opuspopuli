import type { Metadata } from "next";

export const metadata: Metadata = { title: "Campaign committees" };

export default function CommitteesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
