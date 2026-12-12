import type { Metadata } from "next";
import { ModelOfMePage } from "@/components/profile/ModelOfMePage";

export const metadata: Metadata = { title: "Your model of you" };

// Auth guard lives in the SettingsShellLayout via ProtectedRoute, so
// this page just renders.
export default function MeProfilePage() {
  return <ModelOfMePage />;
}
