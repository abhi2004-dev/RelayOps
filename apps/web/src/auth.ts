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

export async function syncUserWithApi(params: {
  email: string;
  name?: string | null;
  googleId?: string | null;
}): Promise<string | undefined> {
  try {
    const response = await fetch(`${getInternalApiUrl()}/api/users/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: params.email,
        name: params.name ?? null,
        googleId: params.googleId ?? null,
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
    }),
  ],
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET,
  trustHost: true,
  pages: {
    signIn: "/login",
  },
  callbacks: {
    async jwt({ token, user, account }) {
      const email = user?.email ?? token.email;
      if (email && !token.relayopsUserId) {
        const syncedId = await syncUserWithApi({
          email,
          name: user?.name ?? token.name,
          googleId: account?.providerAccountId ?? null,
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
