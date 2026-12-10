// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({
  update: vi.fn(),
  listEmailAccounts: vi.fn(),
  toastError: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  campaignsApi: { update: api.update },
  accountsApi: { listEmailAccounts: api.listEmailAccounts },
  templatesApi: { list: vi.fn().mockResolvedValue({ data: [], error: null }) },
}));
vi.mock("@/api/entities", () => ({ MessageTemplate: { filter: vi.fn().mockResolvedValue([]) }, Lead: { filter: vi.fn().mockResolvedValue([]) } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: api.toastError, success: vi.fn() }) }));
vi.mock("../LexicalMessageEditor", async () => ({ default: (await import("./mock-editor")).MockEditor }));
// the attach control has its own tests (follow-ups.test.tsx, components/attachments); these tests are about something else
vi.mock("@/components/attachments/AttachFiles", () => ({ AttachFiles: () => null }));

import CampaignFlowTab, { type FlowStep } from "../CampaignFlowTab";

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
});

beforeEach(() => {
  api.update.mockResolvedValue({ data: {}, error: null });
  api.listEmailAccounts.mockResolvedValue({ data: [{ id: "e1", email_address: "priya@northwind.example" }], error: null });
  vi.stubGlobal("alert", api.alert);
  window.alert = api.alert;
  window.confirm = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TITLES: Record<string, string> = {
  send_inmail: "Send InMail",
  connection: "Connection Request",
  accept_incoming: "Accept Incoming Requests",
  follow_up: "Follow-up Messages",
  react_post: "React to a post",
  endorse_skill: "Endorse a skill",
  withdraw_request: "Withdraw Connection Request",
};

const premium = { is_premium: true, account_name: "Priya Shah", workspace_id: "ws1" };
const free = { is_premium: false, account_name: "Priya Shah", workspace_id: "ws1" };

const baseCampaign = (o: Record<string, unknown> = {}) => ({
  id: "c1",
  name: "Northwind outbound",
  workspace_id: "ws1",
  source_type: "linkedin_search",
  message_template: "",
  ...o,
});

let latest: { campaign: any; steps: FlowStep[] } = { campaign: null, steps: [] };

function Harness({ campaign: initial, account = premium, leadSheet = null }: { campaign: any; account?: any; leadSheet?: any }) {
  const [campaign, setCampaign] = useState<any>(initial);
  const [steps, setSteps] = useState<FlowStep[]>([]);
  latest = { campaign, steps };
  return (
    <MemoryRouter>
      <CampaignFlowTab campaign={campaign} setCampaign={setCampaign} account={account} flowSteps={steps} setFlowSteps={setSteps} onFlowStepsChange={setSteps} leadSheet={leadSheet} />
    </MemoryRouter>
  );
}

/** The element of a step: by test id on the redesign, by climbing from its title on the old markup. */
function stepEl(id: string): HTMLElement {
  const byId = screen.queryByTestId(`step-${id}`);
  if (byId) return byId;
  let el: HTMLElement | null = screen.getByText(TITLES[id]);
  while (el && !el.querySelector('[role="switch"], button')) el = el.parentElement;
  return el as HTMLElement;
}
function stepSwitch(id: string): HTMLElement {
  const byId = screen.queryByTestId(`step-${id}`);
  if (byId) return within(byId).getByRole("switch");
  let el: HTMLElement | null = screen.getByText(TITLES[id]);
  while (el && !el.querySelector('[role="switch"]')) el = el.parentElement;
  return within(el as HTMLElement).getByRole("switch");
}
function renderedStepTitles(): string[] {
  const all = Object.entries(TITLES);
  return all.filter(([, t]) => screen.queryAllByText(t).length > 0).map(([id]) => id);
}
const lastPayload = () => api.update.mock.calls[api.update.mock.calls.length - 1][1];

describe("which steps each lead-sheet type shows", () => {
  const cases: Array<[string, string[]]> = [
    ["linkedin_search", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["sales_navigator", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["url_search", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["linkedin_url_search", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["post_engagers", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["custom_list", ["send_inmail", "connection", "follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["sent_connection_requests", ["follow_up", "react_post", "endorse_skill", "withdraw_request"]],
    ["existing_connections", ["follow_up", "react_post", "endorse_skill"]],
    ["incoming_invitations", ["accept_incoming", "follow_up", "react_post", "endorse_skill"]],
  ];
  it.each(cases)("%s", async (type, expected) => {
    render(<Harness campaign={baseCampaign({ source_type: type })} />);
    await waitFor(() => expect(renderedStepTitles()).toEqual(expected));
  });

  it("falls back to the lead sheet's type when the campaign has none", async () => {
    render(<Harness campaign={baseCampaign({ source_type: undefined })} leadSheet={{ id: "ls1", type: "incoming_invitations" }} />);
    await waitFor(() => expect(renderedStepTitles()).toContain("accept_incoming"));
  });

  it("says the campaign is not loaded instead of crashing", () => {
    render(
      <MemoryRouter>
        <CampaignFlowTab campaign={null as any} setCampaign={() => {}} flowSteps={[]} setFlowSteps={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/campaign not loaded/i)).toBeTruthy();
  });
});

describe("step defaults come from the campaign", () => {
  it("reads the flags and the saved flow_settings", async () => {
    const saved = JSON.stringify([{ id: "react_post", isActive: true, settings: { days: 3, hours: 5 } }]);
    render(<Harness campaign={baseCampaign({ flow_settings: saved, enable_endorse_skill: true, endorse_delay_days: 2, withdraw_delay_days: 14 })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    const by = (id: string) => latest.steps.find((s) => s.id === id)!;
    expect(by("react_post").isActive).toBe(true);
    expect(by("react_post").settings).toEqual({ days: 3, hours: 5 });
    expect(by("endorse_skill").isActive).toBe(true);
    expect(by("endorse_skill").settings).toEqual({ days: 2, hours: 0 });
    expect(by("withdraw_request").settings).toEqual({ days: 14 });
    expect(by("withdraw_request").isActive).toBe(true);
    expect(by("connection").isActive).toBe(true);
    expect(by("send_inmail").isActive).toBe(false);
    expect(by("follow_up").isActive).toBe(true);
  });

  it("loads the workspace's email accounts once", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(api.listEmailAccounts).toHaveBeenCalledWith("ws1"));
  });
});

describe("toggling a step", () => {
  it("saves the same payload and mirrors it into the local campaign with snake_case keys", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(stepSwitch("react_post"));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const [id, payload] = api.update.mock.calls[0];
    expect(id).toBe("c1");
    expect(payload).toMatchObject({
      enableReactToPost: true,
      reactDelayDays: 0,
      reactDelayHours: 1,
      enableEndorseSkill: false,
      endorseDelayDays: 1,
      endorseDelayHours: 0,
      enableWithdrawRequest: true,
      withdrawDelayDays: 7,
      acceptIncomingRequests: false,
      enableConnectionRequest: true,
      enableInmail: false,
      inmailSubject: "",
    });
    expect(JSON.parse(payload.flowSettings)).toEqual([
      { id: "send_inmail", isActive: false, settings: { inmail_subject: "" } },
      { id: "connection", isActive: true, settings: {} },
      { id: "follow_up", isActive: true, settings: {} },
      { id: "react_post", isActive: true, settings: { days: 0, hours: 1 } },
      { id: "endorse_skill", isActive: false, settings: { days: 1, hours: 0 } },
      { id: "withdraw_request", isActive: true, settings: { days: 7 } },
    ]);
    await waitFor(() => expect(latest.campaign.enable_react_to_post).toBe(true));
    expect(latest.campaign.flow_settings).toBe(payload.flowSettings);
    expect(latest.campaign.react_delay_hours).toBe(1);
  });

  it("turns a step off again", async () => {
    render(<Harness campaign={baseCampaign({ enable_react_to_post: true })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(stepSwitch("react_post"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(lastPayload().enableReactToPost).toBe(false);
  });

  it("reports a failed save with a toast and does not touch the local campaign", async () => {
    api.update.mockResolvedValue({ data: null, error: { message: "boom" } });
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(stepSwitch("react_post"));
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Couldn't save the campaign flow", { description: "boom" }));
    expect(latest.campaign.enable_react_to_post).toBeUndefined();
  });

  it("the follow-up step has no switch: it is always part of the flow", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    const fu = latest.steps.find((s) => s.id === "follow_up")!;
    expect(fu.isActive).toBe(true);
    // the only switch inside the follow-up area is the email one
    expect(screen.getByText(/Email Follow-up/)).toBeTruthy();
  });

  it("a required step cannot be toggled: it offers no working switch", async () => {
    const lock = (list: FlowStep[]) => list.map((x) => ({ ...x, isRequired: true }));
    function Locked() {
      const [s, setS] = useState<FlowStep[]>([]);
      const [c, setC] = useState<any>(baseCampaign({ enable_react_to_post: true }));
      return (
        <MemoryRouter>
          <CampaignFlowTab
            campaign={c}
            setCampaign={setC}
            account={premium}
            flowSteps={s}
            setFlowSteps={((u: any) => setS((prev) => lock(typeof u === "function" ? u(prev) : u))) as any}
          />
        </MemoryRouter>
      );
    }
    render(<Locked />);
    await waitFor(() => expect(screen.queryAllByText("React to a post").length).toBeGreaterThan(0));
    const working = screen.getAllByRole("switch").filter((el) => !(el as HTMLButtonElement).disabled);
    // only the email follow-up switch (not a flow step) is left
    expect(working).toHaveLength(1);
    for (const el of screen.getAllByRole("switch")) fireEvent.click(el);
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][1]).toEqual({ enableEmail: true });
  });
});

describe("Premium gating", () => {
  it("locks InMail and the connection note for a free account without any browser dialog", async () => {
    render(<Harness campaign={baseCampaign()} account={free} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    expect(screen.getByText(/Requires LinkedIn Premium/i)).toBeTruthy();
    expect(screen.getByText(/Connection notes restricted to Premium/i)).toBeTruthy();
    expect(stepSwitch("send_inmail").hasAttribute("disabled") || stepSwitch("send_inmail").getAttribute("aria-disabled") === "true" || (stepSwitch("send_inmail") as HTMLButtonElement).disabled).toBe(true);
    const configure = within(stepEl("connection")).getByRole("button", { name: /configure/i }) as HTMLButtonElement;
    expect(configure.disabled).toBe(true);
    fireEvent.click(stepSwitch("send_inmail"));
    fireEvent.click(configure);
    expect(api.alert).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("still lets a free account switch the connection request itself off", async () => {
    render(<Harness campaign={baseCampaign()} account={free} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(stepSwitch("connection"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(lastPayload().enableConnectionRequest).toBe(false);
  });

  it.each([["premium", premium], ["sales_navigator", { ...free, linkedin_account_type: "sales_navigator" }], ["recruiter", { ...free, linkedin_account_type: "recruiter" }]])("treats a %s account as Premium", async (_n, account) => {
    render(<Harness campaign={baseCampaign()} account={account} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    expect(screen.queryByText(/Requires LinkedIn Premium/i)).toBeNull();
    expect((within(stepEl("connection")).getByRole("button", { name: /configure/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stepSwitch("send_inmail"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(lastPayload().enableInmail).toBe(true);
  });
});

describe("step settings", () => {
  it("writes the withdraw delay", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("7");
    expect([...select.options].map((o) => o.value)).toEqual(["3", "7", "14", "30"]);
    fireEvent.change(select, { target: { value: "14" } });
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(lastPayload().withdrawDelayDays).toBe(14);
    expect(JSON.parse(lastPayload().flowSettings).find((s: any) => s.id === "withdraw_request").settings.days).toBe(14);
  });

  it("writes the react timing and keeps the hours field at 1 when it is 0 (existing behaviour)", async () => {
    render(<Harness campaign={baseCampaign({ enable_react_to_post: true })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    const inputs = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    // react days, react hours
    expect(inputs.map((i) => i.value)).toEqual(["0", "1"]);
    fireEvent.change(inputs[0], { target: { value: "3" } });
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(lastPayload().reactDelayDays).toBe(3);
    fireEvent.change(screen.getAllByRole("spinbutton")[1], { target: { value: "5" } });
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(lastPayload().reactDelayHours).toBe(5);
    expect(lastPayload().reactDelayDays).toBe(3);
    fireEvent.change(screen.getAllByRole("spinbutton")[1], { target: { value: "" } });
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(3));
    expect(lastPayload().reactDelayHours).toBe(1);
  });

  it("writes the endorse timing", async () => {
    render(<Harness campaign={baseCampaign({ enable_endorse_skill: true })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    const inputs = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    expect(inputs.map((i) => i.value)).toEqual(["1", "0"]);
    fireEvent.change(inputs[1], { target: { value: "6" } });
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(lastPayload().endorseDelayHours).toBe(6);
    expect(lastPayload().endorseDelayDays).toBe(1);
  });
});

describe("connection note", () => {
  it("opens the editor, saves the note with the same payload and closes", async () => {
    render(<Harness campaign={baseCampaign({ message_template: "Hi {{Lead First Name}}" })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(within(stepEl("connection")).getByRole("button", { name: /configure/i }));
    const editor = await screen.findByRole("textbox", { name: /editor body 300/i });
    expect((editor as HTMLTextAreaElement).value).toBe("Hi {{Lead First Name}}");
    fireEvent.change(editor, { target: { value: "Hello there" } });
    fireEvent.click(screen.getByRole("button", { name: /^save (message|note)$/i }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith("c1", { messageTemplate: "Hello there" }));
    await waitFor(() => expect(latest.campaign.message_template).toBe("Hello there"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /editor body 300/i })).toBeNull());
  });

  it("keeps the dialog open and says so when the save fails", async () => {
    api.update.mockResolvedValue({ data: null, error: { message: "nope" } });
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(within(stepEl("connection")).getByRole("button", { name: /configure/i }));
    await screen.findByRole("textbox", { name: /editor body 300/i });
    fireEvent.click(screen.getByRole("button", { name: /^save (message|note)$/i }));
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Couldn't save the connection note", { description: "nope" }));
    expect(screen.getByRole("textbox", { name: /editor body 300/i })).toBeTruthy();
    expect(latest.campaign.message_template).toBe("");
  });
});

describe("InMail", () => {
  const openInMail = async () => fireEvent.click(await screen.findByRole("button", { name: /edit inmail|write inmail/i }));

  it("shows a summary on the step and opens the editors in a modal", async () => {
    render(<Harness campaign={baseCampaign({ enable_inmail: true, inmail_subject: "Quick idea", inmail_body: "Body one" })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    expect((await screen.findByTestId("inmail-summary-subject")).textContent).toBe("Quick idea");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /editor line 100/i })).toBeNull();
    await openInMail();
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByText("InMail message")).toBeTruthy();
    expect(within(modal).getByRole("textbox", { name: /editor line 100/i })).toBeTruthy();
  });

  it("an InMail that was never written offers Write InMail", async () => {
    render(<Harness campaign={baseCampaign({ enable_inmail: true })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    expect(await screen.findByRole("button", { name: /write inmail/i })).toBeTruthy();
  });

  it("edits the subject and body locally, and Save InMail sends both and closes the modal", async () => {
    render(<Harness campaign={baseCampaign({ enable_inmail: true, inmail_subject: "Quick idea", inmail_body: "Body one" })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    await openInMail();
    const subject = await screen.findByRole("textbox", { name: /editor line 100/i });
    const body = screen.getByRole("textbox", { name: /editor body 2000/i });
    expect((subject as HTMLTextAreaElement).value).toBe("Quick idea");
    fireEvent.change(subject, { target: { value: "A better idea" } });
    fireEvent.change(body, { target: { value: "New body" } });
    expect(api.update).not.toHaveBeenCalled();
    await waitFor(() => expect(latest.campaign.inmail_subject).toBe("A better idea"));
    expect(latest.campaign.inmail_body).toBe("New body");
    expect(latest.steps.find((s) => s.id === "send_inmail")!.settings!.inmail_subject).toBe("A better idea");
    fireEvent.click(screen.getByRole("button", { name: /save inmail/i }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith("c1", { inmailSubject: "A better idea", inmailBody: "New body" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Done closes the modal and keeps the edits locally and the step says they are unsaved", async () => {
    render(<Harness campaign={baseCampaign({ enable_inmail: true, inmail_subject: "Quick idea", inmail_body: "Body one" })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    await openInMail();
    fireEvent.change(await screen.findByRole("textbox", { name: /editor line 100/i }), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: /^done$/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.update).not.toHaveBeenCalled();
    expect(latest.campaign.inmail_subject).toBe("Changed");
    expect((await screen.findByTestId("inmail-summary-subject")).textContent).toBe("Changed");
    expect(screen.getByText("Unsaved edits")).toBeTruthy();
  });

  it("shows the Premium notice on the InMail step for a free account", async () => {
    render(<Harness campaign={baseCampaign({ enable_inmail: true })} account={free} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    expect(await screen.findAllByText(/Premium required/i)).not.toHaveLength(0);
  });

  it("reports a failed InMail save and keeps the modal open", async () => {
    api.update.mockResolvedValue({ data: null, error: { message: "bad" } });
    render(<Harness campaign={baseCampaign({ enable_inmail: true })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    await openInMail();
    fireEvent.click(await screen.findByRole("button", { name: /save inmail/i }));
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Couldn't save the InMail", { description: "bad" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("email follow-up switch", () => {
  const emailSwitch = () => {
    let el: HTMLElement | null = screen.getByText(/Email Follow-up/);
    while (el && !el.querySelector('[role="switch"]')) el = el.parentElement;
    return within(el as HTMLElement).getByRole("switch");
  };
  it("updates the campaign at once and saves enableEmail", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(emailSwitch());
    await waitFor(() => expect(latest.campaign.enable_email).toBe(true));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith("c1", { enableEmail: true }));
  });
  it("puts the campaign back when the save fails", async () => {
    api.update.mockResolvedValue({ data: null, error: { message: "x" } });
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    fireEvent.click(emailSwitch());
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Couldn't update email follow-up", { description: "x" }));
    await waitFor(() => expect(latest.campaign.enable_email).toBe(false));
  });
});

describe("follow-ups through the flow tab", () => {
  it("saves LinkedIn follow-ups without the temporary ids and mirrors them into flow_settings", async () => {
    const saved = JSON.stringify([{ id: "follow_up", isActive: true, settings: {} }]);
    render(<Harness campaign={baseCampaign({ flow_settings: saved, follow_up_messages: [{ delay: 2, delay_hours: 3, message: "Thanks for connecting" }] })} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    let el: HTMLElement | null = screen.getByText(/LinkedIn Follow-up/);
    while (el && !within(el).queryByRole("button", { name: /configure/i })) el = el.parentElement;
    fireEvent.click(within(el as HTMLElement).getByRole("button", { name: /configure/i }));
    const editor = await screen.findByRole("textbox", { name: /editor body 2000/i });
    expect((editor as HTMLTextAreaElement).value).toBe("Thanks for connecting");
    fireEvent.click(screen.getByRole("button", { name: /save follow-?ups|save draft/i }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const payload = lastPayload();
    expect(payload.followUpMessages).toEqual([{ delay: 2, delay_hours: 3, message: "Thanks for connecting" }]);
    expect(JSON.parse(payload.flowSettings).find((s: any) => s.id === "follow_up").settings.messages).toEqual([
      { delay: 2, delay_hours: 3, message: "Thanks for connecting", id: "fu-0" },
    ]);
    await waitFor(() => expect(latest.campaign.follow_up_messages).toEqual([{ delay: 2, delay_hours: 3, message: "Thanks for connecting", id: "fu-0" }]));
  });

  it("starts an empty campaign with one blank message", async () => {
    render(<Harness campaign={baseCampaign()} />);
    await waitFor(() => expect(latest.steps.length).toBe(6));
    let el: HTMLElement | null = screen.getByText(/LinkedIn Follow-up/);
    while (el && !within(el).queryByRole("button", { name: /configure/i })) el = el.parentElement;
    fireEvent.click(within(el as HTMLElement).getByRole("button", { name: /configure/i }));
    const editor = await screen.findByRole("textbox", { name: /editor body 2000/i });
    expect((editor as HTMLTextAreaElement).value).toBe("");
  });
});
