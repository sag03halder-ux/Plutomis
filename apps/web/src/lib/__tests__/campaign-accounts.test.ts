import { describe, expect, it } from "vitest";
import { keepKnownAccountIds } from "../campaign-accounts";

describe("keepKnownAccountIds", () => {
  const known = ["new-1", "other-2"];

  it("drops the id of an account that was removed and keeps the new one", () => {
    expect(keepKnownAccountIds(["old-gone", "new-1"], known, true)).toEqual(["new-1"]);
  });

  it("returns an empty list when the campaign's only account is gone", () => {
    expect(keepKnownAccountIds(["old-gone"], known, true)).toEqual([]);
  });

  it("keeps the order and every account that still exists", () => {
    expect(keepKnownAccountIds(["other-2", "new-1"], known, true)).toEqual(["other-2", "new-1"]);
  });

  it("leaves the ids alone until the account list has loaded", () => {
    expect(keepKnownAccountIds(["old-gone", "new-1"], [], false)).toEqual(["old-gone", "new-1"]);
  });

  it("drops everything when the list loaded and the workspace has no account at all", () => {
    expect(keepKnownAccountIds(["old-gone"], [], true)).toEqual([]);
  });
});
