/**
 * SOP (Standard Operating Procedure) staging store.
 *
 * Holds a pending PDF in the browser's IndexedDB until the user clicks
 * "Save Settings" in the AI Conversation Manager. Survives page refreshes
 * so a user can pick a file, walk away, and commit later without losing
 * their work or leaving orphaned R2 objects behind.
 *
 * Why IndexedDB (and not localStorage/sessionStorage):
 *   - localStorage/sessionStorage cap at ~5MB. SOPs are PDFs up to 10MB.
 *   - IndexedDB handles Blob natively — no base64 inflation.
 *   - ~50MB+ quota per origin on modern browsers.
 *   - No new npm dependency: uses native `window.indexedDB`.
 *
 * Key = campaignId, so each campaign has at most one staged file. Picking
 * a new file overwrites the previous stage for the same campaign.
 */

const DB_NAME = "sop-staging";
const DB_VERSION = 1;
const STORE_NAME = "pending";

export interface StagedSOPFile {
  /** The raw PDF as picked by the user. */
  blob: Blob;
  /** Original file name (e.g. "sales-sop.pdf"). */
  name: string;
  /** File size in bytes. */
  size: number;
  /** MIME type — always "application/pdf" in practice. */
  type: string;
  /** When the file was staged (ISO string). */
  stagedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("IndexedDB is not available in this environment"));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
  return dbPromise;
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    const request = fn(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * Stage a PDF for later commit. Overwrites any existing staged file for
 * this campaignId — picking a new file replaces the old one without ever
 * touching R2 or Cloudflare Vectorize.
 */
export async function stageFile(campaignId: string, file: File): Promise<void> {
  if (!campaignId) throw new Error("campaignId is required to stage a file");
  const entry: StagedSOPFile = {
    blob: file,
    name: file.name,
    size: file.size,
    type: file.type || "application/pdf",
    stagedAt: new Date().toISOString(),
  };
  await tx("readwrite", (store) => store.put(entry, campaignId));
}

/**
 * Retrieve the staged file for a campaign (or null if none).
 */
export async function getStagedFile(
  campaignId: string,
): Promise<StagedSOPFile | null> {
  if (!campaignId) return null;
  const entry = await tx<StagedSOPFile | undefined>(
    "readonly",
    (store) => store.get(campaignId) as IDBRequest<StagedSOPFile | undefined>,
  );
  return entry ?? null;
}

/**
 * Remove the staged file for a campaign. Idempotent — safe to call when
 * nothing is staged.
 */
export async function clearStagedFile(campaignId: string): Promise<void> {
  if (!campaignId) return;
  await tx("readwrite", (store) => store.delete(campaignId));
}

/**
 * Quickly check whether a staged file exists. Cheaper than getStagedFile
 * if you only need the boolean.
 */
export async function hasStagedFile(campaignId: string): Promise<boolean> {
  if (!campaignId) return false;
  const key = await tx<IDBValidKey | undefined>(
    "readonly",
    (store) => store.getKey(campaignId) as IDBRequest<IDBValidKey | undefined>,
  );
  return key !== undefined;
}
