"use client";

/**
 * Import people from a CSV file into a list, as a short wizard: choose the file, check the columns, see what will happen (a dry run
 * that writes nothing), add, and see the result. The dry run says how many rows are new, how many are already in the list or earlier
 * in the file, how many cannot be used and why, and who is already in another list. A list that feeds a running campaign asks for
 * a confirmation first, because new people start within minutes. The import itself is the same request as before.
 */

import { useCallback, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Download, FileText, Loader2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { ImportProgress } from "@/components/campaigns/targeting/ImportProgress";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { leadsApi, type ImportPreview } from "@/lib/api/leads-api";
import {
  COLUMN_LABELS, MAX_FILE_BYTES, SKIP_COLUMN, chunk, detectColumnMapping, mappingProblem, originalDataRows, parseCsv, rejectedRowsCsv, toCanonicalRows,
  type ColumnMapping, type FieldKey,
} from "@/lib/csv-import";
import { cn } from "@/lib/utils";

interface CsvImportTabProps {
  leadSheetId: string;
  onLeadsImported?: () => void;
  /** where "View people" goes; the list page switches to its People tab */
  onViewPeople?: () => void;
}

type Step = "file" | "columns" | "check" | "done";
const STEPS: { key: Step; label: string }[] = [
  { key: "file", label: "File" },
  { key: "columns", label: "Columns" },
  { key: "check", label: "Check" },
  { key: "done", label: "Result" },
];
/** The server takes this many rows in a dry run. */
const MAX_ROWS = 50_000;

interface Result { created: number; skipped: number; duplicates: number; invalid: number; leftOut: number; failed: string | null; runId: string | null }

const download = (name: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};

export default function CsvImportTab({ leadSheetId, onLeadsImported, onViewPeople }: CsvImportTabProps) {
  const [step, setStep] = useState<Step>("file");
  const [file, setFile] = useState<File | null>(null);
  const [all, setAll] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [leaveOutOthers, setLeaveOutOthers] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [showSample, setShowSample] = useState(false);

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<Result | null>(null);

  const headers = all[0] ?? [];
  const problem = useMemo(() => (file ? mappingProblem(mapping, headers) : null), [file, mapping, headers]);
  const original = useMemo(() => originalDataRows(all), [all]);

  const reset = () => {
    setStep("file");
    setFile(null);
    setAll([]);
    setMapping({});
    setError(null);
    setPreview(null);
    setConfirmed(false);
    setLeaveOutOthers(true);
    setResult(null);
    setProgress(0);
  };

  const processFile = useCallback((f: File) => {
    setError(null);
    if (!f.name.toLowerCase().endsWith(".csv")) return setError("Please choose a CSV file.");
    if (f.size > MAX_FILE_BYTES) return setError("The file is over 50 MB. Split it and import the parts.");
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target?.result ?? "").replace(/^﻿/, "");
      const rows = parseCsv(text);
      const hdr = rows[0] ?? [];
      if (hdr.length === 0 || hdr.every((h) => !h)) return setError("This file has no header row. The first line should name the columns.");
      if (originalDataRows(rows).length === 0) return setError("This file has no people in it, only a header row.");
      if (originalDataRows(rows).length > MAX_ROWS) return setError(`This file has more than ${MAX_ROWS.toLocaleString()} rows. Split it and import the parts.`);
      setFile(f);
      setAll(rows);
      setMapping(detectColumnMapping(hdr));
      setStep("columns");
    };
    reader.onerror = () => setError("We could not read this file.");
    reader.readAsText(f);
  }, []);

  const runCheck = async () => {
    setStep("check");
    setChecking(true);
    setError(null);
    setPreview(null);
    setConfirmed(false);
    const { data, error: err } = await leadsApi.previewImport({ lead_sheet_id: leadSheetId, rows: toCanonicalRows(all, mapping) });
    setChecking(false);
    if (err || !data) return setError(err?.message || "We could not check the file. Nothing was added.");
    setPreview(data);
  };

  // rows the import will send: everything the check did not reject, minus people already in other lists when that is chosen
  const plan = useMemo(() => {
    if (!preview) return null;
    const rejected = new Set(preview.rejected.map((r) => r.index));
    const others = leaveOutOthers ? new Set(preview.other_list_rows) : new Set<number>();
    const send: number[] = [];
    for (let i = 0; i < preview.total; i++) if (!rejected.has(i) && !others.has(i)) send.push(i);
    return { send, leftOut: others.size };
  }, [preview, leaveOutOthers]);

  const needsConfirm = !!preview?.gate.requires_confirmation;
  const canAdd = !!preview && !!plan && plan.send.length > 0 && (!needsConfirm || confirmed) && !importing;

  const handleImport = async () => {
    if (!preview || !plan || !file) return;
    setImporting(true);
    setProgress(0);
    setError(null);
    const canonical = toCanonicalRows(all, mapping);
    const rows = plan.send.map((i) => canonical[i]!);
    const runId = crypto.randomUUID();
    let created = 0, skipped = 0, duplicates = 0, invalid = 0;
    let failed: string | null = null;
    let id: string | null = runId;
    const parts = chunk(rows);
    for (let i = 0; i < parts.length; i++) {
      const { data, error: err } = await leadsApi.importCsv({ lead_sheet_id: leadSheetId, rows: parts[i], import_run_id: runId, file_name: file.name });
      if (err || !data) {
        failed = failed ?? (err?.message || "A part of the import failed");
        continue;
      }
      created += data.created_count ?? 0;
      skipped += data.skipped_count ?? 0;
      duplicates += data.duplicate_count ?? 0;
      invalid += data.invalid_count ?? 0;
      if (data.import_run_id) id = data.import_run_id;
      if (!data.success) failed = failed ?? data.error ?? data.errors?.[0] ?? "A part of the import failed";
      setProgress(Math.round(((i + 1) / parts.length) * 100));
    }
    setImporting(false);
    setResult({ created, skipped, duplicates, invalid, leftOut: plan.leftOut, failed, runId: id });
    setStep("done");
    if (created > 0) onLeadsImported?.();
  };

  const downloadRejected = () => {
    if (!preview) return;
    const extra = leaveOutOthers ? preview.other_list_rows.map((index) => ({ index, reason: "in_other_lists" })) : [];
    download(`rejected-${file?.name ?? "rows"}`, rejectedRowsCsv(headers, original, [...preview.rejected, ...extra].sort((a, b) => a.index - b.index)));
  };

  const stepIndex = STEPS.findIndex((s) => s.key === step);
  const rejectedCount = preview ? preview.rejected.length + (leaveOutOthers ? preview.other_list_rows.length : 0) : 0;
  const reasons = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of preview?.rejected ?? []) out[r.reason] = (out[r.reason] ?? 0) + 1;
    return out;
  }, [preview]);

  return (
    <div className="mx-auto w-full max-w-4xl rounded-xl border bg-card text-card-foreground">
      <header className="space-y-4 p-4 md:p-5">
        <div>
          <h3 className="text-base font-semibold leading-6">Import people from a CSV file</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">Check the file first. Nothing is added until you confirm.</p>
        </div>
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s.key} className="flex items-center gap-2" aria-current={i === stepIndex ? "step" : undefined}>
              <span className={cn("flex size-6 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors", i < stepIndex && "border-primary bg-primary text-primary-foreground", i === stepIndex && "border-primary bg-primary/10 text-primary", i > stepIndex && "text-muted-foreground")}>
                {i < stepIndex ? <Check className="size-3" aria-hidden /> : i + 1}
              </span>
              <span className={cn(i === stepIndex ? "font-medium" : "text-muted-foreground")}>{s.label}</span>
              {i < STEPS.length - 1 && <span className="mx-1 hidden h-px w-6 bg-border sm:block" aria-hidden />}
            </li>
          ))}
        </ol>
      </header>
      <div className="space-y-5 border-t p-4 md:p-5">
        {error && (
          <InlineNotice tone="danger" action={step === "check" ? <Button size="sm" variant="outline" onClick={runCheck} className="max-sm:h-11">Try again</Button> : undefined}>
            {error}
          </InlineNotice>
        )}

        {step === "file" && (
          <>
            <div
              role="button"
              tabIndex={0}
              aria-label="Choose a CSV file"
              className={cn(
                "cursor-pointer rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors motion-reduce:transition-none sm:py-14",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                dragActive ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-accent/40",
              )}
              onDragEnter={(e) => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); setDragActive(false); const f = e.dataTransfer.files?.[0]; if (f) processFile(f); }}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
            >
              <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) processFile(f); e.target.value = ""; }} />
              <div className="flex flex-col items-center gap-3">
                <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary"><Upload className="size-6" /></span>
                <p className="text-base font-medium">Choose a CSV file or drop it here</p>
                <p className="text-sm text-muted-foreground">Up to 50 MB and {MAX_ROWS.toLocaleString()} rows</p>
                <span aria-hidden className="mt-1 inline-flex h-9 items-center rounded-md border bg-background px-4 text-sm font-medium shadow-sm max-sm:h-11">Browse files</span>
              </div>
            </div>
            <div className="rounded-xl border bg-muted/30 p-4 text-sm">
              <p className="font-medium">What the file needs</p>
              <p className="mt-1 text-muted-foreground">A header row, a LinkedIn profile URL for each person and a name. Headline, company, email and location are optional.</p>
              <code className="mt-3 block overflow-x-auto whitespace-pre rounded-md border bg-background p-3 font-mono text-xs">{"profile_url,name,headline,company\nhttps://linkedin.com/in/jane-smith,Jane Smith,Product Manager,Microsoft"}</code>
            </div>
          </>
        )}

        {step === "columns" && file && (
          <>
            <FileChip file={file} rows={original.length} onClear={reset} />
            {problem && <InlineNotice tone="danger">{problem} Choose them below.</InlineNotice>}
            <div>
              <h4 className="text-sm font-semibold">Match your columns</h4>
              <p className="mt-0.5 text-sm text-muted-foreground">We matched what we could by name. Check each one.</p>
              <div className="mt-3 divide-y rounded-xl border">
                {(Object.keys(COLUMN_LABELS) as FieldKey[]).map((field) => {
                  const required = field === "profile_url" || field === "name";
                  const mapped = !!mapping[field];
                  return (
                    <div key={field} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_5.5rem] sm:items-center sm:gap-4">
                      <Label htmlFor={`map-${field}`} className="text-sm">{COLUMN_LABELS[field]}{required && <span className="text-destructive"> *</span>}</Label>
                      <Select value={mapping[field] || SKIP_COLUMN} onValueChange={(v) => setMapping((m) => ({ ...m, [field]: v === SKIP_COLUMN ? undefined : v }))}>
                        <SelectTrigger id={`map-${field}`} className={cn("h-10 max-sm:h-11", !mapped && required && "border-destructive")}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SKIP_COLUMN}>Do not use</SelectItem>
                          {headers.map((h, i) => (h ? <SelectItem key={`${h}-${i}`} value={h}>{h}</SelectItem> : null))}
                        </SelectContent>
                      </Select>
                      <span className="hidden sm:block">
                        <StatusBadge tone={mapped ? "success" : required ? "danger" : "neutral"} dot={false}>{mapped ? "Matched" : required ? "Needed" : "Not used"}</StatusBadge>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="space-y-2">
              <h4 className="text-sm font-semibold">First rows of your file</h4>
              <div className="overflow-x-auto rounded-xl border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      {headers.map((h, i) => {
                        const field = (Object.keys(mapping) as FieldKey[]).find((k) => mapping[k] === h);
                        return (
                          <th key={i} scope="col" className="min-w-[9rem] px-3 py-2 text-left font-medium">
                            <span className="block">{h || "(no name)"}</span>
                            {field && <span className="mt-1 inline-flex h-4 items-center rounded bg-primary/10 px-1.5 text-[11px] font-normal text-primary">{COLUMN_LABELS[field]}</span>}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {original.slice(0, 5).map((row, ri) => (
                      <tr key={ri} className="border-t">
                        {headers.map((_, ci) => <td key={ci} className="max-w-[14rem] truncate px-3 py-2">{row[ci] || <span className="text-muted-foreground">-</span>}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              <Button variant="outline" onClick={reset} className="max-sm:h-11"><ArrowLeft aria-hidden /> Choose another file</Button>
              <Button onClick={runCheck} disabled={!!problem} className="max-sm:h-11">Check the file <ArrowRight aria-hidden /></Button>
            </div>
          </>
        )}

        {step === "check" && file && (
          <>
            <FileChip file={file} rows={original.length} onClear={reset} disabled={importing} />
            {checking && (
              <div className="flex items-center gap-3 rounded-xl border p-4 text-sm text-muted-foreground" role="status">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> Checking {original.length.toLocaleString()} rows against this list and your other lists
              </div>
            )}
            {preview && plan && (
              <>
                <section aria-label="What will happen" className="divide-y overflow-hidden rounded-xl border">
                  <Row tone="good" count={plan.send.length} label={plan.send.length === 1 ? "new person" : "new people"} note={plan.send.length > 0 ? "will be added to this list" : "nothing new in this file"} action={preview.sample.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowSample((v) => !v)} aria-expanded={showSample} className="max-sm:h-11">{showSample ? "Hide sample" : `Show ${preview.sample.length}`}</Button>} />
                  {showSample && (
                    <ul className="space-y-1 bg-muted/30 px-4 py-3 text-sm">
                      {preview.sample.map((s) => <li key={s.index} className="truncate"><span className="font-medium">{s.name}</span><span className="text-muted-foreground">{[s.headline, s.company].filter(Boolean).length ? `, ${[s.headline, s.company].filter(Boolean).join(" at ")}` : ""}</span></li>)}
                    </ul>
                  )}
                  {preview.duplicate_in_list > 0 && <Row count={preview.duplicate_in_list} label="already in this list" note="skipped" />}
                  {preview.duplicate_in_file > 0 && <Row count={preview.duplicate_in_file} label="repeat an earlier row of the file" note="skipped" />}
                  {preview.invalid > 0 && (
                    <Row tone="bad" count={preview.invalid} label="rows we cannot use" note={Object.entries(reasons).filter(([k]) => k === "missing_url" || k === "not_linkedin_profile" || k === "missing_name").map(([k, n]) => `${n.toLocaleString()} ${k === "missing_url" ? "without a profile URL" : k === "missing_name" ? "without a name" : "with a URL that is not a LinkedIn profile"}`).join(", ")} />
                  )}
                  {preview.in_other_lists > 0 && (
                    <div className="space-y-2 px-4 py-3">
                      <Row bare tone="warn" count={preview.in_other_lists} label="already in another list" note={(leaveOutOthers ? "left out. " : "added anyway. ") + preview.other_lists.map((l) => `${l.name} (${l.count.toLocaleString()})`).join(", ")} />
                      <div className="flex items-start gap-3 rounded-lg bg-muted/40 p-3">
                        <Checkbox id="leave-out" checked={leaveOutOthers} onCheckedChange={(v) => setLeaveOutOthers(v === true)} className="mt-0.5" />
                        <Label htmlFor="leave-out" className="text-sm font-normal leading-snug">Leave these out, so nobody is added to two lists and contacted twice. Untick to add them anyway.</Label>
                      </div>
                    </div>
                  )}
                </section>
                {preview.rejected_truncated && <p className="text-xs text-muted-foreground">The downloadable list of rejected rows shows the first 5,000.</p>}

                {needsConfirm && (
                  <InlineNotice tone="warning" title="This list feeds a running campaign">
                    <div className="space-y-3">
                      <p>{preview.gate.running.map((c) => c.name).join(", ")} {preview.gate.running.length === 1 ? "is" : "are"} running on this list. People you add now start within about 10 minutes.</p>
                      <div className="flex items-start gap-3">
                        <Checkbox id="confirm-feed" checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} className="mt-0.5" />
                        <Label htmlFor="confirm-feed" className="text-sm font-normal leading-snug">I understand. Add {plan.send.length.toLocaleString()} {plan.send.length === 1 ? "person" : "people"} and let the campaign start on them.</Label>
                      </div>
                      <p className="text-xs opacity-80">To review them first, pause the campaign before adding.</p>
                    </div>
                  </InlineNotice>
                )}
                {!needsConfirm && preview.gate.paused.length > 0 && (
                  <p className="text-sm text-muted-foreground">{preview.gate.paused.map((c) => c.name).join(", ")} {preview.gate.paused.length === 1 ? "is" : "are"} paused on this list and will not start on new people until resumed.</p>
                )}

                {importing && (
                  <div className="space-y-2" role="status">
                    <ImportProgress state="in_progress" percent={progress} compact />
                    <p className="text-xs text-muted-foreground">Adding people. Keep this page open until it finishes.</p>
                  </div>
                )}

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Button variant="outline" onClick={() => setStep("columns")} disabled={importing} className="max-sm:h-11"><ArrowLeft aria-hidden /> Columns</Button>
                    {rejectedCount > 0 && <Button variant="ghost" onClick={downloadRejected} className="max-sm:h-11"><Download aria-hidden /> Download {rejectedCount.toLocaleString()} left out</Button>}
                  </div>
                  <Button onClick={handleImport} disabled={!canAdd} className="max-sm:h-11">
                    {importing ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> Adding</> : <>Add {plan.send.length.toLocaleString()} {plan.send.length === 1 ? "person" : "people"}</>}
                  </Button>
                </div>
              </>
            )}
          </>
        )}

        {step === "done" && result && (
          <div className="space-y-4">
            {result.created > 0 ? (
              <InlineNotice tone="success" title={`${result.created.toLocaleString()} ${result.created === 1 ? "person" : "people"} added`}>
                {[result.duplicates && `${result.duplicates.toLocaleString()} were already in the list`, result.invalid && `${result.invalid.toLocaleString()} could not be used`, result.leftOut && `${result.leftOut.toLocaleString()} left out because they are in another list`].filter(Boolean).join(". ") || "Every row was added."}
              </InlineNotice>
            ) : (
              <InlineNotice tone="danger" title="Nobody was added">
                {result.failed ?? "Every row was skipped as a duplicate or could not be used."}
              </InlineNotice>
            )}
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Added", result.created],
                ["Already in the list", result.duplicates],
                ["Could not be used", result.invalid],
                ["Left out", result.leftOut],
              ].map(([label, n]) => (
                <div key={label as string} className="rounded-xl border p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 text-xl font-semibold tabular-nums">{(n as number).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            {result.failed && result.created > 0 && <InlineNotice tone="warning">Part of the import failed: {result.failed}. Run the check again to see what is still missing.</InlineNotice>}
            <p className="text-xs text-muted-foreground">This import is recorded in the Imports tab with who ran it and these counts.</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {onViewPeople && <Button onClick={onViewPeople} className="max-sm:h-11">View people</Button>}
              {preview && rejectedCount > 0 && <Button variant="outline" onClick={downloadRejected} className="max-sm:h-11"><Download aria-hidden /> Download left-out rows</Button>}
              <Button variant="outline" onClick={reset} className="max-sm:h-11">Import another file</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FileChip({ file, rows, onClear, disabled }: { file: File; rows: number; onClear: () => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 p-3">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><FileText className="size-5" /></span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="text-xs text-muted-foreground">{rows.toLocaleString()} rows, {(file.size / 1024 / 1024).toFixed(2)} MB</p>
        </div>
      </div>
      <Button variant="ghost" size="icon" onClick={onClear} disabled={disabled} aria-label="Remove the file" className="max-sm:size-11"><X aria-hidden /></Button>
    </div>
  );
}

function Row({ count, label, note, tone, action, bare }: { count: number; label: string; note?: string; tone?: "good" | "bad" | "warn"; action?: React.ReactNode; bare?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1", !bare && "px-4 py-3")}>
      <span className={cn("min-w-[4.5rem] text-xl font-semibold tabular-nums", tone === "good" && "text-success-fg", tone === "bad" && "text-danger-fg", tone === "warn" && "text-warning-fg")}>{count.toLocaleString()}</span>
      <span className="min-w-0 flex-1 basis-48 text-sm"><span className="font-medium">{label}</span>{note ? <span className="text-muted-foreground">. {note.charAt(0).toUpperCase() + note.slice(1)}</span> : null}</span>
      {action}
    </div>
  );
}
