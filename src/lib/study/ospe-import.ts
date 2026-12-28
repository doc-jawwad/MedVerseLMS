import { isOspeStationImageFile } from "./upload-rules.ts";

export function parseOspeImport(sheet: string, images: File[], sortOrder: string) {
  const files = new Map(images.map(file => [file.name, file]));
  const rows = sheet.split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
    const [name, title, answer, extra] = line.split("\t").map(cell => cell.trim());
    const file = files.get(name);
    const order = Number(sortOrder) + index;
    const issue = !title || !answer || extra !== undefined ? "Expected three columns"
      : !file ? "Image missing"
      : isOspeStationImageFile(file) ? "Use JPEG, PNG or WebP up to 10 MB"
      : !Number.isInteger(order) || Math.abs(order) > 2147483647 ? "Invalid order" : "";
    return { name, title, answer, file, order, issue };
  });
  const duplicateNames = files.size !== images.length;
  const invalid = !rows.length || rows.some(row => row.issue) || duplicateNames;
  return { rows, duplicateNames, invalid };
}
