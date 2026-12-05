import { metrics } from "@/lib/handlers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return metrics(request, (await params).id);
}
