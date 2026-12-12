import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Medicaid Voice Navigator (synthetic demo)",
  description: "Synthetic-data demo. Not a government eligibility service.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, background: "#f7f7f8", color: "#1a1a1a" }}>
        {children}
      </body>
    </html>
  );
}
