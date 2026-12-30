import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = new Set(["/login", "/about", "/privacy"]);
const GUEST_COOKIE_NAME = "relayops_guest_session";
const NEXTAUTH_COOKIES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
];

function hasDeveloperSessionCookie(req: NextRequest): boolean {
  return NEXTAUTH_COOKIES.some((name) => Boolean(req.cookies.get(name)?.value));
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/showcase/") ||
    pathname.startsWith("/admin/") ||
    pathname === "/favicon.ico" ||
    pathname === "/metrics" ||
    PUBLIC_PATHS.has(pathname)
  ) {
    return NextResponse.next();
  }

  const hasDev = hasDeveloperSessionCookie(req);
  const hasGuest = Boolean(req.cookies.get(GUEST_COOKIE_NAME)?.value);

  if (!hasDev && !hasGuest) {
    const loginUrl = req.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    return NextResponse.redirect(loginUrl);
  }

  const response = NextResponse.next();

  // Developer session always takes precedence; clear stale guest cookie cleanly
  if (hasDev && hasGuest) {
    response.cookies.set(GUEST_COOKIE_NAME, "", {
      path: "/",
      maxAge: 0,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
