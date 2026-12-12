import type { Metadata } from "next";
import { BriefingPage } from "@/components/briefing/BriefingPage";

export const metadata: Metadata = { title: "Your briefing" };

// Auth guard lives in the layout via ProtectedRoute, so this page
// just renders.
export default function MeBriefingPage() {
  return <BriefingPage />;
}
