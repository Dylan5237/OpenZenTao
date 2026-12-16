import { hash } from "../core/trust.js";
import type { EventKind } from "./settings.js";

export type TransportReceipt = {
  /**
   * accepted only means the channel accepted the message; it never means delivered or read.
   * failed is an explicit channel rejection; unknown means the outcome is ambiguous (for example
   * a timeout) and must not be retried automatically.
   */
  status: "accepted" | "failed" | "unknown";
  receiptId?: string;
  code?: string;
};

export type OutgoingMessage = {
  /** Stable per notification; retries reuse the same id. */
  readonly messageId: string;
  /** Mapped external recipient id. Exactly one recipient; there is no group or broadcast target. */
  readonly recipient: string;
  /** Server-side account that owns the message. */
  readonly account: string;
  readonly event: EventKind;
  readonly target: { readonly kind: "task" | "story" | "bug"; readonly id: number };
  readonly title: string;
  readonly body: string;
  /** High-entropy opaque deep-link reference. Contains no business identifiers. */
  readonly ref: string;
  readonly expiresAt: number;
};

/**
 * Real-channel seam. Implementations are responsible for a single recipient only and must
 * return a channel receipt; acceptance is not delivery. This package ships no real implementation
 * and no real channel configuration.
 */
export interface Transport {
  readonly name?: string;
  send(message: OutgoingMessage): Promise<TransportReceipt>;
}

export class SimulatedTransport implements Transport {
  readonly name = "simulated";
  readonly sent: OutgoingMessage[] = [];
  private readonly receipts = new Map<string, string>();

  async send(message: OutgoingMessage): Promise<TransportReceipt> {
    const existing = this.receipts.get(message.messageId);
    if (existing !== undefined) return { status: "accepted", receiptId: existing };
    const receiptId = "sim-" + hash(message.messageId).slice(0, 17);
    this.receipts.set(message.messageId, receiptId);
    this.sent.push(message);
    return { status: "accepted", receiptId };
  }
}
