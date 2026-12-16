import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import Dots from "./dots";
import Nav from "./nav";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "Agent Payments Desk",
  description: "AI agents can request payments. Rules decide, a person approves the exceptions, every step is logged.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <Dots />
        <header className="top">
          <Link href="/" className="brand">Payments Desk</Link>
          <span className="note">Prototype</span>
          <nav className="row" style={{ flexWrap: "nowrap", gap: 4 }} aria-label="Main">
            <Suspense fallback={null}><Nav /></Suspense>
          </nav>
        </header>
        <main>{children}</main>
        <footer>Prototype. Invented company, simulated payments. No real money moves.</footer>
      </body>
    </html>
  );
}
