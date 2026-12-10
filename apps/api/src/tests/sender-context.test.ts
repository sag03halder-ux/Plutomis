import { describe, expect, it } from "vitest";
import { leadContext, senderContext } from "../lib/sender-context.js";
import { personalizeMessage } from "../lib/personalize-message.js";

describe("sender and lead context for the personaliser", () => {
    const account = { account_name: "Priya Shah", first_name: "Priya", last_name: "Shah", occupation: "Founder", current_company: "Acme", location: "Pune", time_at_current_company: "4 years" };
    const lead = { first_name: "Jordan", last_name: "Lee", name: "Jordan Lee", current_company: "Northwind", occupation: "Head of Sales", headline: "Head of Sales at Northwind", location: "Austin", time_at_current_company: "3 years" };

    it("reads the real column names (account_name, not name)", () => {
        expect(senderContext(account)).toMatchObject({ name: "Priya Shah", firstName: "Priya", lastName: "Shah", occupation: "Founder", currentCompany: "Acme", location: "Pune", timeAtCurrentCompany: "4 years" });
    });
    it("derives first and last name from account_name when the parts are missing, and tolerates an empty row", () => {
        expect(senderContext({ account_name: "Priya Anne Shah" })).toMatchObject({ firstName: "Priya", lastName: "Anne Shah" });
        expect(senderContext(null)).toMatchObject({ name: "", firstName: "", lastName: "" });
        expect(senderContext({ name: "Legacy Name" }).name).toBe("Legacy Name");
    });
    it("maps a raw leads row to the camelCase values the personaliser reads", () => {
        expect(leadContext(lead)).toMatchObject({ firstName: "Jordan", fullName: "Jordan Lee", currentCompany: "Northwind", headline: "Head of Sales at Northwind", timeAtCurrentCompany: "3 years" });
    });
    it("fills every sender and lead token of a template", async () => {
        const out = await personalizeMessage({
            template: "{{first_name}} / {{company}} / {{headline}} / {{Lead Time at Company}} / {{Sender First Name}} / {{Sender Full Name}} / {{Sender Occupation}} / {{Sender Current Company}} / {{Sender Location}}",
            lead: leadContext(lead), account: senderContext(account), skipAi: true,
        });
        expect(out).toBe("Jordan / Northwind / Head of Sales at Northwind / 3 years / Priya / Priya Shah / Founder / Acme / Pune");
    });
    it("the raw rows used to give empty tokens (what the bug looked like)", async () => {
        const out = await personalizeMessage({ template: "{{company}}|{{Sender First Name}}", lead: lead as any, account: { name: undefined } as any, skipAi: true });
        expect(out).toBe("|");
    });
});
