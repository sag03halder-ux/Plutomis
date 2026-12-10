// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PLATFORM_PRIVACY_URL, PLATFORM_TERMS_URL, copyFor, isPlatformHost, isWhiteLabel, legalLinks, modeFromQuery, queryForMode } from "../brand-panel";

const { auth, client, navigate, host, brandState } = vi.hoisted(() => {
  const defaultBrand: Record<"id" | "primary_color" | "accent_color" | "domain_ssl_status", string> & Record<"app_name" | "logo_id" | "favicon_id" | "auth_logo_id" | "auth_abstract_id" | "terms_url" | "privacy_url" | "custom_domain", string | null> = {
    id: "default", app_name: "Plutomis", logo_id: null, favicon_id: null, primary_color: "#2563eb", accent_color: "#7c3aed",
    auth_logo_id: null, auth_abstract_id: null, terms_url: null, privacy_url: null, custom_domain: null, domain_ssl_status: "none",
  };
  return {
    auth: { signInWithEmail: vi.fn(), signUpWithEmail: vi.fn(), signInWithGoogle: vi.fn(), refreshUser: vi.fn() },
    client: { requestPasswordReset: vi.fn(), resetPassword: vi.fn() },
    navigate: vi.fn(),
    host: { value: "app.plutomis.com" },
    brandState: { brand: { ...defaultBrand }, defaultBrand },
  };
});
const defaultBrand = brandState.defaultBrand;

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/lib/BrandContext", () => ({ useBrand: () => ({ brand: brandState.brand, loading: false, ready: true }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: client }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigate }));
vi.mock("../brand-panel", async (orig) => ({ ...(await orig<typeof import("../brand-panel")>()), currentHostname: () => host.value }));

import AuthPage from "@/pages/Auth";
import ResetPasswordPage from "@/pages/ResetPassword";

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}
const open = (url = "/auth", Page: () => React.ReactElement = () => <AuthPage />) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Page />
      <Where />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  host.value = "app.plutomis.com";
  brandState.brand = { ...defaultBrand };
  auth.signInWithEmail.mockResolvedValue({ error: null });
  auth.signUpWithEmail.mockResolvedValue({ error: null });
  auth.signInWithGoogle.mockResolvedValue(undefined);
  auth.refreshUser.mockResolvedValue(undefined);
  client.requestPasswordReset.mockResolvedValue({ error: null });
  client.resetPassword.mockResolvedValue({ error: null });
});
afterEach(cleanup);

describe("helpers", () => {
  it("reads the starting form from ?mode=", () => {
    expect(modeFromQuery(null)).toBe("sign-in");
    expect(modeFromQuery("signin")).toBe("sign-in");
    expect(modeFromQuery("signup")).toBe("sign-up");
    expect(modeFromQuery("SIGN-UP")).toBe("sign-up");
    expect(modeFromQuery("forgot")).toBe("forgot");
    expect(modeFromQuery("nonsense")).toBe("sign-in");
    expect(queryForMode("sign-in")).toBeNull();
    expect(queryForMode("sign-up")).toBe("signup");
    expect(queryForMode("forgot")).toBe("forgot");
  });

  it("knows the platform's hosts from a customer's", () => {
    for (const h of ["app.plutomis.com", "plutomis.com", "dev.plutomis.com", "app.plutomis.com", "plutomis.com", "localhost", "127.0.0.1"]) expect(isPlatformHost(h)).toBe(true);
    for (const h of ["auth.acme.test", "notplutomis.com", "plutomis.com.evil.test"]) expect(isPlatformHost(h)).toBe(false);
    expect(isWhiteLabel({ custom_domain: "auth.acme.test" }, "auth.acme.test")).toBe(true);
    expect(isWhiteLabel({ custom_domain: "auth.acme.test" }, "app.plutomis.com")).toBe(false);
    expect(isWhiteLabel({ custom_domain: null }, "auth.acme.test")).toBe(false);
  });

  it("only puts http(s) legal links on the page, and never the platform's on a white-label host", () => {
    expect(legalLinks({ terms_url: null, privacy_url: null }, false)).toEqual({ terms: PLATFORM_TERMS_URL, privacy: PLATFORM_PRIVACY_URL });
    expect(legalLinks({ terms_url: null, privacy_url: null }, true)).toEqual({ terms: null, privacy: null });
    expect(legalLinks({ terms_url: "javascript:alert(1)", privacy_url: "https://acme.test/privacy" }, true)).toEqual({ terms: null, privacy: "https://acme.test/privacy" });
  });

  it("says the trial only for the platform's own brand", () => {
    expect(copyFor("sign-up", false).title).toBe("Start your free trial");
    expect(copyFor("sign-up", true).title).toBe("Create your account");
    expect(copyFor("sign-up", true).lead).not.toMatch(/trial/i);
  });
});

