import NextAuth, { type DefaultSession } from "next-auth";
import Google from "next-auth/providers/google";

declare module "next-auth" {
  interface Session {
    user: {
      id?: string;
    } & DefaultSession["user"];
  }
}

export function getInternalApiUrl(): string {
  return (
    process.env.INTERNAL_API_URL?.trim() ||
    (process.env.NODE_ENV === "production"
      ? "http://api:4000"
      : "http://localhost:4000")
  );
}

export function isAllowedDeveloperEmail(
  email: string | null | undefined,
): boolean {
  const rawAllowed = process.env.ALLOWED_DEV_EMAILS?.trim();
  if (!rawAllowed) return true;
  const allowed = rawAllowed
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  const normalized = email?.trim().toLowerCase();
  return Boolean(normalized && allowed.includes(normalized));
}

export async function syncUserWithApi(params: {
  email: string;
  name?: string | null;
  googleId?: string | null;
  refreshToken?: string | null;
}): Promise<string | undefined> {
  try {
    const internalSecret =
      process.env.NEXTAUTH_SECRET?.trim() ||
      process.env.AUTH_SECRET?.trim() ||
      "";

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (internalSecret) {
      headers["x-internal-secret"] = internalSecret;
    }

    const response = await fetch(`${getInternalApiUrl()}/api/users/sync`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        email: params.email,
        name: params.name ?? null,
        googleId: params.googleId ?? null,
        ...(params.refreshToken ? { refreshToken: params.refreshToken } : {}),
      }),
      cache: "no-store",
    });

    if (!response.ok) {
      return undefined;
    }

    const data = (await response.json()) as { user?: { id?: string } };
    return data.user?.id;
  } catch {
    return undefined;
  }
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      authorization: {
        params: {
          scope:
            "openid email profile https://www.googleapis.com/auth/gmail.send",
          access_type: "offline",
        },
      },
    }),
  ],
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET,
  trustHost: true,
  pages: {
    signIn: "/login",
  },
  callbacks: {
    async signIn({ user }) {
      if (!isAllowedDeveloperEmail(user.email)) {
        return "/login?error=DevOnly";
      }
      return true;
    },
    async jwt({ token, user, account }) {
      const email = user?.email ?? token.email;
      const isGoogleSignIn = account?.provider === "google";

      if (email && (isGoogleSignIn || !token.relayopsUserId)) {
        const syncedId = await syncUserWithApi({
          email,
          name: user?.name ?? token.name,
          googleId: account?.providerAccountId ?? null,
          refreshToken: isGoogleSignIn
            ? (account.refresh_token ?? null)
            : null,
        });
        if (syncedId) {
          token.relayopsUserId = syncedId;
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && typeof token.relayopsUserId === "string") {
        session.user.id = token.relayopsUserId;
      }
      return session;
    },
  },
});
