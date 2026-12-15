import { applicationApi } from "@/server/applications";

export const dynamic = "force-dynamic";
export const GET = async (request: Request, { params }: { params: Promise<{ applicationId: string }> }) => applicationApi.load(request, (await params).applicationId);
