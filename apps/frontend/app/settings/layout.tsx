import type { Metadata } from "next";
import { sectionTitle } from "@/lib/site-title";
import { SettingsShellLayout } from "@/components/settings/SettingsShellLayout";

export const metadata: Metadata = { title: sectionTitle("Profile settings") };

export default function SettingsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <SettingsShellLayout>{children}</SettingsShellLayout>;
}
