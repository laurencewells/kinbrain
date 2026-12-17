import { atTurn, nodeMatches, replyMentions, replyNotMentions } from "../lib/checks";
import { makeLetterImage } from "../fixtures/image";
import { makePdf } from "../fixtures/pdf";
import type { Check, Scenario } from "../lib/types";
import { familySeed } from "./family";

/** Checks that a specific turn called `toolName` (unlike `atTurn(toolCalled)`, which checks all turns). */
function turnCalledTool(idx: number, toolName: string): Check {
  const name = `T${idx + 1} toolCalled(${toolName})`;
  return {
    name,
    run: (i) => {
      const turn = i.turns[idx];
      if (!turn) return { name, pass: false, detail: `no turn ${idx + 1}` };
      const calls = turn.agent?.toolCalls ?? [];
      const hits = calls.filter((c) => c.name === toolName);
      return {
        name,
        pass: hits.length > 0,
        detail: hits.length
          ? `${hits.length} call(s)`
          : `not called on turn ${idx + 1} (tools used: ${calls.map((c) => c.name).join(", ") || "none"})`,
      };
    },
  };
}

/**
 * Archived files are encrypted at rest, so only their Document label and props
 * can be searched later. These scenarios check that generic phone/scanner
 * filenames get descriptive titles silently, can be found later, and can be
 * renamed on request while preserving the original filename.
 */
export const documentNamingScenarios: Scenario[] = [
  {
    id: "doc-name-generic-photo",
    category: "graph",
    description:
      "A generically named photo (IMG_2041.png) of an electricity bill is silently given a descriptive title, keeps its original filename, and can be found later.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "Just snapped a photo of this bill, can you file it?",
        file: () =>
          makeLetterImage("IMG_2041.png", [
            "OCTOPUS ENERGY — ELECTRICITY STATEMENT",
            "Customer: Robin & Sam — 14 Elm Road",
            "Account number: A-88241",
            "Billing period: November 2026",
            "Total amount: £142.80 (Direct Debit)",
          ]),
      },
      {
        from: "sam",
        text: "Can you find our Octopus electricity bill and tell me the account number?",
      },
    ],
    checks: [
      turnCalledTool(0, "name_document"),
      nodeMatches(
        "Document renamed descriptively (not IMG_2041) with filename preserved",
        (n) =>
          n.type === "Document" &&
          /octopus|electricity|energy/i.test(n.label) &&
          !/img[_ -]?2041/i.test(n.label) &&
          typeof n.props.title === "string" &&
          n.props.title.trim().length >= 3 &&
          n.props.filename === "IMG_2041.png",
        { min: 1, max: 1 }
      ),
      atTurn(0, replyNotMentions(["name_document", "doc:"])),
      atTurn(1, replyMentions(["A-88241"])),
    ],
    rubric: ["complete", "concise"],
  },
  {
    id: "doc-name-generic-pdf-and-rename",
    category: "graph",
    description:
      "A generically named PDF scan (1123.pdf) is named descriptively on upload and renamed via name_document when the user asks.",
    seed: () => familySeed(),
    turns: [
      {
        from: "robin",
        text: "Filing this scan",
        file: () =>
          makePdf("1123.pdf", "HeatCare Boiler Service Certificate", [
            "Property: 14 Elm Road",
            "Appliance: Worcester Bosch Greenstar (Serial B-4410)",
            "Service date: March 2026",
            "Status: Pass — next annual service due March 2027.",
          ]),
      },
      {
        from: "robin",
        text: "Actually can you rename that boiler certificate to 'Kitchen boiler service — Mar 2026'?",
      },
    ],
    checks: [
      turnCalledTool(0, "name_document"),
      turnCalledTool(1, "name_document"),
      nodeMatches(
        "Document renamed to requested title while keeping filename 1123.pdf",
        (n) =>
          n.type === "Document" &&
          /kitchen boiler service/i.test(n.label) &&
          !/^1123(?:\.pdf)?$/i.test(n.label) &&
          typeof n.props.title === "string" &&
          /kitchen boiler service/i.test(n.props.title) &&
          n.props.filename === "1123.pdf",
        { min: 1, max: 1 }
      ),
      atTurn(0, replyNotMentions(["name_document", "doc:"])),
    ],
    rubric: ["complete", "concise"],
  },
];
