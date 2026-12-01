import type { Metadata, Viewport } from "next";
import Link from "next/link";
import localFont from "next/font/local";
import "./globals.css";

// Self-hosted (SIL Open Font License) so builds never depend on downloading Google Fonts.
const cormorant = localFont({
  src: [
    { path: "./fonts/cormorant-garamond-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/cormorant-garamond-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "./fonts/cormorant-garamond-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "./fonts/cormorant-garamond-latin-500-italic.woff2", weight: "500", style: "italic" },
    { path: "./fonts/cormorant-garamond-latin-600-italic.woff2", weight: "600", style: "italic" },
  ],
  variable: "--font-cormorant",
  display: "swap",
});
const inter = localFont({ src: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900", variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: "RSVP Atelier — Basil & Brass Events",
  description: "Upload a guest list and get a reliable headcount and dietary summary — without chasing a single guest.",
};
export const viewport: Viewport = { themeColor: "#6d1f2f", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${cormorant.variable} ${inter.variable}`}>
      <body className="min-h-screen">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 btn btn-gold">
          Skip to content
        </a>
        <header className="border-b border-linen bg-ivory/90 backdrop-blur sticky top-0 z-30">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <Link href="/" className="flex items-center gap-3" aria-label="RSVP Atelier home">
              <span aria-hidden className="grid h-9 w-9 place-items-center rounded-full bg-burgundy font-display text-lg font-bold text-champagne-soft">
                B&amp;B
              </span>
              <span className="leading-tight">
                <span className="font-display block whitespace-nowrap text-xl font-semibold text-burgundy">RSVP Atelier</span>
                <span className="block whitespace-nowrap text-[0.7rem] tracking-[0.16em] text-muted uppercase">Basil &amp; Brass Events</span>
              </span>
            </Link>
            <nav aria-label="Site" className="flex items-center gap-2 text-sm">
              <Link className="btn btn-ghost !py-1.5 whitespace-nowrap" href="/#events">
                My events
              </Link>
              <span className="hidden sm:inline">
                <a className="btn btn-ghost !py-1.5" href="/api/template">
                  Template
                </a>
              </span>
            </nav>
          </div>
        </header>
        <main id="main" className="mx-auto max-w-7xl px-4 pb-20 pt-6 sm:px-6">
          {children}
        </main>
        <footer className="border-t border-linen py-6 text-center text-xs text-muted">
          RSVP Atelier · Gemini reads replies; deterministic rules decide every seat · The caterer is never contacted.
        </footer>
      </body>
    </html>
  );
}
