import type { Metadata } from "next";

export const metadata: Metadata = { title: "How your government works" };

export default function HowItWorksLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
