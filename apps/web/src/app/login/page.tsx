import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Send } from "lucide-react";
import { auth, signIn } from "@/auth";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const session = await auth();
  if (session?.user) {
    redirect("/");
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-12">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-900">
            <Send className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <span className="text-base font-semibold tracking-tight text-zinc-950">
            RelayOps
          </span>
        </div>

        <h1 className="mt-6 text-lg font-semibold tracking-tight text-zinc-950">
          Sign in to your workspace
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          Schedule campaigns, monitor SMTP quotas, and inspect delivery logs.
        </p>

        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: "/" });
          }}
          className="mt-6"
        >
          <button
            type="submit"
            className="flex h-10 w-full items-center justify-center gap-2.5 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            <svg
              aria-hidden="true"
              className="h-4 w-4"
              viewBox="0 0 24 24"
            >
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            Continue with Google
          </button>
        </form>

        <p className="mt-5 border-t border-zinc-200 pt-4 text-xs text-zinc-500">
          Protected by Google OAuth 2.0 via Auth.js
        </p>
      </div>

      <div className="mt-5 text-center">
        <Link
          href="/about"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 transition-colors hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <span>Evaluating this project? View Architecture, Benchmarks &amp; Screenshots</span>
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
        </Link>
      </div>
    </main>
  );
}
