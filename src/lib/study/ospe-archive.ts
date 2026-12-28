import { BlobReader, BlobWriter, ZipReader } from "@zip.js/zip.js/index-native.js";
import { read, utils } from "xlsx";
import { OSPE_STATION_IMAGE_MAX_BYTES } from "./upload-rules.ts";

const types = new Map([["jpg","image/jpeg"],["jpeg","image/jpeg"],["png","image/png"],["webp","image/webp"]]);
const key = (name: string) => name.trim().normalize("NFC").toLowerCase();
const zipOptions = { useWebWorkers: false, checkSignature: true };

async function workbookRows(file: File) {
  const max = 32 * 1024 * 1024;
  if (!file.size || file.size > max) throw Error("Choose an Excel workbook under 32 MB.");
  const zip = new ZipReader(new BlobReader(file), zipOptions);
  try {
    const parts = await zip.getEntries();
    if (!parts.some(p => p.filename === "xl/workbook.xml") ||
        parts.some(p => p.encrypted) || parts.reduce((sum,p) => sum + p.uncompressedSize,0) > max) {
      throw Error("Use a plain .xlsx workbook under 32 MB expanded, without embedded images or passwords.");
    }
  } finally { await zip.close(); }
  const book = read(await file.arrayBuffer(), { type: "array", cellFormula: false, cellHTML: false });
  const sheets = book.SheetNames.map(name => {
    const sheet = book.Sheets[name];
    const range = utils.decode_range(sheet["!ref"] ?? "A1");
    range.s.c = 0;
    range.e.c = 3;
    const lines = utils.sheet_to_json<string[]>(sheet, { header: 1, range, raw: false, defval: "", blankrows: false })
      .map(row => row.map(v => String(v).trim())).filter(row => row.some(Boolean));
    if (/^(image filename|filename|image file name)$/i.test(lines[0]?.[0] ?? "")) lines.shift();
    return { name, lines };
  }).filter(s => s.lines.length);
  const selected = sheets.find(s => s.name === "Your batch") ?? sheets[0];
  if (!selected) throw Error("There are no station rows in this workbook.");
  if (sheets.some(s => s !== selected && !(selected.name === "Your batch" && s.name === "Sample"))) {
    throw Error("Keep the stations in one worksheet per import.");
  }
  return selected;
}

export async function matchOspeArchive(excel: File, archive: File, start: number) {
  const { name: worksheet, lines } = await workbookRows(excel);
  const zip = new ZipReader(new BlobReader(archive), zipOptions);
  try {
    const files = new Map<string, () => Promise<File>>();
    for (const entry of await zip.getEntries()) {
      const parts = entry.filename.split(/[\\/]/);
      const name = parts.at(-1) ?? "";
      if (entry.directory || parts.includes("__MACOSX") || name.startsWith(".")) continue;
      const type = types.get(key(name).split(".").pop()!);
      if (!type) continue;
      if (entry.encrypted || !entry.uncompressedSize || entry.uncompressedSize > OSPE_STATION_IMAGE_MAX_BYTES) {
        throw Error(`${name} must be an unencrypted, nonempty image up to 10 MB.`);
      }
      if (files.has(key(name))) throw Error(`Duplicate ZIP filename — ${name}. Use unique names across folders.`);
      files.set(key(name), async () => {
        const blob = await entry.getData(new BlobWriter(type), zipOptions);
        if (blob.size !== entry.uncompressedSize) throw Error(`Incomplete image — ${name}`);
        return new File([blob], name, { type });
      });
    }
    const seen = new Set<string>();
    const rows = lines.map(([filename,title,answer,extra],i) => {
      const ref = `Station ${i+1}`;
      if (!filename || !title || !answer || extra) throw Error(`${ref} needs exactly three columns — image filename, title and answer.`);
      if (title.length > 200 || answer.length > 20000) throw Error(`${ref} exceeds 200 title characters or 20,000 answer characters.`);
      const sortOrder = start + i;
      if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 2147483647) throw Error("Check the starting sort order.");
      const id = key(filename);
      if (seen.has(id)) throw Error(`${ref} repeats ${filename} in Excel.`);
      const load = files.get(id);
      if (!load) throw Error(`${ref} — missing ${filename} in the ZIP. Check its extension.`);
      seen.add(id);
      return { filename, title, answer, sortOrder, load };
    });
    const extra = [...files.keys()].filter(k => !seen.has(k));
    if (extra.length) throw Error(`${extra.length} unmatched ZIP image(s), including ${extra[0]}. Remove unused images or add their rows.`);
    return { worksheet, rows, close: () => zip.close() };
  } catch (error) {
    await zip.close();
    throw error;
  }
}
