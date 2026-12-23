import { describe, expect, it } from "vitest";
import { pendingSummary, scrubGraphTalk, softenDoneClaims } from "../src/ai/staging";

describe("pendingSummary", () => {
  it("turns past/progressive lead verbs into imperatives", () => {
    expect(pendingSummary("Added the blue 2019 VW Golf (AB19 XYZ)")).toBe("Add the blue 2019 VW Golf (AB19 XYZ)");
    expect(pendingSummary("Filed Northgate car insurance renewal")).toBe("File Northgate car insurance renewal");
    expect(pendingSummary("Adding Northgate renewal deadline")).toBe("Add Northgate renewal deadline");
    expect(pendingSummary("I've added a reminder for Poppy")).toBe("Add a reminder for Poppy");
    // The date-bare-weekday eval: a staged card read "Booked ..." while still waiting for Confirm.
    expect(pendingSummary("Booked Leo for swimming on Sunday at 5:00 PM.")).toBe("Book Leo for swimming on Sunday at 5:00 PM.");
    expect(pendingSummary("I've booked the dentist for Poppy")).toBe("Book the dentist for Poppy");
    expect(pendingSummary("Removed the old swimming slot")).toBe("Remove the old swimming slot");
    expect(pendingSummary("Changed football to 6pm")).toBe("Change football to 6pm");
    expect(pendingSummary("Set up a reminder for the MOT")).toBe("Set up a reminder for the MOT");
  });

  it("leaves imperative and other summaries alone", () => {
    expect(pendingSummary("Add Poppy's dentist on Tuesday")).toBe("Add Poppy's dentist on Tuesday");
    expect(pendingSummary("Suggested to-do for the PTA cake sale")).toBe("Suggested to-do for the PTA cake sale");
    expect(pendingSummary("Set the MOT deadline")).toBe("Set the MOT deadline");
  });
});

describe("softenDoneClaims", () => {
  const pending = ["Add Poppy's Piano Recital on Thursday, December 10 at 4:00 PM"];

  it("rewrites 'already on the calendar' about a pending proposal", () => {
    expect(softenDoneClaims("Poppy's piano recital is already on the calendar for next Thursday!", pending)).toBe(
      "Poppy's piano recital is already proposed (waiting for your Confirm) for next Thursday!"
    );
  });

  it("leaves claims about unrelated items, or with nothing pending, alone", () => {
    const s = "Football training is already on the calendar every Thursday.";
    expect(softenDoneClaims(s, pending)).toBe(s);
    expect(softenDoneClaims("Poppy's piano recital is already on the calendar.", [])).toBe(
      "Poppy's piano recital is already on the calendar."
    );
  });

  it("rewrites 'already booked' too", () => {
    expect(softenDoneClaims("Poppy's piano recital is already booked.", pending)).toBe(
      "Poppy's piano recital is already proposed (waiting for your Confirm)."
    );
  });
});

describe("scrubGraphTalk", () => {
  it("drops clauses about saving to the graph and keeps the rest", () => {
    expect(
      scrubGraphTalk("Add TODO for Poppy's named PE kit and save St Mary's Primary School and Mrs Priya Patel to household graph.")
    ).toBe("Add TODO for Poppy's named PE kit.");
    expect(scrubGraphTalk("Got it! I've added Carys to your knowledge graph. Anything else?")).toBe("Got it! Anything else?");
    expect(scrubGraphTalk("Added the dentist on Tuesday, linking Poppy and Smile Dental in the graph.")).toBe(
      "Added the dentist on Tuesday."
    );
    expect(scrubGraphTalk("Add swimming\nDiff (Swim): Tue → Wed")).toBe("Add swimming\nDiff (Swim): Tue → Wed");
  });

  it("leaves text alone when removing would leave nothing", () => {
    expect(scrubGraphTalk("Graph updated.")).toBe("Graph updated.");
  });

  // dup-routine-exists eval: the reply quoted the calendar id.
  it("drops internal ids from replies", () => {
    expect(
      scrubGraphTalk("Football training is already set up weekly on Thursdays at 4:00 PM (`cal:football-training`), so it continues.")
    ).toBe("Football training is already set up weekly on Thursdays at 4:00 PM, so it continues.");
    expect(scrubGraphTalk("Ticked off goggles [todo:buy-goggles].")).toBe("Ticked off goggles.");
    expect(scrubGraphTalk("Moved swimming (ID: cal:swim-2037-12-08) to Wed.")).toBe("Moved swimming to Wed.");
    expect(scrubGraphTalk("Poppy (person:poppy) has swimming.")).toBe("Poppy has swimming.");
    expect(scrubGraphTalk("Ticked off Semi-skimmed milk (`shop:semi-skimmed-milk`).")).toBe("Ticked off Semi-skimmed milk.");
    expect(scrubGraphTalk("Removed oat milk [ID: shop:oat-milk].")).toBe("Removed oat milk.");
    expect(scrubGraphTalk("See https://cal.example/x or 10:30.")).toBe("See https://cal.example/x or 10:30.");
  });
});
