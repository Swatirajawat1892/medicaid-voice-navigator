import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/atkinson-hyperlegible-next/index.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Medicaid Voice Navigator (synthetic demo)",
  description: "Synthetic-data demo. Not a government eligibility service.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
