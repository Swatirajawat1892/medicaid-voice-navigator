import type { Metadata } from "next";
import { ApplicationApp } from "@/components/application/ApplicationApp";
import "./application.css";

export const metadata: Metadata = { title: "Health coverage application (synthetic demo)" };
// The date that answers are checked against must be today's, not the build's.
export const dynamic = "force-dynamic";

export default function ApplicationPage() {
  const asOf = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return (
    <>
      <div className="banner" role="note">
        <strong>DEMO: USE MADE-UP INFORMATION ONLY.</strong> Nothing is saved or sent, and reloading the page clears it. This is not a government website, and it does not decide who qualifies.
      </div>
      <ApplicationApp asOf={asOf} />
    </>
  );
}
