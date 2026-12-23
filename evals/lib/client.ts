import type { EvalSeed, EvalSnapshot, EvalTurnRecord } from "../../src/eval/types";

export class TurnTimeoutError extends Error {
  constructor(
    public readonly messageId: string,
    public readonly ceilingMs: number
  ) {
    super(`Turn ${messageId} timed out after ${ceilingMs}ms`);
    this.name = "TurnTimeoutError";
  }
}

export interface SendBody {
  from: string;
  text?: string;
  file?: { filename: string; mimeType: string; base64: string };
  replyToMessageId?: string;
}

export interface EvalTidyCard {
  id: string;
  kind: string;
  prompt: string;
  input: "yes_no" | "pick" | "text";
  options?: Array<{ id: string; label: string; hint?: string }>;
}

export interface ActBody {
  from: string;
  stagedActionId: string;
  decision: "confirm" | "ignore";
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class EvalClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly adminToken: string
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async req(method: string, path: string, body?: unknown, okStatuses: number[] = []) {
    const res = await fetch(`${this.baseUrl}/admin/api/eval${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.adminToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok && !okStatuses.includes(res.status)) {
      const text = await res.text().catch(() => "");
      throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
    }
    return res;
  }

  async createFamily(seed: EvalSeed): Promise<void> {
    await this.req("POST", "/families", seed);
  }

  async send(familyId: string, body: SendBody): Promise<{ messageId: string }> {
    const res = await this.req("POST", `/families/${familyId}/messages`, body);
    return (await res.json()) as { messageId: string };
  }

  async act(familyId: string, body: ActBody): Promise<{ messageId: string }> {
    const res = await this.req("POST", `/families/${familyId}/actions`, body);
    return (await res.json()) as { messageId: string };
  }

  async waitForTurn(
    familyId: string,
    messageId: string,
    opts: { ceilingMs?: number; intervalMs?: number } = {}
  ): Promise<EvalTurnRecord> {
    const ceilingMs = opts.ceilingMs ?? 120_000;
    const intervalMs = opts.intervalMs ?? 1500;
    const deadline = Date.now() + ceilingMs;
    for (;;) {
      const res = await this.req("GET", `/families/${familyId}/turn/${messageId}`, undefined, [404]);
      if (res.status !== 404) {
        const turn = (await res.json()) as EvalTurnRecord;
        if (turn.status === "done") return turn;
      }
      if (Date.now() + intervalMs > deadline) throw new TurnTimeoutError(messageId, ceilingMs);
      await sleep(intervalMs);
    }
  }

  /** The next batch of tidy-queue cards, as the app shows them. */
  async listTidyCards(familyId: string): Promise<EvalTidyCard[]> {
    const res = await this.req("GET", `/families/${familyId}/tidy/cards`);
    return ((await res.json()) as { cards: EvalTidyCard[] }).cards;
  }

  /** Answers one tidy card; a refused answer (400/404/409/502) comes back as `ok: false`, not an error. */
  async answerTidyCard(
    familyId: string,
    cardId: string,
    body: { answer: "yes" | "no" | "later"; value?: string }
  ): Promise<{ ok: boolean; status?: number; applied?: string; error?: string }> {
    const res = await this.req(
      "POST",
      `/families/${familyId}/tidy/cards/${encodeURIComponent(cardId)}/answer`,
      body,
      [400, 404, 409, 502]
    );
    return (await res.json()) as { ok: boolean; status?: number; applied?: string; error?: string };
  }

  async snapshot(familyId: string): Promise<EvalSnapshot> {
    const res = await this.req("GET", `/families/${familyId}/snapshot`);
    return (await res.json()) as EvalSnapshot;
  }

  async deleteFamily(familyId: string): Promise<void> {
    await this.req("DELETE", `/families/${familyId}`);
  }

  async sweep(prefix: string): Promise<void> {
    await this.req("DELETE", `/families?prefix=${encodeURIComponent(prefix)}`);
  }
}
