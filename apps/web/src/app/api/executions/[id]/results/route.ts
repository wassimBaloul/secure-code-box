import { results } from "@/lib/handlers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return results(request, (await params).id);
}
