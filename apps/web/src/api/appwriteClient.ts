// Stub Appwrite SDK client for sitev2.
// The agency-site LexicalMessageEditor.jsx uses `storage.getFilePreview` to
// render chat attachments. sitev2 doesn't use Appwrite storage, so we provide
// a no-op stub. Any code path that hits `storage.*` will get an empty URL,
// which is acceptable for a feature the user isn't actively exercising in
// sitev2 today.
export const storage = {
  getFilePreview: (..._args: unknown[]) => {
    return { href: "" };
  },
  createFile: async (..._args: unknown[]) => ({ $id: "" }),
  getFile: async (..._args: unknown[]) => null,
  listFiles: async (..._args: unknown[]) => ({ files: [] }),
  deleteFile: async (..._args: unknown[]) => null,
};

export const BUCKETS = {
  chat_attachments: "chat_attachments",
  avatars: "avatars",
  media: "media",
};

export const ID = {
  unique: () => `${Date.now()}-${Math.random().toString(36).slice(2)}`,
};
