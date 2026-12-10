import { describe, expect, it } from "vitest";
import { ASSIST_ENGINE_READY as FROM_GATE, autopilotEngineReady, enginesFor } from "../services/bot/autopilot-gate.js";
import { ASSIST_ENGINE_READY } from "../services/bot/autonomy/assist-gate.js";
import { autopilotEngineOn, parseAutopilotSwitch } from "../services/bot/autonomy/autopilot-flag.js";

describe("the two engine flags", () => {
    it("with BOT_AUTOPILOT unset Autopilot is not ready and Assist is, and both gates report the same pair", () => {
        const saved = process.env.BOT_AUTOPILOT;
        delete process.env.BOT_AUTOPILOT;
        try {
            expect(autopilotEngineReady("ws-1")).toBe(false);
            expect(ASSIST_ENGINE_READY).toBe(true);
            expect(FROM_GATE).toBe(ASSIST_ENGINE_READY); // one definition, re-exported by assist-gate
            expect(enginesFor("ws-1")).toEqual({ assist: true, autopilot: false });
        } finally {
            if (saved === undefined) delete process.env.BOT_AUTOPILOT;
            else process.env.BOT_AUTOPILOT = saved;
        }
    });

    it("BOT_AUTOPILOT: off by default, all, or a list of workspace ids, read on every call", () => {
        for (const off of [undefined, "", "off", "OFF", "0", "false", "no", "none", " , "]) {
            expect(parseAutopilotSwitch(off).mode, String(off)).toBe("off");
            expect(autopilotEngineOn("ws-1", { BOT_AUTOPILOT: off }), String(off)).toBe(false);
        }
        for (const all of ["all", "ALL", "on", "1", "true", "yes"]) expect(autopilotEngineOn("ws-anything", { BOT_AUTOPILOT: all }), all).toBe(true);
        const env = { BOT_AUTOPILOT: " ws-A , ws-b ,," };
        expect(autopilotEngineOn("ws-a", env)).toBe(true);
        expect(autopilotEngineOn("WS-B", env)).toBe(true);
        expect(autopilotEngineOn("ws-c", env)).toBe(false);
        expect(autopilotEngineOn("", { BOT_AUTOPILOT: "all" })).toBe(false);
        expect(autopilotEngineOn(null, { BOT_AUTOPILOT: "all" })).toBe(false);
        // read per call from the process environment: switching it off is the global kill switch
        const saved = process.env.BOT_AUTOPILOT;
        try {
            process.env.BOT_AUTOPILOT = "ws-x";
            expect(autopilotEngineReady("ws-x")).toBe(true);
            expect(enginesFor("ws-x")).toEqual({ assist: true, autopilot: true });
            process.env.BOT_AUTOPILOT = "off";
            expect(autopilotEngineReady("ws-x")).toBe(false);
        } finally {
            if (saved === undefined) delete process.env.BOT_AUTOPILOT;
            else process.env.BOT_AUTOPILOT = saved;
        }
    });
});
