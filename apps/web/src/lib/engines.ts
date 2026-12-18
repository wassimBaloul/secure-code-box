export const ENGINE_LABELS = {
  mock: "Factice",
  sandbox: "Sandbox Linux",
  microvm: "MicroVM Firecracker",
} as const;
export type Engine = keyof typeof ENGINE_LABELS;
