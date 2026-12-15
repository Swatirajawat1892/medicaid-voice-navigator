import { applicationApi } from "@/server/applications";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => applicationApi.list(request);
export const POST = (request: Request) => applicationApi.create(request);
