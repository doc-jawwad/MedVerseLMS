import { test } from "node:test";
import assert from "node:assert/strict";
import { BlobWriter, ZipWriter, Uint8ArrayReader } from "@zip.js/zip.js/index-native.js";
import { utils, write } from "xlsx";
import { matchOspeArchive } from "../../src/lib/study/ospe-archive.ts";

function excel(names: string[]) {
  const book = utils.book_new();
  const header = ["Image filename", "Station title", "Answer"];
  utils.book_append_sheet(book, utils.aoa_to_sheet([header, ["demo.png", "Sample", "Example"]]), "Sample");
  utils.book_append_sheet(book, utils.aoa_to_sheet([header, ...names.map((name,i) =>
    [name, "Question " + i, "Line 1\nLine 2"])]), "Your batch");
  return new File([write(book, { type: "array", bookType: "xlsx" })], "Stations.xlsx");
}

async function zip(names: string[]) {
  const out = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const name of names) {
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    await out.add(name, new Uint8ArrayReader(image));
  }
  return new File([await out.close()], "images.zip");
}

test("125 stations in worksheet order, including subfolders and mixed case", async () => {
  const names = Array.from({length:125},(_,i) => i + ".png");
  const images = await zip(names.map(n=>"Photos/" + n.toUpperCase()).reverse());
  const result = await matchOspeArchive(excel(names), images, 50);
  assert.equal(result.worksheet, "Your batch");
  assert.equal(result.rows.length,125);
  assert.equal(result.rows[124].sortOrder,174);
  assert.equal(result.rows[20].answer,"Line 1\nLine 2");
  for (const row of result.rows) {
    const file = await row.load();
    assert.equal(file.name.toLowerCase(),row.filename);
    assert.equal(file.type,"image/png");
  }
  assert.equal((await result.rows[0].load()).size,68);
  await result.close();
});

test("existing sample tab works when the batch is empty", async () => {
  const result = await matchOspeArchive(excel([]),await zip(["demo.png","__MACOSX/._demo.png"]),0);
  assert.equal(result.worksheet,"Sample");
  await result.close();
});

test("reject ambiguous matches, extra images, missing files and invalid sort order", async () => {
  const book = excel(["a.png"]);
  const one = await zip(["a.png"]);
  await assert.rejects(matchOspeArchive(book, await zip(["b.png"]),0), /missing a.png/);
  await assert.rejects(matchOspeArchive(book, await zip(["a.png","b.png"]),0), /unmatched/);
  await assert.rejects(matchOspeArchive(book, await zip(["a.png","sub/A.png"]),0), /Duplicate/);
  await assert.rejects(matchOspeArchive(excel(["a.png","A.png"]),one,0), /repeats/);
  await assert.rejects(matchOspeArchive(book,one,-1), /sort order/);
});
