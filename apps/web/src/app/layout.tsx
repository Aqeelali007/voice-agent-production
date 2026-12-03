import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";
import { Instrument_Serif, Inter } from "next/font/google";

import { ANNOUNCEMENT_SCRIPT } from "@/components/shell/announcement-bar";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-instrument-serif",
});

export const metadata: Metadata = {
  title: { template: "%s · Voice agents", default: "Voice agents" },
  description:
    "Describe the voice agent your business needs; AI designs its call flow, and you test, approve and run it.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // data-scroll-behavior: Next turns smooth scrolling (globals.css) off during route changes.
    // suppressHydrationWarning: next-themes and the announcement script set attributes on <html> before React loads.
    <html
      lang="en"
      className={`${inter.variable} ${instrumentSerif.variable}`}
      data-scroll-behavior="smooth"
      suppressHydrationWarning
    >
      <head>
        {/* Hides a dismissed announcement bar before first paint, so it never flashes. */}
        <script dangerouslySetInnerHTML={{ __html: ANNOUNCEMENT_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider attribute="class" disableTransitionOnChange>
          <TooltipProvider>{children}</TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
