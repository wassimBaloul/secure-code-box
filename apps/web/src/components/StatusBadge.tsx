import type { Summary } from "@/lib/client";

const LABELS: Record<Summary["status"], string> = {
  queued: "En attente",
  running: "En cours",
  completed: "Terminée",
  failed: "Échec",
  timeout: "Délai dépassé",
  memory_exceeded: "Mémoire dépassée",
  cancelled: "Annulée",
};

export default function StatusBadge({ status }: { status: Summary["status"] }) {
  return <span className={`badge ${status}`}>{LABELS[status]}</span>;
}
