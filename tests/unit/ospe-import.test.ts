import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOspeImport } from "../../src/lib/study/ospe-import.ts";

const a = new File(["a"], "a.png", { type: "image/png" });
const b = new File(["b"], "b.jpg", { type: "image/jpeg" });
const sheet = "b.jpg\tFirst\tB\r\n\na.png\tSecond\tA";

test("sheet order determines station order regardless of file selection order", () => {
  const { rows, invalid } = parseOspeImport(sheet, [a, b], "12");
  assert.equal(invalid, false);
  assert.equal(rows[0].file, b);
  assert.equal(rows[1].file, a);
  assert.deepEqual(rows.map(r => [r.order, r.answer]), [[12, "B"], [13, "A"]]);
});

test("block incomplete, ambiguous or malformed imports before upload", () => {
  assert.ok(parseOspeImport(sheet, [a], "0").invalid);
  assert.ok(parseOspeImport(sheet, [a, b, a], "0").invalid);
  assert.ok(parseOspeImport(sheet, [a, b], "2147483647").invalid);
  for (const line of ["", "a.png\tTitle\t", "a.png\tT\tA\textra"]) {
    assert.ok(parseOspeImport(line, [a], "0").invalid);
  }
});
