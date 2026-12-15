import { applicationApi } from "@/server/applications";

export const dynamic = "force-dynamic";
export const POST = async (request: Request, { params }: { params: Promise<{ applicationId: string }> }) => applicationApi.previewRemoval(request, (await params).applicationId);
