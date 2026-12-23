// How the step runner asks for "the next step". Progress lives in the Durable Object;
// the transport is only a doorbell, so it can be a queue in production and memory in tests.

export interface JobMessage {
  familyId: string;
  jobId: string;
  step: number;
}

export interface JobTransport {
  send(msg: JobMessage, opts?: { delaySeconds?: number }): Promise<void>;
}

/** Sends job messages through a Cloudflare Queue. */
export function queueTransport(q: Queue<JobMessage>): JobTransport {
  return {
    async send(msg, opts) {
      await q.send(msg, opts?.delaySeconds ? { delaySeconds: opts.delaySeconds } : undefined);
    },
  };
}

/** Records messages instead of delivering them, for tests. */
export class MemoryTransport implements JobTransport {
  sent: { msg: JobMessage; delaySeconds?: number }[] = [];
  private cursor = 0;

  async send(msg: JobMessage, opts?: { delaySeconds?: number }): Promise<void> {
    this.sent.push({ msg, delaySeconds: opts?.delaySeconds });
  }

  /** The oldest message not yet taken, or undefined. */
  next(): JobMessage | undefined {
    return this.sent[this.cursor++]?.msg;
  }
}
