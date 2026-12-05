/** Collects process output without ever keeping more than maxBytes in memory. */
export class BoundedOutput {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    const room = this.maxBytes - this.size;
    if (chunk.length > room) this.truncated = true;
    if (room <= 0) return;
    // Copy so that a large source buffer is not retained by a small slice.
    const kept = Buffer.from(chunk.subarray(0, room));
    this.chunks.push(kept);
    this.size += kept.length;
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
