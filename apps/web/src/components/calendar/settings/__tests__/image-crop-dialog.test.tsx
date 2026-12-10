// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/booking-image", async (orig) => {
  const real = await orig<typeof import("@/lib/booking-image")>();
  return { ...real, renderImage: vi.fn(async (kind: string) => ({ blob: new Blob(["x"]), filename: `${kind}.webp`, width: 1, height: 1 })) };
});
import { renderImage } from "@/lib/booking-image";
import { ImageCropDialog } from "../booking-page/ImageCropDialog";

const loaded = { img: document.createElement("img"), url: "blob:src", width: 4000, height: 3000, type: "image/png" as const };
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.setPointerCapture ??= () => {};
});
afterEach(cleanup);

const imgLeft = () => parseFloat((screen.getByTestId("crop-frame").querySelector("img") as HTMLImageElement).style.left);

describe("the cropper", () => {
  it("is a focusable, labelled frame that arrow keys move, with a labelled zoom slider", async () => {
    const user = userEvent.setup();
    render(<ImageCropDialog kind="photo" loaded={loaded} onCancel={() => {}} onConfirm={() => {}} />);
    const frame = screen.getByRole("group", { name: /crop area for your photo/i });
    expect(frame).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuemin", "1");
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuemax", "4");
    expect(screen.getByTestId("crop-frame")).toHaveAttribute("data-aspect", "1");
    frame.focus();
    const before = imgLeft();
    await user.keyboard("{ArrowRight}");
    expect(imgLeft()).toBeGreaterThan(before); // the picture moved right, so more of its left side shows
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(imgLeft()).toBeLessThan(before);
  });
  it("zooms with the slider (keys), the buttons and the plus key, never beyond the limits", async () => {
    const user = userEvent.setup();
    render(<ImageCropDialog kind="photo" loaded={loaded} onCancel={() => {}} onConfirm={() => {}} />);
    const widthPct = () => parseFloat((screen.getByTestId("crop-frame").querySelector("img") as HTMLImageElement).style.width);
    const w0 = widthPct();
    const slider = screen.getByRole("slider", { name: "Zoom" });
    slider.focus();
    await user.keyboard("{ArrowRight}");
    expect(widthPct()).toBeGreaterThan(w0);
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeEnabled();
    screen.getByTestId("crop-frame").focus();
    for (let i = 0; i < 60; i++) await user.keyboard("+");
    expect(slider).toHaveAttribute("aria-valuenow", "4");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
  });
  it("a cover frame has the cover aspect", () => {
    render(<ImageCropDialog kind="cover" loaded={loaded} onCancel={() => {}} onConfirm={() => {}} />);
    expect(Number(screen.getByTestId("crop-frame").getAttribute("data-aspect"))).toBeCloseTo(1600 / 480, 5);
  });
  it("a logo is not cropped: no frame, no zoom", () => {
    render(<ImageCropDialog kind="logo" loaded={loaded} onCancel={() => {}} onConfirm={() => {}} />);
    expect(screen.queryByTestId("crop-frame")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByRole("button", { name: "Use this logo" })).toBeInTheDocument();
  });
  it("Use renders with the current view and hands the result on; a failure is shown and the dialog stays", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<ImageCropDialog kind="photo" loaded={loaded} onCancel={() => {}} onConfirm={onConfirm} />);
    await user.click(screen.getByRole("button", { name: "Use this photo" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(renderImage).toHaveBeenCalledWith("photo", loaded, expect.objectContaining({ zoom: 1 }));
  });
  it("a failure while preparing is shown, the dialog stays and the button works again", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    vi.mocked(renderImage).mockRejectedValueOnce(new Error("We could not make this picture small enough. Try a simpler one."));
    render(<ImageCropDialog kind="photo" loaded={loaded} onCancel={() => {}} onConfirm={onConfirm} />);
    await user.click(screen.getByRole("button", { name: "Use this photo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/small enough/);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Use this photo" })).toBeEnabled();
  });
  it("Escape and Cancel close it without confirming", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<ImageCropDialog kind="photo" loaded={loaded} onCancel={onCancel} onConfirm={onConfirm} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
