import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Aevum Pay — Stablecoin invoices for humans and AI agents", template: "%s · Aevum Pay" },
  description:
    "Create a tUSD8 invoice, share the link, get paid. AI agents pay autonomously with on-chain spending limits — revocable any time. On QDay Aevum testnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          {children}
        </Providers>
      </body>
    </html>
  );
}
