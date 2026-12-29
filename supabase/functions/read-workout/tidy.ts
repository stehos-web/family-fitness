// Turns Claude's answer into the exact block format the phone and watch apps read.
export interface DraftItem { name: string; ex: string | null; sets: number | null; amount: string; reps: string | null; rest: string | null; two_dumbbells: boolean | null; notes: string[] }
export interface Draft { is_workout: boolean; date: string | null; label: string; cut_off: boolean; unsure: string[]; blocks: { name: string; kind: string; note: string | null; items: DraftItem[] }[] }

const slug = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const plain = (s: string) => s.replace(/^\s*(?:[a-z]?\d*\s*)?option(?:\s*\d+)?\s*:\s*/i, "");

/** "45s", "2 min", "1:.30", "1:30" → "0:45", "2:00", "1:30", "1:30". The watch's rest timer needs M:SS. */
export function rest(v: string | null): string {
  if (!v) return "";
  const t = v.toLowerCase().replace(/rest|\s|\.(?=\d\d$)/g, "");
  let m = t.match(/^(\d+):(\d{2})$/), sec = 0;
  if (m) sec = +m[1] * 60 + +m[2];
  else if ((m = t.match(/^(\d+(?:\.\d+)?)m(?:in(?:utes?)?)?(?:(\d+)s?(?:ec)?)?$/))) sec = Math.round(+m[1] * 60) + +(m[2] ?? 0);
  else if ((m = t.match(/^(\d+)(?:s(?:ec(?:onds?)?)?)?$/))) sec = +m[1];
  return sec > 0 && sec < 3600 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : "";
}

export function tidy(d: Draft, known: Record<string, string>) {
  const byName = new Map(Object.entries(known).map(([k, n]) => [plain(n).toLowerCase(), k]));
  const used = new Set<string>();
  const blocks = d.blocks.filter((b) => b.items.length).slice(0, 15).map((b, bi) => {
    const letter = String.fromCharCode(97 + bi);
    const items = b.items.slice(0, 30).map((it, i) => {
      const name = it.name.trim() || "Exercise";
      const sets = it.sets && it.sets > 0 ? Math.min(it.sets, 30) : null;
      const reps = it.reps?.replace(/\s/g, "").match(/^\d+s?/i)?.[0].toLowerCase() ?? "";
      const amount = it.amount.trim(), r = rest(it.rest);
      const out: Record<string, unknown> = { id: `${letter}${i + 1}`, name };
      out.rx = [sets && amount ? `${sets} × ${amount}` : sets ? `${sets} sets` : amount, r && `rest ${r}`].filter(Boolean).join(" · ");
      if (b.kind === "weight" && it.ex) {
        const key = it.ex in known ? it.ex : byName.get(plain(name).toLowerCase()) ?? (slug(it.ex) || slug(plain(name)));
        // The same lift twice in a day keeps one key; its sets are stored under the item id.
        if (key) { out.ex = key; used.add(key); out.sets = sets ?? 3; out.reps = reps; if (it.two_dumbbells !== null) out.pair = it.two_dumbbells; }
      }
      const notes = it.notes.map((n) => n.trim()).filter(Boolean);
      if (notes.length) out.notes = notes;
      return out;
    });
    const out: Record<string, unknown> = { name: b.name.trim() || `Block ${letter.toUpperCase()}`, kind: b.kind, items };
    if (b.note?.trim()) out.note = b.note.trim();
    return out;
  });
  return {
    date: d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null,
    label: d.label.trim().slice(0, 80), cut_off: d.cut_off, unsure: d.unsure, blocks,
    new_lifts: [...used].filter((k) => !(k in known)),
  };
}