describe("sign in", () => {
  it("opens on sign in with the right autocomplete hints", () => {
    open();
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Sign in" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Email").getAttribute("autocomplete")).toBe("email");
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("current-password");
    expect(screen.queryByLabelText("Name")).toBeNull();
  });

  it("signs in with the typed email and password and goes to the app", async () => {
    const user = userEvent.setup();
    open();
    await user.type(screen.getByLabelText("Email"), "maya@northwind.example");
    await user.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/"));
    expect(auth.signInWithEmail).toHaveBeenCalledWith("maya@northwind.example", "hunter2hunter2");
  });

  it("shows a failed sign in in a live region and stays on the page", async () => {
    auth.signInWithEmail.mockResolvedValue({ error: { message: "Invalid email or password" } });
    const user = userEvent.setup();
    open();
    await user.type(screen.getByLabelText("Email"), "maya@northwind.example");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const text = await screen.findByText("Invalid email or password");
    expect(text.closest("[aria-live]")?.getAttribute("aria-live")).toBe("polite");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("the Google button starts Google sign in and says it is redirecting", async () => {
    auth.signInWithGoogle.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(auth.signInWithGoogle).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: /Redirecting to Google/ })).toBeTruthy();
  });

  it("brings back a Google failure on the page instead of losing it", async () => {
    auth.signInWithGoogle.mockRejectedValue(new Error("popup blocked"));
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByText("popup blocked")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
  });
});

