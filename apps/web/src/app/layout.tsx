import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "RelayOps — Agentic Outreach & Delivery Engine",
  description:
    "Enterprise email campaign scheduling, rate-limited SMTP delivery, and queue observability.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-screen bg-zinc-50 font-sans text-zinc-950 antialiased selection:bg-blue-600/15 selection:text-zinc-950">
        {children}
      </body>
    </html>
  );
}
