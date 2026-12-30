import type { Sender, UserRole } from "@relayops/shared";
import type { BadgeVariant } from "@/components/ui/Badge";

export function getSenderModeBadge(
  sender: Sender | undefined,
  role: UserRole = "developer",
): { label: string; variant: BadgeVariant } {
  if (role === "guest" || sender?.sendingMode === "sandbox_capture") {
    return {
      label: "Virtual Sandbox · No External Send",
      variant: "scheduled",
    };
  }

  if (sender?.sendingMode === "gmail_oauth") {
    if (sender.oauthStatus === "expired") {
      return {
        label: "Gmail OAuth · Token Expired",
        variant: "failed",
      };
    }
    return {
      label: "Gmail OAuth · Live Delivery",
      variant: "sent",
    };
  }

  return {
    label: "SMTP · Live Delivery",
    variant: "neutral",
  };
}
