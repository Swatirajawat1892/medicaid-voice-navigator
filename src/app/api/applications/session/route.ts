import { applicationApi } from "@/server/applications";

export const dynamic = "force-dynamic";
export const POST = (request: Request) => applicationApi.startSession(request);
