import type { Metadata } from "next";

export const metadata: Metadata = { title: "Independent expenditures" };

export default function IndependentExpendituresLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
