import { z } from "zod";
import { bezpecnaCesta, nazevZCesty, overCastNazvu, pripona } from "../soubory/cesta";
import { infoNeboNic, type Strom, volejJson } from "../soubory/client";
import { vsechnyKoreny } from "../soubory/koreny";
import { MAX_NAHRANI, stahniZdroj, zjistiZdroj } from "../soubory/m365";
import { urciUmisteni, velikost, zobrazCestu, type Umisteni } from "../soubory/umisteni";
import {
  chybaProdlevy,
  KOS,
  korenProZapis,
  LISTEK_TTL,
  najdiDuplicitu,
  nahledListku,
  otisk,
  chceRok,
  pravidloZip,
  rozbalZip,
  type Operace,
  POKYN_POTVRZENI,
  proved,
  SABLONA_PROJEKTU,
  ulozListek,
  vezmiListek,
  vKosi,
} from "../soubory/zapis";
import { errorResult, getUserFromCtx, textResult, ToolInputError, type ToolUser } from "./context";
import type { ToolModule } from "./types";

const MAX_BASE64_BAJTU = 3 * 1024 * 1024;

const slozkaPole = z.string().max(80).optional().describe("Allowed top folder, e.g. '100-Obchod' or 'uctarna'. May be omitted when 'cesta' starts with it.");

/** Umístění pro zápis: kořen s právem zápisu, mimo koš. */
function mistoZapisu(slozka: string | undefined, cesta: string | undefined, user: ToolUser): Umisteni {
  const u = urciUmisteni(slozka, cesta, user.upn);
  korenProZapis(u.koren.id, user.upn);
  if (vKosi(u.cesta)) throw new ToolInputError(`Do ${KOS} se nezapisuje. Obnovit položku z koše jde přesunem (soubory_pripravit_presun).`);
  return u;
}

async function musiBytSlozka(u: Umisteni) {
  const i = await infoNeboNic(u.koren.id, u.cesta);
  if (!i) throw new ToolInputError(`Složka ${zobrazCestu(u)} neexistuje. Ověř název přes soubory_vypis.`);
  if (i.typ !== "slozka") throw new ToolInputError(`${zobrazCestu(u)} je soubor, ne složka.`);
}

async function nesmiExistovat(koren: string, cesta: string, zobraz: string) {
  if (await infoNeboNic(koren, cesta)) throw new ToolInputError(`${zobraz} už existuje. Konektor nic nepřepisuje, zvol jiný název.`);
}

async function vydej(user: ToolUser, op: Operace, nahled: Record<string, unknown>) {
  const listek = await ulozListek({ oid: user.oid, upn: user.upn, op, nahled });
  return textResult({ nahled, provedeno: false, listek, platnostMinut: LISTEK_TTL / 60, pokyn: POKYN_POTVRZENI });
}

const nazevPole = (popis: string) =>
  z
    .string()
    .min(1)
    .max(150)
    .describe(popis);

function overNazev(n: string): string {
  const s = n.normalize("NFC").trim();
  if (/[\\/]/.test(s)) throw new ToolInputError("Název nesmí obsahovat lomítko.");
  overCastNazvu(s);
  return s;
}

