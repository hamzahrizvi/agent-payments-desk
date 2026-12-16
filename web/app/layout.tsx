import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Suspense } from "react";
import Dots from "./dots";
import Shell from "./shell";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "Payments Desk",
  description: "AI agents can request payments. Rules decide, a person approves the exceptions, every step is logged.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <Dots />
        {/* The shell reads the current path, which a dynamic page only knows at request time. */}
        <Suspense fallback={null}><Shell>{children}</Shell></Suspense>
      </body>
    </html>
  );
}
