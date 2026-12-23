import { describe, expect, it } from "vitest";
import { emailDeliveryTargets } from "../src/email/delivery";

const recipients = [
  { channel: "telegram", recipientId: "111", name: "Robin", role: "admin" as const, personId: "person:robin" },
  { channel: "telegram", recipientId: "222", name: "Poppy", role: "member" as const, personId: "person:poppy" },
  { channel: "telegram", recipientId: "-999", name: "Family group", role: "member" as const, personId: "person:robin" },
];
const people = [
  { id: "person:robin", props: { email: "Robin@Example.com" } },
  { id: "person:poppy", props: { email: "poppy@example.com" } },
];
const allowlist = [
  { pattern: "robin@example.com", label: null, added_by: "robin@example.com", created_at: "" },
  { pattern: "poppy@example.com", label: null, added_by: "robin@example.com", created_at: "" },
  { pattern: "@school.example", label: null, added_by: "poppy@example.com", created_at: "" },
];

const ids = (r: Array<{ recipientId: string }>) => r.map((x) => x.recipientId);

describe("emailDeliveryTargets", () => {
  it("sends only to the member who emailed, never to group chats", () => {
    expect(ids(emailDeliveryTargets("Robin <robin@example.com>", recipients, people, allowlist))).toEqual(["111"]);
    expect(ids(emailDeliveryTargets("poppy@example.com", recipients, people, allowlist))).toEqual(["222"]);
  });

  it("routes a non-member sender to whoever allow-listed it", () => {
    expect(ids(emailDeliveryTargets("office@school.example", recipients, people, allowlist))).toEqual(["222"]);
  });

  it("falls back to admins when nobody can be matched", () => {
    expect(ids(emailDeliveryTargets("x@unknown.example", recipients, people, []))).toEqual(["111"]);
  });
});

describe("emailDeliveryTargets channel choice", () => {
  const both = [
    { channel: "telegram", recipientId: "111", name: "Robin", role: "admin" as const, personId: "person:robin" },
    { channel: "app", recipientId: "mobile:robin@example.com", name: "Robin", role: "admin" as const, personId: "person:robin" },
  ];

  it("defaults to the in-app chat when the member has one", () => {
    expect(ids(emailDeliveryTargets("robin@example.com", both, people, allowlist))).toEqual([
      "mobile:robin@example.com",
    ]);
  });

  it("honours the member's primary channel", () => {
    expect(
      ids(emailDeliveryTargets("robin@example.com", both, people, allowlist, { "person:robin": "telegram" }))
    ).toEqual(["111"]);
    expect(
      ids(emailDeliveryTargets("robin@example.com", both, people, allowlist, { "person:robin": "app" }))
    ).toEqual(["mobile:robin@example.com"]);
  });

  it("still answers a member whose primary channel is none (they sent the email)", () => {
    expect(
      ids(emailDeliveryTargets("robin@example.com", both, people, allowlist, { "person:robin": "none" }))
    ).toEqual(["mobile:robin@example.com"]);
  });
});