describe("create account", () => {
  it("?mode=signup opens the sign up form with the trial line", () => {
    open("/auth?mode=signup");
    expect(screen.getByRole("heading", { level: 1, name: "Start your free trial" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Create account" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Name").getAttribute("autocomplete")).toBe("name");
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("new-password");
    expect(screen.getByLabelText("Password").getAttribute("minlength")).toBe("8");
  });

  it("creates the account with name, email and password", async () => {
    const user = userEvent.setup();
    open("/auth?mode=signup");
    await user.type(screen.getByLabelText("Name"), "Maya Chen");
    await user.type(screen.getByLabelText("Email"), "maya@northwind.example");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/"));
    expect(auth.signUpWithEmail).toHaveBeenCalledWith("maya@northwind.example", "correct horse battery", "Maya Chen");
  });

  it("switching the tabs changes the form and the address, replacing it (no Back trap)", async () => {
    const user = userEvent.setup();
    open("/auth");
    await user.click(screen.getByRole("tab", { name: "Create account" }));
    expect(screen.getByRole("heading", { level: 1, name: "Start your free trial" })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/auth?mode=signup");
    await user.click(screen.getByRole("tab", { name: "Sign in" }));
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/auth");
  });

  it("moves between the tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    open("/auth");
    screen.getByRole("tab", { name: "Sign in" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Create account" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("forgot password", () => {
  it("asks for the email and gives the same answer whether or not the account exists", async () => {
    const user = userEvent.setup();
    open("/auth");
    await user.click(screen.getByRole("button", { name: "Forgot password?" }));
    expect(screen.getByRole("heading", { level: 1, name: "Reset your password" })).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await user.type(screen.getByLabelText("Email"), "  nobody@example.com ");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));
    const note = await screen.findByRole("status");
    expect(note.textContent).toBe("If an account exists for nobody@example.com, a reset link is on its way. It expires in 1 hour.");
    expect(client.requestPasswordReset).toHaveBeenCalledWith(expect.objectContaining({ email: "nobody@example.com" }));
  });

  it("?mode=forgot opens it directly and Back to sign in returns", async () => {
    const user = userEvent.setup();
    open("/auth?mode=forgot");
    expect(screen.getByRole("heading", { level: 1, name: "Reset your password" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeTruthy();
  });
});

describe("coming back from Google (unchanged)", () => {
  it("shows a suspended account", async () => {
    open("/auth?error=account_suspended");
    expect(await screen.findByText("Account suspended. Contact support.")).toBeTruthy();
  });
  it("shows any other Google error with its code", async () => {
    open("/auth?error=access_denied");
    expect(await screen.findByText("Google sign in failed: access_denied")).toBeTruthy();
  });
  it("stores the token, refreshes the user and goes to the app", async () => {
    open("/auth?token=abc123");
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/"));
    expect(localStorage.getItem("auth_token")).toBe("abc123");
    expect(auth.refreshUser).toHaveBeenCalled();
  });
  it("switching form clears the old Google error", async () => {
    const user = userEvent.setup();
    open("/auth?error=access_denied");
    await screen.findByText("Google sign in failed: access_denied");
    await user.click(screen.getByRole("tab", { name: "Create account" }));
    expect(screen.queryByText("Google sign in failed: access_denied")).toBeNull();
  });
});

describe("the brand", () => {
  it("on the platform's host: the product panel, the way back to the site, and the platform's legal links", () => {
    open();
    expect(screen.getByRole("heading", { level: 2, name: "The AI-driven client acquisition platform" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to plutomis.com" }).getAttribute("href")).toBe("https://plutomis.com");
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe(PLATFORM_TERMS_URL);
    expect(screen.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe(PLATFORM_PRIVACY_URL);
  });

  it("on a white-label host: the brand's name, links and cover, and nothing that says Plutomis", () => {
    host.value = "auth.acme.test";
    brandState.brand = { ...defaultBrand, id: "acme", app_name: "Acme Outreach", custom_domain: "auth.acme.test", primary_color: "#0f766e", accent_color: "#164e63", auth_abstract_id: "cover-1", terms_url: "https://acme.test/terms", privacy_url: "https://acme.test/privacy" };
    const { container } = open("/auth?mode=signup");
    expect(container.textContent).not.toMatch(/plutomis/i);
    expect(container.innerHTML).not.toMatch(/plutomis/i);
    expect(screen.queryByRole("link", { name: "Back to plutomis.com" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Create your account" })).toBeTruthy();
    expect(screen.getAllByText("Acme Outreach").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("https://acme.test/terms");
    const cover = container.querySelector("aside img") as HTMLImageElement;
    expect(cover.getAttribute("src")).toContain("cover-1");
  });

  it("a white-label host with no links and no cover shows no legal line and a colour panel", () => {
    host.value = "auth.acme.test";
    brandState.brand = { ...defaultBrand, id: "acme", app_name: "Acme Outreach", custom_domain: "auth.acme.test" };
    const { container } = open();
    expect(screen.queryByText(/By continuing/)).toBeNull();
    expect(container.querySelector("aside img")).toBeNull();
    expect(within(container.querySelector("aside") as HTMLElement).getByText("Acme Outreach")).toBeTruthy();
  });
});

describe("reset password page", () => {
  const reset = (url: string) => open(url, () => <ResetPasswordPage />);

  it("a link without a token says so and offers the way back", () => {
    reset("/reset-password");
    expect(screen.getByRole("alert").textContent).toContain("This reset link is invalid or has expired.");
    expect(screen.getByRole("link", { name: /Back to sign in/ }).getAttribute("href")).toBe("/auth");
  });

  it("checks the two passwords match, then changes it with the token", async () => {
    const user = userEvent.setup();
    reset("/reset-password?token=t1");
    await user.type(screen.getByLabelText("New password"), "a-long-password");
    await user.type(screen.getByLabelText("Confirm password"), "a-different-one");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("The two passwords don't match.")).toBeTruthy();
    expect(client.resetPassword).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(screen.getByLabelText("Confirm password"), "a-long-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(client.resetPassword).toHaveBeenCalledWith({ newPassword: "a-long-password", token: "t1" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/auth", { replace: true }));
  });

  it("can show and hide a password", async () => {
    const user = userEvent.setup();
    reset("/reset-password?token=t1");
    const field = screen.getByLabelText("New password") as HTMLInputElement;
    expect(field.type).toBe("password");
    await user.click(screen.getAllByRole("button", { name: "Show password" })[0]);
    expect(field.type).toBe("text");
  });
});

describe("words", () => {
  it("has no em dashes in any of the page's files", () => {
    const files = ["pages/Auth.tsx", "pages/ResetPassword.tsx", "components/auth/AuthCard.tsx", "components/auth/AuthShell.tsx", "components/auth/AuthProductPanel.tsx", "components/auth/brand-panel.ts", "components/auth/GoogleButton.tsx", "components/auth/PasswordField.tsx", "components/auth/ModeSwitch.tsx", "components/auth/BrandMark.tsx"];
    for (const f of files) expect(readFileSync(resolve(__dirname, "../../..", f), "utf8")).not.toContain("—");
  });
});

// keep fireEvent referenced for environments that tree-shake unused imports
void fireEvent;