export const registerZapisTools: ToolModule = (server) => {
  server.registerTool(
    "soubory_pripravit_slozku",
    {
      title: "Soubory – připravit novou složku",
      description:
        "Prepare creating a new folder (missing parent levels are created too). Returns a preview and a ticket; nothing changes yet. Read the preview to the user and call soubory_potvrdit_zapis only after the user explicitly said yes in a NEW message. Existing folders are never overwritten. For a whole new sales project use soubory_pripravit_projekt.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().min(1).max(400).describe("Path of the NEW folder inside the top folder, including its name, e.g. '2026\\\\ECZ-26-110 Novák, RD Brno\\\\08 PROJEKT'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = mistoZapisu(slozka, cesta, user);
        if (!u.cesta) throw new ToolInputError("Zadej název nové složky.");
        await nesmiExistovat(u.koren.id, u.cesta, zobrazCestu(u));
        return vydej(user, { druh: "slozka", koren: u.koren.id, cesta: u.cesta }, { akce: "nová složka", kde: zobrazCestu(u) });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_pripravit_projekt",
    {
      title: "Soubory – připravit nový projekt",
      description: `Prepare creating a new sales project folder in the projects folder (100-Obchod, inside the year subfolder) with the standard subfolders: ${SABLONA_PROJEKTU.join(", ")}. The project name follows the house format 'ECZ-RR-NNN Příjmení Jméno, RD Obec' – never invent the job number, ask the user or look it up in the INTRANET Evora connector (hledat_zakazky). Returns a preview and a ticket; nothing changes yet. Confirm with soubory_potvrdit_zapis only after the user's explicit yes in a NEW message.`,
      inputSchema: z.object({
        nazev: nazevPole("Project folder name, e.g. 'ECZ-26-110 Novák Jan, RD Brno'."),
        rok: z.number().int().min(2020).max(2100).optional().describe("Year subfolder (default: current year)."),
        bezPodslozek: z.boolean().optional().describe("Create only the project folder without the standard subfolders."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ nazev, rok, bezPodslozek }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const koren = vsechnyKoreny().find((k) => k.projekty);
        if (!koren) throw new ToolInputError("Není nastavená složka pro projekty.");
        korenProZapis(koren.id, user.upn);
        const jmeno = overNazev(nazev);
        const r = String(rok ?? new Date().getFullYear());
        const u: Umisteni = { koren, cesta: bezpecnaCesta(`${r}\\${jmeno}`) };
        await musiBytSlozka({ koren, cesta: r });
        await nesmiExistovat(koren.id, u.cesta, `Projekt ${zobrazCestu(u)}`);
        const podobne = await volejJson<{ vysledky: { cesta: string }[] }>("hledat", { koren: koren.id, cesta: "", dotaz: jmeno.split(/\s+/)[0], typ: "slozka", max: 5 }).catch(() => ({ vysledky: [] }));
        const podslozky = bezPodslozek ? [] : SABLONA_PROJEKTU;
        return vydej(user, { druh: "projekt", koren: koren.id, cesta: u.cesta, podslozky }, {
          akce: "nový projekt",
          kde: zobrazCestu(u),
          podslozky,
          upozorneni: podobne.vysledky.length ? `Podobně pojmenované složky už existují: ${podobne.vysledky.map((v) => zobrazCestu({ koren, cesta: "" }, v.cesta)).join(", ")}` : undefined,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_pripravit_nahrani",
    {
      title: "Soubory – připravit nahrání souboru",
      description:
        "Prepare uploading a NEW file into a folder. Source: a Microsoft 365 file (odkaz = SharePoint/OneDrive link) or an e-mail attachment (zpravaId from the Evora M365 connector's mail_search/mail_get, schranka for a shared mailbox, priloha = attachment name or id; one attachment per upload) – the server downloads it after confirmation, nothing goes through the chat, max 95 MB. Without a source, the content is sent as base64 in soubory_potvrdit_zapis (max 3 MB). A file with the same name is never overwritten. Raiffeisenbank statements: PDF → 040-Uctarna\\\\BANKY\\\\RB\\\\VÝPISY PDF\\\\<year of the statement period> (never directly into VÝPISY PDF), .gpc → 040-Uctarna\\\\BANKY\\\\RB\\\\DATOVÉ VÝPISY (refused when the same file name is already in its subfolder Načtené). RB data statements arrive as a ZIP attachment: pass the ZIP as the source with target DATOVÉ VÝPISY and the connector unpacks it and uploads only the .gpc files inside (each checked against Načtené; the preview lists them). Returns a preview and a ticket; confirm with soubory_potvrdit_zapis only after the user's explicit yes in a NEW message.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().max(400).optional().describe("Target folder (must exist), e.g. 'BANKY\\\\RB\\\\VÝPISY PDF' or a pasted 'V:\\\\…' path."),
        nazev: z.string().max(150).optional().describe("File name to store, with extension. Default: the source file name."),
        odkaz: z.string().max(2000).optional().describe("SharePoint/OneDrive file link (https://…sharepoint.com/…)."),
        zpravaId: z.string().max(500).optional().describe("E-mail message id (Microsoft Graph id)."),
        schranka: z.string().max(200).optional().describe("Shared mailbox address; omit for the user's own mailbox."),
        priloha: z.string().max(500).optional().describe("Attachment file name or id in the e-mail; may be omitted when it has exactly one."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, nazev, odkaz, zpravaId, schranka, priloha }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        if (odkaz && zpravaId) throw new ToolInputError("Zadej buď odkaz na soubor, nebo e-mail s přílohou, ne obojí.");
        const cil = mistoZapisu(slozka, cesta, user);
        if (chceRok(cil.koren.id, cil.cesta)) throw new ToolInputError(`Výpisy se ukládají do podsložky podle roku výpisu, např. ${zobrazCestu(cil, String(new Date().getFullYear()))}. Zadej cestu i s rokem; když složka roku chybí, připrav ji přes soubory_pripravit_slozku.`);
        await musiBytSlozka(cil);
        const zdroj = odkaz || zpravaId ? await zjistiZdroj(user.oid, { odkaz, zpravaId, schranka, priloha }) : undefined;
        // ZIP do složky s pravidlem rozbalení (datové výpisy RB): nahrají se soubory z archivu, ne ZIP.
        const pravidlo = pravidloZip(cil.koren.id, cil.cesta);
        if (pravidlo && zdroj && pripona(zdroj.nazev) === ".zip") {
          const { soubory, vynechano } = rozbalZip(await stahniZdroj(user.oid, zdroj), pravidlo.pripony);
          const nove: { nazev: string; otisk: string; velikost: number }[] = [];
          const preskocit: string[] = [];
          for (const f of soubory) {
            const jm = overNazev(f.nazev);
            const c = bezpecnaCesta(`${cil.cesta}\\${jm}`);
            const dup = await najdiDuplicitu(cil.koren.id, c);
            if (dup) preskocit.push(`${jm} (už je v ${zobrazCestu({ koren: cil.koren, cesta: "" }, dup)})`);
            else if (await infoNeboNic(cil.koren.id, c)) preskocit.push(`${jm} (už ve složce je)`);
            else nove.push({ nazev: jm, otisk: otisk(f.data), velikost: f.data.length });
          }
          if (!soubory.length) throw new ToolInputError(`V ZIPu ${zdroj.nazev} není žádný soubor ${pravidlo.pripony.join(", ")}.`);
          if (!nove.length) throw new ToolInputError(`Všechny výpisy ze ZIPu ${zdroj.nazev} už jsou nahrané nebo načtené: ${preskocit.join(", ")}. Nenahrávám nic.`);
          return vydej(user, { druh: "rozbaleni", koren: cil.koren.id, slozka: cil.cesta, zdroj, soubory: nove.map(({ nazev: n, otisk: o }) => ({ nazev: n, otisk: o })) }, {
            akce: "rozbalit ZIP a nahrát soubory z něj",
            zdroj: `${zdroj.typ === "posta" ? "příloha e-mailu" : "soubor z M365"} ${zdroj.nazev}`,
            kam: zobrazCestu(cil),
            nahraje: nove.map((f) => `${f.nazev} (${velikost(f.velikost)})`),
            preskoci: preskocit.length ? preskocit : undefined,
            vynechanoZeZipu: vynechano.length ? vynechano : undefined,
          });
        }
        const jmeno = overNazev(nazev?.trim() || zdroj?.nazev || "");
        if (!pripona(jmeno)) throw new ToolInputError("Název souboru musí mít příponu (.pdf, .gpc, …).");
        const cestaSouboru = bezpecnaCesta(`${cil.cesta}\\${jmeno}`);
        const zobraz = zobrazCestu(cil, jmeno);
        await nesmiExistovat(cil.koren.id, cestaSouboru, `Soubor ${zobraz}`);
        const dup = await najdiDuplicitu(cil.koren.id, cestaSouboru);
        if (dup) throw new ToolInputError(`Soubor ${jmeno} už je v ${zobrazCestu({ koren: cil.koren, cesta: "" }, dup)} (načtený). Nenahrávám ho znovu.`);
        return vydej(user, { druh: "nahrani", koren: cil.koren.id, cesta: cestaSouboru, zdroj }, {
          akce: "nahrát nový soubor",
          kam: zobraz,
          zdroj: zdroj ? (zdroj.typ === "posta" ? `příloha e-mailu ${zdroj.nazev}` : `soubor z M365 ${zdroj.nazev}`) : "obsah pošli v soubory_potvrdit_zapis (obsahBase64, max 3 MB)",
          velikost: zdroj ? velikost(zdroj.velikost) : undefined,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_pripravit_presun",
    {
      title: "Soubory – připravit přesun nebo přejmenování",
      description:
        "Prepare moving a file or folder to another folder, renaming it, or both (also restoring something from the _Koš recycle folder). The target must not exist – nothing is overwritten. Moving between top folders works only where you may write in both, and never out of or into a restricted folder (Účtárna). Returns a preview and a ticket; confirm with soubory_potvrdit_zapis only after the user's explicit yes in a NEW message.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().min(1).max(400).describe("What to move: path of the file or folder."),
        cilSlozka: z.string().max(80).optional().describe("Target top folder; default the same as the source."),
        cilCesta: z.string().max(400).optional().describe("Target folder (must exist); default the source's current folder (= rename)."),
        novyNazev: z.string().max(150).optional().describe("New name; default keeps the name."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, cilSlozka, cilCesta, novyNazev }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const z = urciUmisteni(slozka, cesta, user.upn);
        korenProZapis(z.koren.id, user.upn);
        if (!z.cesta) throw new ToolInputError("Celou povolenou složku přesouvat nejde.");
        const info = await infoNeboNic(z.koren.id, z.cesta);
        if (!info) throw new ToolInputError(`${zobrazCestu(z)} neexistuje.`);
        const rodic = z.cesta.split("\\").slice(0, -1).join("\\");
        const cilSl = cilSlozka?.trim() || cilCesta?.trim() ? mistoZapisu(cilSlozka?.trim() || (cilCesta && /^([a-z]:|\\\\)/i.test(cilCesta.trim()) ? undefined : z.koren.id), cilCesta, user) : { koren: z.koren, cesta: rodic };
        if (vKosi(cilSl.cesta)) throw new ToolInputError(`Do ${KOS} se jen maže (soubory_pripravit_smazani).`);
        if (cilSl.koren.id !== z.koren.id && (cilSl.koren.omezeno || z.koren.omezeno)) throw new ToolInputError("Z Účtárny a do Účtárny se mezi složkami nepřesouvá.");
        await musiBytSlozka(cilSl);
        const jmeno = overNazev(novyNazev?.trim() || nazevZCesty(z.cesta));
        const cilCestaPlna = bezpecnaCesta(`${cilSl.cesta}\\${jmeno}`);
        if (cilSl.koren.id === z.koren.id && cilCestaPlna.toLowerCase() === z.cesta.toLowerCase() && jmeno === nazevZCesty(z.cesta)) throw new ToolInputError("Cíl je stejný jako zdroj.");
        if (info.typ === "slozka" && cilSl.koren.id === z.koren.id && (cilCestaPlna.toLowerCase() + "\\").startsWith(z.cesta.toLowerCase() + "\\") && cilCestaPlna.toLowerCase() !== z.cesta.toLowerCase())
          throw new ToolInputError("Složku nejde přesunout do ní samotné.");
        if (cilCestaPlna.toLowerCase() !== z.cesta.toLowerCase() || cilSl.koren.id !== z.koren.id) await nesmiExistovat(cilSl.koren.id, cilCestaPlna, zobrazCestu(cilSl, jmeno));
        let obsah: string | undefined;
        if (info.typ === "slozka") {
          const s = await volejJson<Strom>("strom", { koren: z.koren.id, cesta: z.cesta, hloubka: 1 }).catch(() => undefined);
          if (s) obsah = `${s.koren.souboruCelkem} souborů, ${velikost(s.koren.velikostCelkem)}${s.zkraceno ? " (víc, než stihnu spočítat)" : ""}`;
        }
        return vydej(user, { druh: "presun", koren: z.koren.id, cesta: z.cesta, cilKoren: cilSl.koren.id, cilCesta: cilCestaPlna }, {
          akce: rodic === cilSl.cesta && cilSl.koren.id === z.koren.id ? "přejmenovat" : "přesunout",
          co: `${info.typ === "slozka" ? "složka" : "soubor"} ${zobrazCestu(z)}`,
          kam: zobrazCestu(cilSl, jmeno),
          obsah,
          z_kose: vKosi(z.cesta) ? "obnovení z koše" : undefined,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_pripravit_smazani",
    {
      title: "Soubory – připravit smazání (do koše)",
      description: `Prepare deleting a file or folder. It is never deleted permanently: it moves to the recycle folder ${KOS}\\\\<date time>\\\\<original path> in the same top folder, where people can restore it (soubory_pripravit_presun) or empty it by hand. The preview shows how many files a folder contains – read it to the user. Confirm with soubory_potvrdit_zapis only after the user's explicit yes in a NEW message.`,
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().min(1).max(400).describe("Path of the file or folder to delete."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka, cesta, user.upn);
        korenProZapis(u.koren.id, user.upn);
        if (!u.cesta) throw new ToolInputError("Celou povolenou složku smazat nejde.");
        if (vKosi(u.cesta)) throw new ToolInputError("Položka už je v koši. Trvale maže jen člověk ručně.");
        const info = await infoNeboNic(u.koren.id, u.cesta);
        if (!info) throw new ToolInputError(`${zobrazCestu(u)} neexistuje.`);
        let obsah: string | undefined;
        if (info.typ === "slozka") {
          const s = await volejJson<Strom>("strom", { koren: u.koren.id, cesta: u.cesta, hloubka: 1 });
          obsah = s.koren.souboruCelkem ? `obsahuje ${s.koren.souboruCelkem} souborů, ${velikost(s.koren.velikostCelkem)}${s.zkraceno ? " a víc" : ""}` : "prázdná";
        }
        return vydej(user, { druh: "smazani", koren: u.koren.id, cesta: u.cesta }, {
          akce: "smazat (přesun do koše, jde obnovit)",
          co: `${info.typ === "slozka" ? "složka" : "soubor"} ${zobrazCestu(u)}`,
          velikost: info.typ === "soubor" ? velikost(info.velikost) : undefined,
          obsah,
          kos: `${u.koren.nazev}\\${KOS}`,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_potvrdit_zapis",
    {
      title: "Soubory – provést připravenou změnu",
      description:
        "Carry out one or more prepared changes (tickets from soubory_pripravit_*). Use ONLY after the user explicitly said yes in a NEW message after reading the preview – never in the same turn as the preparation and never on a general earlier instruction. Several tickets the user confirmed together may be passed at once. For an upload without a Microsoft 365 source, send the file content as obsahBase64 (one ticket, max 3 MB). Each ticket works once, only for its user, 15 minutes.",
      inputSchema: z.object({
        listek: z.string().min(10).max(400).describe("Ticket from the preview; several separated by commas."),
        obsahBase64: z.string().max(Math.ceil((MAX_BASE64_BAJTU * 4) / 3) + 8).optional().describe("File content in base64 (only for an upload without a source)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ listek, obsahBase64 }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const listky = [...new Set(listek.split(/[\s,;]+/).filter(Boolean))].slice(0, 20);
        if (obsahBase64 && listky.length !== 1) throw new ToolInputError("Obsah souboru jde poslat jen s jedním lístkem.");
        // Nejdřív zkontrolovat všechny (platnost, prodleva), teprve pak provádět.
        for (const t of listky) {
          const l = await nahledListku(t, user.oid);
          if (!l) throw new ToolInputError(`Lístek ${t} neplatí (vypršel, byl použit, nebo patří jinému uživateli). Připrav náhled znovu.`);
          const p = chybaProdlevy(l.vytvoreno);
          if (p) throw new ToolInputError(p);
        }
        let obsah: Uint8Array | undefined;
        if (obsahBase64) {
          const b64 = obsahBase64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
          if (!/^[A-Za-z0-9+/_-]+=*$/.test(b64)) throw new ToolInputError("Obsah není platné base64.");
          obsah = new Uint8Array(Buffer.from(b64, "base64"));
          if (obsah.length > MAX_BASE64_BAJTU) throw new ToolInputError("Soubor je větší než 3 MB. Nahraj ho z Microsoft 365 (odkaz nebo příloha e-mailu).");
        }
        const vysledky: Record<string, unknown>[] = [];
        for (const t of listky) {
          const l = await vezmiListek(t, user.oid);
          if (!l) {
            vysledky.push({ listek: t, provedeno: false, chyba: "Lístek mezitím přestal platit." });
            continue;
          }
          if (l.op.druh === "nahrani" && !l.op.zdroj && !obsah) {
            vysledky.push({ listek: t, provedeno: false, chyba: "Chybí obsah souboru (obsahBase64). Připrav náhled znovu." });
            continue;
          }
          try {
            vysledky.push({ ...(l.nahled as object), ...(await proved(l, obsah)) });
          } catch (e) {
            vysledky.push({ ...(l.nahled as object), provedeno: false, chyba: errorResult(e).content[0].text });
          }
        }
        return textResult(listky.length === 1 ? vysledky[0] : { vysledky });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_zrusit_zapis",
    {
      title: "Soubory – zrušit připravenou změnu",
      description: "Cancel a prepared change (ticket from soubory_pripravit_*) when the user says no.",
      inputSchema: z.object({ listek: z.string().min(10).max(40) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ listek }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const l = await vezmiListek(listek.trim(), user.oid);
        return textResult({ zruseno: !!l });
      } catch (e) {
        return errorResult(e);
      }
    },
  );
};

