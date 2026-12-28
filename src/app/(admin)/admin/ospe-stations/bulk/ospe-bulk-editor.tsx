"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { parseOspeImport } from "@/lib/study/ospe-import";
import { createOspeStationDraft, setOspeStationStatus } from "@/lib/actions/ospe-stations";
import { isOspeStationImageFile } from "@/lib/study/upload-rules";
import { studyErrorMessage } from "@/lib/study/errors";
import { ospeBulkBatchError, validateOspeBulkItem } from "@/lib/admin/ospe-bulk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Row = {
  requestId: string; filename: string; file?: File; load: () => Promise<File>; title: string; answer: string;
  sortOrder: number; state: "ready" | "uploading" | "saved" | "failed"; error?: string; id?: string; published?: boolean;
};

const pageSize = 8;

function StationPreview({ load }: Pick<Row, "load">) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let url = "";
    load().then(file => {
      if (!disposed) {
        url = URL.createObjectURL(file);
        setSrc(url);
      }
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [load]);
  if (failed) return <span className="text-destructive">Unreadable image</span>;
  if (!src) return <span>Loading…</span>;
  // eslint-disable-next-line @next/next/no-img-element -- local object URL
  return <img src={src} onError={() => setFailed(true)} alt="" className="h-20 w-28 rounded border object-contain" />;
}

