import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Playground } from "@/components/form-engine/Playground";

export const metadata: Metadata = { title: "Form engine playground (developer only)" };
export const dynamic = "force-dynamic";

/** Developer-only: not served by a production build. */
export default function FormEnginePage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <>
      <div className="banner" role="status">
        <strong>DEVELOPER PLAYGROUND, SYNTHETIC DATA ONLY.</strong> Not the patient application. Nothing is saved, sent or submitted, and nothing here decides eligibility.
      </div>
      <main className="shell">
        <div className="title">
          <h1>Form engine</h1>
          <span>Ohio Medicaid ODM 07216 (Rev. 11/2025)</span>
        </div>
        <Playground />
      </main>
    </>
  );
}
