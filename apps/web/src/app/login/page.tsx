import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { auth, getInternalApiUrl, signIn } from "@/auth";
import { LoginClient } from "@/components/LoginClient";

export const dynamic = "force-dynamic";

async function hasActiveGuestSession(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const guestCookie = cookieStore.get("relayops_guest_session")?.value;
    if (!guestCookie) return false;

    const res = await fetch(`${getInternalApiUrl()}/api/guest/me`, {
      headers: {
        Cookie: `relayops_guest_session=${encodeURIComponent(guestCookie)}`,
      },
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const errorCode = params?.error;

  if (!errorCode) {
    const session = await auth();
    if (session?.user) {
      redirect("/");
    }
    if (await hasActiveGuestSession()) {
      redirect("/");
    }
  }

  async function handleGoogleSignIn() {
    "use server";
    await signIn("google", { redirectTo: "/" });
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-12">
      <LoginClient
        errorCode={errorCode}
        onGoogleSignIn={handleGoogleSignIn}
      />

      <div className="mt-6 flex flex-col items-center gap-2 text-center">
        <Link
          href="/about"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 transition-colors hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <span>
            Architecture, Benchmarks &amp; Production Screenshots
          </span>
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
        </Link>
        <Link
          href="/privacy"
          className="text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          Privacy Policy
        </Link>
      </div>
    </main>
  );
}
