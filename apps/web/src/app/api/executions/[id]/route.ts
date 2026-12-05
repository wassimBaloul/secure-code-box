import { detail } from "@/lib/handlers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return detail(request, (await params).id);
}
