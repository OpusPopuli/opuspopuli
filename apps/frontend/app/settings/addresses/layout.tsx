import type { Metadata } from "next";

export const metadata: Metadata = { title: "Addresses" };

export default function AddressesLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
