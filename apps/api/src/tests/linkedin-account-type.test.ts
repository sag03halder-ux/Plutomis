/**
 * classifyLinkedInAccount — Sales Navigator / Recruiter detection from
 * Unipile's account payload.
 *
 * The `premiumFeatures` fixture mirrors the shape Unipile returned for real
 * Sales Navigator accounts on 2026-10-06 (identifiers replaced), which the
 * previous detection classified as `classic`.
 */
import { describe, expect, it } from "vitest";
import { classifyLinkedInAccount } from "../lib/linkedin-account-type.js";

function accountWithIm(im: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
        object: "Account",
        type: "LINKEDIN",
        id: "unipile-acc-1",
        name: "Test Account",
        connection_params: { im: { id: "ACoAATest", username: "Test Account", ...im } },
        ...extra,
    };
}

const CLASSIC = { accountType: "classic", isPremium: false, hasSalesNavigator: false, hasRecruiter: false };

describe("classifyLinkedInAccount", () => {
    it("detects Sales Navigator from premiumFeatures (current Unipile shape)", () => {
        const details = accountWithIm({
            connection_method: "credentials",
            premiumId: "ACwAATestPremium",
            premiumFeatures: ["sales_navigator"],
            premiumContractId: "2000000000",
        });
        expect(classifyLinkedInAccount(details)).toEqual({
            accountType: "sales_navigator",
            isPremium: true,
            hasSalesNavigator: true,
            hasRecruiter: false,
        });
    });

    it("stores Recruiter ahead of Sales Navigator but still reports both seats", () => {
        const details = accountWithIm({ premiumFeatures: ["sales_navigator", "recruiter"] });
        expect(classifyLinkedInAccount(details)).toEqual({
            accountType: "recruiter",
            isPremium: true,
            hasSalesNavigator: true,
            hasRecruiter: true,
        });
    });

    it("treats plain LinkedIn Premium as classic but premium", () => {
        const details = accountWithIm({ premiumId: "ACwAATestPremium", premiumFeatures: ["premium"] });
        expect(classifyLinkedInAccount(details)).toEqual({ ...CLASSIC, isPremium: true });
    });

    it("still reads the legacy seat-object shape", () => {
        const salesNav = accountWithIm(
            { sales_navigator: { owner_seat_id: "seat-1", contract_id: "contract-1" } },
            { premium: true },
        );
        expect(classifyLinkedInAccount(salesNav)).toMatchObject({ accountType: "sales_navigator", isPremium: true, hasSalesNavigator: true });

        const recruiter = accountWithIm(
            { recruiter: { owner_seat_id: "seat-2", contract_id: "contract-2" } },
            { premium: true },
        );
        expect(classifyLinkedInAccount(recruiter)).toMatchObject({ accountType: "recruiter", isPremium: true, hasRecruiter: true });
    });

    it("ignores a legacy seat object that carries an error", () => {
        const details = accountWithIm({
            sales_navigator: { error: "no_seat", owner_seat_id: "seat-1", contract_id: "contract-1" },
        });
        expect(classifyLinkedInAccount(details)).toEqual(CLASSIC);
    });

    it("classifies an account with no paid seat as classic and not premium", () => {
        expect(classifyLinkedInAccount(accountWithIm({ premiumId: null, premiumFeatures: [] }))).toEqual(CLASSIC);
    });

    it("does not throw on missing or malformed payloads", () => {
        expect(classifyLinkedInAccount(undefined)).toEqual(CLASSIC);
        expect(classifyLinkedInAccount({})).toEqual(CLASSIC);
        expect(classifyLinkedInAccount(accountWithIm({ premiumFeatures: "sales_navigator" }))).toEqual(CLASSIC);
    });
});
