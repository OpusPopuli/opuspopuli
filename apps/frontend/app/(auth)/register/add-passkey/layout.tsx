import type { Metadata } from "next";

export const metadata: Metadata = { title: "Add a passkey" };

export default function AddPasskeyLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
