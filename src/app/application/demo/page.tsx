import type { Metadata } from "next";
import { DemoApp } from "@/components/demo/DemoApp";
import "../application.css";

export const metadata: Metadata = { title: "Simulated demo: health coverage application" };

/** Needs no database, no voice server and no key. Nothing on this page sends a request. */
export default function DemoPage() {
  return <DemoApp />;
}
