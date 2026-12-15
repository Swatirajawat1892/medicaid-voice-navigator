import type { Metadata } from "next";
import { ApplicationApp } from "@/components/application/ApplicationApp";
import "./application.css";

export const metadata: Metadata = { title: "Health coverage application (synthetic demo)" };
export const dynamic = "force-dynamic";

export default async function ApplicationPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  return (
    <>
      <div className="banner" role="note">
        <strong>DEMO: USE MADE-UP INFORMATION ONLY.</strong> Answers are saved in a local test database and are not sent to any agency. This is not a government website, and it does not decide who qualifies.
      </div>
      <ApplicationApp initialId={typeof id === "string" ? id : null} />
    </>
  );
}
