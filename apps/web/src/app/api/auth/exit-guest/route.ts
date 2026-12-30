import { NextResponse } from "next/server";

export async function POST() {
  const response = NextResponse.json({ exited: true });
  response.cookies.set("relayops_guest_session", "", {
    path: "/",
    maxAge: 0,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
  return response;
}
