import { cancel } from "@/lib/handlers";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return cancel(request, (await params).id);
}
