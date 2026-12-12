import type { Metadata } from "next";

export const metadata: Metadata = { title: "Petition map" };

export default function PetitionMapLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
