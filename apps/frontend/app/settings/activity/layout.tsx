import type { Metadata } from "next";

export const metadata: Metadata = { title: "Activity log" };

export default function ActivityLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
