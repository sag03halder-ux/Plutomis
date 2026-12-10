// @vitest-environment jsdom
/**
 * Images on a post in the Write post dialog: picked files upload to R2 through /api/v1/posts/images (the MCP's route),
 * the saved ids are what schedule/update get, an edited post shows its own images from the storage route, and the
 * preview never shows a stand-in stock photo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/api/feed-api", async (orig) => ({ ...(await orig<any>()), uploadPostImageJson: api.upload }));

import { PostImagesField, postImageProblem, usePostImages } from "@/components/posts/PostImages";
import PostPreview from "@/components/posts/PostPreview";
import { postImageUrl } from "@/lib/api/feed-api";

beforeEach(() => {
  let n = 0;
  (URL as any).createObjectURL = vi.fn(() => `blob:test/${++n}`);
  (URL as any).revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

let hook: ReturnType<typeof usePostImages>;
function Harness() {
  hook = usePostImages("ws1");
  return <PostImagesField images={hook.images} onAdd={hook.add} onRemove={hook.remove} />;
}
const png = (name = "photo.png", size = 1000) => new File([new Uint8Array(size)], name, { type: "image/png" });
const input = () => document.querySelector('input[type="file"]') as HTMLInputElement;
const pick = (files: File[]) => fireEvent.change(input(), { target: { files } });

describe("postImageProblem", () => {
  it("takes PNG, JPEG, GIF and WebP up to 8 MB, nothing else", () => {
    expect(postImageProblem({ name: "a.png", type: "image/png", size: 1000 })).toBeNull();
    expect(postImageProblem({ name: "a.webp", type: "image/webp", size: 8 * 1024 * 1024 })).toBeNull();
    expect(postImageProblem({ name: "a.pdf", type: "application/pdf", size: 1000 })).toMatch(/only PNG, JPEG, GIF and WebP/);
    expect(postImageProblem({ name: "a.svg", type: "image/svg+xml", size: 1000 })).toMatch(/only PNG/);
    expect(postImageProblem({ name: "big.jpg", type: "image/jpeg", size: 8 * 1024 * 1024 + 1 })).toMatch(/at most 8 MB/);
  });
});

describe("Post images field", () => {
  it("only offers the four image types", () => {
    render(<Harness />);
    expect(input().accept).toBe("image/png,image/jpeg,image/gif,image/webp");
    expect(input().multiple).toBe(true);
  });

  it("uploads a picked image at once and keeps the id the server gave it", async () => {
    let finish: (v: unknown) => void = () => {};
    api.upload.mockImplementation(() => new Promise((r) => { finish = r; }));
    render(<Harness />);
    pick([png("team.png")]);
    expect(api.upload).toHaveBeenCalledWith(expect.any(File), "ws1");
    expect(screen.getByLabelText("Uploading")).toBeTruthy();
    expect(hook.uploading).toBe(true);
    expect(hook.fileIds).toEqual([]);
    await act(async () => finish({ id: "uuid-team.png", error: null }));
    expect(hook.uploading).toBe(false);
    expect(hook.fileIds).toEqual(["uuid-team.png"]);
    expect(screen.getByText("1 / 9")).toBeTruthy();
  });

  it("skips files it cannot take and marks a failed upload", async () => {
    api.upload.mockResolvedValue({ id: null, error: { message: "The image could not be stored. Try again." } });
    render(<Harness />);
    pick([new File(["x"], "deck.pdf", { type: "application/pdf" }), png("ok.png")]);
    expect(api.upload).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(hook.failed).toBe(true));
    expect(screen.getByLabelText("Upload failed")).toBeTruthy();
    expect(hook.fileIds).toEqual([]);
  });

  it("stops at 9 images", async () => {
    api.upload.mockImplementation(async (f: File) => ({ id: `id-${f.name}`, error: null }));
    render(<Harness />);
    pick(Array.from({ length: 11 }, (_, i) => png(`p${i}.png`)));
    expect(api.upload).toHaveBeenCalledTimes(9);
    await waitFor(() => expect(hook.fileIds).toHaveLength(9));
    expect(screen.queryByLabelText("Add images")).toBeNull();
  });

  it("an edited post shows its own images from the storage route, and removing one drops its id", () => {
    render(<Harness />);
    act(() => hook.reset(["a-1.png", "b-2.jpg"]));
    expect(hook.fileIds).toEqual(["a-1.png", "b-2.jpg"]);
    const imgs = screen.getAllByRole("img") as HTMLImageElement[];
    expect(imgs[0].getAttribute("src")).toBe(postImageUrl("a-1.png", "ws1"));
    expect(imgs[0].getAttribute("src")).toMatch(/\/api\/v1\/storage\/post-attachments\/files\/a-1\.png\/download\?workspace_id=ws1$/);
    fireEvent.click(screen.getByLabelText("Remove a-1.png"));
    expect(hook.fileIds).toEqual(["b-2.jpg"]);
  });

  it("frees a picked image's preview when it is removed", async () => {
    api.upload.mockResolvedValue({ id: "id-x.png", error: null });
    render(<Harness />);
    pick([png("x.png")]);
    await waitFor(() => expect(hook.fileIds).toEqual(["id-x.png"]));
    fireEvent.click(screen.getByLabelText("Remove x.png"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test/1");
    expect(hook.images).toEqual([]);
  });
});

describe("Post preview images", () => {
  it("shows the real images and never a stand-in stock photo", () => {
    const { container } = render(
      <PostPreview post={{ text: "Hi", attachments: [{ id: "a", preview: "blob:test/9", name: "a.png" }, { id: "b" }] }} />,
    );
    const srcs = Array.from(container.querySelectorAll("img")).map((i) => i.getAttribute("src"));
    expect(srcs).toContain("blob:test/9");
    expect(srcs.some((s) => s?.includes("picsum"))).toBe(false);
    expect(screen.getByText("2 images attached")).toBeTruthy();
  });
});