export function OspeBulkEditor({ yearId, subjects }: {
  yearId: string; subjects: { id: string; name: string }[];
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [subjectId, setSubjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState("");
  const [start, setStart] = useState("0");
  const running = useRef(false);
  const [excel, setExcel] = useState<File>();
  const [archive, setArchive] = useState<File>();
  const [source, setSource] = useState("");
  const [page, setPage] = useState(0);
  const [reading, setReading] = useState(false);
  const closeZip = useRef<(() => Promise<unknown>) | null>(null);
  useEffect(() => () => { void closeZip.current?.(); }, []);
  const locked = rows.some(row => row.state !== "ready");
  const remaining = rows.filter(row => row.state !== "saved");
  const saved = rows.length - remaining.length;

  function resetRows() {
    void closeZip.current?.();
    closeZip.current = null;
    setPage(0);
    setRows([]);
    setSource("");
    setSheet("");
    setError("");
  }

  async function match(excelFile?: File, zipFile?: File) {
    if (locked || running.current) return;
    resetRows();
    setExcel(excelFile);
    setArchive(zipFile);
    if (!excelFile || !zipFile) return;
    running.current = true;
    setReading(true);
    try {
      const { matchOspeArchive } = await import("@/lib/study/ospe-archive");
      const result = await matchOspeArchive(excelFile, zipFile, Number(start));
      closeZip.current = result.close;
      setSource(result.worksheet);
      setRows(result.rows.map(row => ({ ...row, requestId: crypto.randomUUID(), state: "ready" })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check the Excel workbook and ZIP.");
    } finally {
      running.current = false;
      setReading(false);
    }
  }

  function pick(files: File[]) {
    if (locked || running.current) return;
    const batchError = ospeBulkBatchError(files.map(file => file.size));
    const imageError = files.map(file => isOspeStationImageFile(file)).find(Boolean);
    if (batchError || imageError) {
      setError(batchError ?? studyErrorMessage(imageError!));
      return;
    }
    resetRows();
    const next = files.map((file, i): Row => {
      return { requestId: crypto.randomUUID(), file, filename: file.name, load: async () => file,
        title: file.name.replace(/\.[^.]+$/, "").slice(0, 200), answer: "",
        sortOrder: i, state: "ready" };
    });
    setRows(next);
    setError("");
  }

  function patch(id: string, update: Partial<Row>) {
    setRows(previous => previous.map(row => row.requestId === id ? { ...row, ...update } : row));
  }

  function applySheet() {
    const parsed = parseOspeImport(sheet, rows.flatMap(r => r.file ? [r.file] : []), start);
    const issue = parsed.rows.find(r => r.issue);
    if (issue) {
      setError(`${issue.name} — ${issue.issue}`);
      return;
    }
    if (parsed.invalid || new Set(parsed.rows.map(r => r.name)).size !== rows.length ||
        parsed.rows.length !== rows.length) {
      setError("Use each selected filename exactly once.");
      return;
    }
    setRows(parsed.rows.map(r => ({
      ...rows.find(row => row.file === r.file)!,
      title: r.title, answer: r.answer, sortOrder: r.order,
    })));
    setSheet("");
    setError("");
  }

  async function publish() {
    if (running.current || remaining.length || !window.confirm("Publish all remaining drafts in this batch to students?")) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      for (const row of rows) {
        if (!row.id || row.published) continue;
        const result = await setOspeStationStatus(row.id, "published");
        if (result?.error) {
          setError(studyErrorMessage(result.error));
          return;
        }
        patch(row.requestId, { published: true });
      }
    } catch {
      setError("Publication unconfirmed. Check the station list before retrying.");
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  async function save() {
    if (running.current || !remaining.length || !subjects.some(s => s.id === subjectId)) {
      setError("Choose the subject and complete the manifest.");
      return;
    }
    const invalid = remaining.map(row => validateOspeBulkItem(row)).find(Boolean);
    if (invalid) { setError(invalid); return; }
    running.current = true;
    setBusy(true);
    setError("");
    try {
      // One image per request: preserve the existing server-action body limit.
      for (const row of remaining) {
        patch(row.requestId, { state: "uploading", error: undefined });
        try {
          const fd = new FormData();
          fd.set("requestId", row.requestId);
          fd.set("yearId", yearId);
          fd.set("subjectId", subjectId);
          fd.set("title", row.title);
          fd.set("answer", row.answer);
          fd.set("sortOrder", String(row.sortOrder));
          fd.set("image", await row.load());
          const result = await createOspeStationDraft(fd);
          if ("error" in result) {
            setPage(Math.floor(rows.indexOf(row) / pageSize));
            patch(row.requestId, { state: "failed", error: result.error });
            setError("Batch stopped. Retry this same manifest before continuing.");
            break;
          }
          patch(row.requestId, { state: "saved", id: result.id });
        } catch {
          setPage(Math.floor(rows.indexOf(row) / pageSize));
          patch(row.requestId, { state: "failed", error: "Response not confirmed. Retry this exact row." });
          setError("Batch stopped. Do not reselect files; retry the same manifest.");
          break;
        }
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <div className="grid gap-4" data-testid="ospe-bulk-editor">
    <p className="text-sm text-muted-foreground">Choose a workbook and an image ZIP. Review the matched stations, save drafts, then publish when ready. Keep this page open while saving or publishing.</p>
    <label className="grid gap-1 text-sm">Block / subject
      <select className="rounded-md border bg-background p-2" value={subjectId}
        disabled={busy || locked} onChange={e => setSubjectId(e.target.value)}>
        <option value="">Choose subject</option>
        {subjects.map(subject => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
      </select>
    </label>
    {!locked && <>
      <div className="grid gap-3 rounded-lg border p-4 text-sm">
        <h2 className="font-semibold">Excel and ZIP import</h2>
        <p>Use image filename, station title and answer in columns A–C. Rows set the viewing order. The template uses Your batch when filled, otherwise Sample.</p>
        <p>Include each image once. Subfolders are fine. Use JPEG, PNG or WebP up to 10 MB each.</p>
        <label>Starting sort order
          <Input type="number" min={0} value={start} disabled={busy || reading || !!source}
            onChange={e => setStart(e.target.value)} />
        </label>
        <label>Excel workbook (.xlsx)
          <Input type="file" accept=".xlsx" disabled={reading || busy || (!!rows.length && !source)}
            onChange={e => { void match(e.target.files?.[0], archive); e.target.value = ""; }} />
          {excel?.name}
        </label>
        <label>Image archive (.zip)
          <Input type="file" accept=".zip" disabled={reading || busy || (!!rows.length && !source)}
            onChange={e => { void match(excel, e.target.files?.[0]); e.target.value = ""; }} />
          {archive?.name}
        </label>
        {reading && <p role="status">Matching filenames…</p>}
        {source && <p role="status">{source} · {rows.length} stations matched in Excel order</p>}
      </div>
    </>}
    {!excel && !archive && !locked && <details>
    <summary className="cursor-pointer text-sm font-medium">Or select individual images and paste rows</summary>
    <label className="grid gap-1 text-sm">Station images
      <Input type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy || locked}
        onChange={e => { pick(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
    </label>
    {!locked && <div className="grid gap-2 rounded-lg border p-3 text-sm">
      <label>Paste three spreadsheet columns in viewing order — image filename, title, answer. No header, one line per image.
        <Textarea value={sheet} onChange={e => setSheet(e.target.value)} disabled={busy}
          placeholder={"01.jpg\tIdentify the structure\tFemur"} />
      </label>

      <Button type="button" variant="outline" disabled={busy || !rows.length || !sheet.trim()} onClick={applySheet}>Apply rows and preview</Button>
    </div>}
    </details>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <p role="status" className="text-sm">{saved} of {rows.length} saved · {rows.filter(r => r.published).length} published</p>
    {rows.length > pageSize && <div className="flex items-center gap-3">
      <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
      <span>Page {page + 1} of {Math.ceil(rows.length / pageSize)}</span>
      <Button variant="outline" disabled={(page + 1) * pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</Button>
    </div>}
    {rows.slice(page * pageSize, (page + 1) * pageSize).map((row, index) => <section key={row.requestId} className="grid gap-2 rounded-lg border p-3" data-testid="ospe-bulk-row">
      <div className="flex flex-wrap items-center gap-3">
        <StationPreview load={row.load} />
        <div className="min-w-0 flex-1">
          <p className="break-all text-sm">{page * pageSize + index + 1}. {row.filename}</p>
          <p className="text-xs text-muted-foreground">{row.state}</p>
          {row.id && <Link className="text-sm underline" href={"/admin/ospe-stations/" + row.id}>Edit saved draft</Link>}
        </div>
        {row.state === "ready" && <Button type="button" variant="outline" disabled={busy || locked}
          onClick={() => { if (page && rows.length === page * pageSize + 1) setPage(page - 1); setRows(previous => previous.filter(r => r.requestId !== row.requestId)); }}>Remove</Button>}
      </div>
      <label className="grid gap-1 text-sm">Title
        <Input value={row.title} maxLength={200} disabled={busy || locked}
          onChange={e => patch(row.requestId, { title: e.target.value })} />
      </label>
      <label className="grid gap-1 text-sm">Answer
        <Textarea value={row.answer} maxLength={20_000} disabled={busy || locked}
          onChange={e => patch(row.requestId, { answer: e.target.value })} />
      </label>
      {row.error && <p className="text-sm text-destructive" role="alert">{row.error}</p>}
    </section>)}
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={busy || !remaining.length || !subjectId || !!sheet.trim()}
        onClick={() => void save()}>{busy ? "Saving…" : locked ? "Retry remaining drafts" : "Save drafts"}</Button>
      {!!saved && !remaining.length && rows.some(row => !row.published) &&
        <Button type="button" disabled={busy} onClick={() => void publish()}>Publish batch</Button>}
      <Button type="button" variant="outline" disabled={busy || reading || (!rows.length && !excel && !archive)} onClick={() => {
        if (locked && !window.confirm("Clear this manifest? Saved or unconfirmed drafts may already exist. Check the station list before importing the same files again.")) return;
        resetRows(); setExcel(undefined); setArchive(undefined);
      }}>Clear batch</Button>
      <Button asChild variant="outline"><Link href={"/admin/ospe-stations?year=" + encodeURIComponent(yearId)}>Station list</Link></Button>
    </div>
  </div>;
}
