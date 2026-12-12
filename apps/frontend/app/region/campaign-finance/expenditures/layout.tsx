import type { Metadata } from "next";

export const metadata: Metadata = { title: "Expenditures" };

export default function ExpendituresLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
