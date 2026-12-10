// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { BrandConfig } from "@/lib/BrandContext";

const state = vi.hoisted(() => ({ brand: null as unknown, host: "app.plutomis.com" }));
vi.mock("@/lib/BrandContext", () => ({ useBrand: () => ({ brand: state.brand, loading: false, ready: true, refresh: async () => {} }) }));
vi.mock("thinking-orbs", () => ({ ThinkingOrb: (p: { state: string; size: number; theme: string }) => <canvas data-testid="orb" data-state={p.state} data-size={p.size} data-theme={p.theme} /> }));
vi.mock("@/components/auth/brand-panel", async (orig) => ({ ...(await orig<typeof import("@/components/auth/brand-panel")>()), currentHostname: () => state.host }));

import { PageLoader } from "@/components/PageLoader";
import { BootLoader } from "../BootLoader";
import { BrandLogo } from "../BrandLogo";
import { PlatformMark } from "../PlatformMark";
import { ShellProvider } from "../shell-context";
import { PLUTOMIS_MARK_URI } from "../mark-data";

const brand = (o: Partial<BrandConfig> = {}): BrandConfig => ({ id: "default", app_name: "Plutomis", logo_id: null, favicon_id: null, primary_color: "#6366f1", accent_color: "#8b5cf6", auth_logo_id: null, auth_abstract_id: null, terms_url: null, privacy_url: null, custom_domain: null, domain_ssl_status: "none", ...o });
const use = (b: BrandConfig, host = "app.plutomis.com") => { state.brand = b; state.host = host; };
afterEach(() => { cleanup(); use(brand()); });

describe("one loading component", () => {
  it("outside the app shell a page loader is the full-screen boot loader", () => {
    use(brand());
    render(<PageLoader />);
    expect(screen.getByTestId("boot-loader")).toBeTruthy();
    expect(screen.queryByTestId("page-skeleton")).toBeNull();
  });
  it("inside the app shell a page loader is a skeleton, never a full-screen spinner", () => {
    use(brand());
    render(<ShellProvider value={true}><PageLoader label="Loading posts..." /></ShellProvider>);
    expect(screen.getByTestId("page-skeleton").getAttribute("aria-label")).toBe("Loading posts...");
    expect(screen.queryByTestId("boot-loader")).toBeNull();
  });
  it("a section loader is a skeleton block in and out of the shell", () => {
    use(brand());
    render(<PageLoader size="section" />);
    expect(screen.getByTestId("section-skeleton")).toBeTruthy();
    cleanup();
    render(<ShellProvider value={true}><PageLoader size="section" /></ShellProvider>);
    expect(screen.getByTestId("section-skeleton")).toBeTruthy();
  });
  it("announces itself politely and shows the label", () => {
    use(brand());
    render(<BootLoader label="Checking your session" />);
    const el = screen.getByRole("status");
    expect(el.getAttribute("aria-live")).toBe("polite");
    expect(el.textContent).toContain("Checking your session");
  });
  it("is the globe orb with the word Loading, the same for every brand (a white-label brand never gets a platform mark)", () => {
    for (const [b, host] of [[brand(), "app.plutomis.com"], [brand({ logo_id: "L-1" }), "app.plutomis.com"], [brand({ custom_domain: "app.acme.com", primary_color: "#112233" }), "app.acme.com"]] as const) {
      use(b, host);
      const { container, unmount } = render(<BootLoader />);
      const orb = screen.getByTestId("orb");
      expect(orb.getAttribute("data-state")).toBe("searching");
      expect(orb.getAttribute("data-size")).toBe("64");
      expect(container.textContent).toBe("Loading");
      expect(container.querySelector("img")).toBeNull();
      unmount();
    }
  });
  it("draws the orb's ink for the theme index.html already chose", () => {
    use(brand());
    document.documentElement.classList.add("dark");
    const a = render(<BootLoader />);
    expect(screen.getByTestId("orb").getAttribute("data-theme")).toBe("dark");
    a.unmount();
    document.documentElement.classList.remove("dark");
    render(<BootLoader />);
    expect(screen.getByTestId("orb").getAttribute("data-theme")).toBe("light");
  });
});

describe("BrandLogo", () => {
  it("default: the Plutomis mark instead of a letter tile", () => {
    use(brand({ app_name: "Welcome to" }));
    const { container } = render(<BrandLogo brand={brand({ app_name: "Plutomis" })} name="Plutomis" />);
    const img = container.querySelector("img[data-logo=default]");
    expect(img?.getAttribute("src")).toBe(PLUTOMIS_MARK_URI);
    expect(container.textContent).toBe("");
  });
  it("custom logo wins and keeps its alt text", () => {
    const b = brand({ logo_id: "L-7", app_name: "Acme" });
    const { container } = render(<BrandLogo brand={b} name="Acme" />);
    const img = container.querySelector("img[data-logo=custom]");
    expect(img?.getAttribute("src")).toContain("/api/v1/storage/brand/files/L-7/view");
    expect(img?.getAttribute("alt")).toBe("Acme");
  });
  it("white-label without a logo keeps the coloured letter tile", () => {
    use(brand(), "app.acme.com");
    const b = brand({ app_name: "Acme", custom_domain: "app.acme.com", primary_color: "#112233" });
    const { container } = render(<BrandLogo brand={b} name="Acme" />);
    const tile = container.querySelector("[data-logo=letter]") as HTMLElement;
    expect(tile.textContent).toBe("A");
    expect(tile.style.backgroundColor).toBe("rgb(17, 34, 51)");
    expect(container.querySelector("img")).toBeNull();
  });
  it("the sign-in page uses the sign-in logo", () => {
    const b = brand({ auth_logo_id: "A-1", logo_id: "L-1" });
    const { container } = render(<BrandLogo brand={b} name="x" auth />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("/A-1/");
  });
});

describe("PlatformMark (public pages)", () => {
  it("shows on the default brand and never on a white-label one", () => {
    use(brand());
    const a = render(<PlatformMark />);
    expect(a.container.querySelector("img[data-logo=platform]")).toBeTruthy();
    a.unmount();
    use(brand({ custom_domain: "app.acme.com" }), "app.acme.com");
    const b = render(<PlatformMark />);
    expect(b.container.querySelector("img")).toBeNull();
  });
});

describe("the real app: PageLoader users do not need to know where they are", () => {
  it("MemoryRouter-wrapped tree still renders", () => {
    use(brand());
    render(<MemoryRouter><PageLoader /></MemoryRouter>);
    expect(screen.getByTestId("boot-loader")).toBeTruthy();
  });
});
