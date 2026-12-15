import { applicationApi } from "@/server/applications";

export const dynamic = "force-dynamic";
export const POST = async (request: Request, { params }: { params: Promise<{ applicationId: string }> }) => applicationApi.archive(request, (await params).applicationId);
