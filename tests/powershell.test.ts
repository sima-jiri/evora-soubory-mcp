import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Windows PowerShell 5.1 na EVORASERVERu: soubor bez BOM čte jako ANSI a typografické uvozovky („ “ ” ‘ ’)
 * i pomlčky (– —) bere jako uvozovky a pomlčku jazyka – rozbijí řetězce (3. 12. 2026 instalace padla).
 */
const dir = path.resolve(import.meta.dirname, "../server/soubory");
describe.each(readdirSync(dir).filter((f) => f.endsWith(".ps1")))("%s", (f) => {
  const buf = readFileSync(path.join(dir, f));
  it("má UTF-8 BOM", () => expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]));
  it("nemá typografické uvozovky ani pomlčky", () => expect(buf.toString("utf8")).not.toMatch(/[„“”‘’–—]/));
});
