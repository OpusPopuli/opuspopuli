import type { Metadata } from "next";

export const metadata: Metadata = { title: "Email history" };

export default function EmailHistoryLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
