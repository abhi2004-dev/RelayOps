import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { GuestSessionStatus } from "@relayops/shared";
import {
  auth,
  getInternalApiUrl,
  signIn,
  signOut,
  syncUserWithApi,
} from "@/auth";
import { DashboardClient } from "@/components/DashboardClient";
import { signDevToken } from "@/lib/devToken";

export const dynamic = "force-dynamic";

async function fetchActiveGuestSession(): Promise<GuestSessionStatus | null> {
  try {
    const cookieStore = await cookies();
    const guestCookie = cookieStore.get("relayops_guest_session")?.value;
    if (!guestCookie) return null;

    const res = await fetch(`${getInternalApiUrl()}/api/guest/me`, {
      headers: {
        Cookie: `relayops_guest_session=${encodeURIComponent(guestCookie)}`,
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as GuestSessionStatus;
  } catch {
    return null;
  }
}

export default async function HomePage() {
  async function handleSignOut() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  async function handleReconnectGmail() {
    "use server";
    await signIn(
      "google",
      { redirectTo: "/" },
      { prompt: "consent", access_type: "offline" },
    );
  }

  const session = await auth();
  if (session?.user) {
    let userId = session.user.id;
    if (!userId && session.user.email) {
      userId = await syncUserWithApi({
        email: session.user.email,
        name: session.user.name,
      });
    }

    const devToken = userId ? signDevToken(userId) : undefined;

    return (
      <DashboardClient
        role="developer"
        user={{
          id: userId,
          name: session.user.name,
          email: session.user.email,
        }}
        devToken={devToken}
        onSignOut={handleSignOut}
        onReconnectGmail={handleReconnectGmail}
      />
    );
  }

  const guestSession = await fetchActiveGuestSession();
  if (guestSession) {
    return (
      <DashboardClient
        role="guest"
        initialGuestSession={guestSession}
        user={{
          id: guestSession.userId,
          name: "Guest Evaluator",
          email: "demo-sender@sandbox.relayops.local",
        }}
        onSignOut={handleSignOut}
        onReconnectGmail={handleReconnectGmail}
      />
    );
  }

  redirect("/login");
}
