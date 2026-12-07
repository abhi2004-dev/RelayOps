import { redirect } from "next/navigation";
import { auth, signOut, syncUserWithApi } from "@/auth";
import { DashboardClient } from "@/components/DashboardClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }

  let userId = session.user.id;
  if (!userId && session.user.email) {
    userId = await syncUserWithApi({
      email: session.user.email,
      name: session.user.name,
    });
  }

  async function handleSignOut() {
    "use server";
    await signOut({ redirectTo: "/login" });
  }

  return (
    <DashboardClient
      user={{
        id: userId,
        name: session.user.name,
        email: session.user.email,
      }}
      onSignOut={handleSignOut}
    />
  );
}
