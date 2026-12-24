// The rules for a catalog entry. Shared by the Mac server and the GitHub-hosted page.
const extension = (name) => (/[^.].*(\.[^.]+)$/.exec(name)?.[1] ?? "").toLowerCase();
export const STATUSES = ["designed", "in-progress", "completed"];
export const METHODS = ["cnc", "3d-print"];
const PICTURES = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
export const MAX_FILE = 95 * 1024 * 1024; // GitHub refuses files over 100 MB
export const isPicture = (name) => PICTURES.has(extension(name));
export const slug = (s) =>
  String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const text = (v, max) => String(v ?? "").trim().slice(0, max);
const date = (v, label) => {
  const d = text(v, 10);
  if (d && (!DATE.test(d) || Number.isNaN(Date.parse(d)))) throw new UserError(`${label} is not a valid date.`);
  return d;
};

const TYPES = ["number", "text", "list", "choice", "color"];
const number = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
/** The parameters a design's page offers. They describe a form; they can't name a command. */
export function cleanParameters(list) {
  return (list ?? []).slice(0, 40).map((p) => {
    const key = text(p.key, 60), type = TYPES.includes(p.type) ? p.type : "text";
    if (!/^[A-Za-z_]\w*$/.test(key)) throw new UserError(`“${key}” can't be a parameter's name.`);
    const out = { key, label: text(p.label, 80) || key, type, help: text(p.help, 300), value: p.value };
    if (type === "number") Object.assign(out, { unit: /^(mm|cm|in|deg)$/.test(p.unit) ? p.unit : "", min: number(p.min), max: number(p.max), step: number(p.step) });
    if (["choice", "color"].includes(type)) out.options = (p.options ?? []).slice(0, 30).map((o) => ({ value: text(o.value, 60), label: text(o.label, 80), ...(/^#[0-9a-f]{6}$/i.test(o.color) && { color: o.color }) }));
    out.value = checkValues([out], { [key]: p.value })[key];
    return out;
  });
}
/** How a design is built: a SolidCraft model or a Python script, both already in the designs folder. */
export function cleanBuild(b) {
  if (!b) return null;
  const path = (v, end) => { const s = text(v, 300); if (!s.endsWith(end) || s.startsWith("/") || s.startsWith("-") || s.split("/").some((x) => !x || x.startsWith("."))) throw new UserError(`“${s}” is not a ${end} file in the designs folder.`); return s; };
  if (b.script) return { script: path(b.script, ".py") };
  const fits = Array.isArray(b.fits) && b.fits.length === 3 && b.fits.every((n) => number(n) > 0) ? b.fits.map(Number) : null;
  const plain = (v) => { const s = path(v, ".3mf"); if (s.includes("/")) throw new UserError("The output needs a plain file name."); return s; };
  const output = b.output ? plain(b.output) : ""; // no output: the model is not a print
  const angles = (t) => (Array.isArray(t) && t.length === 3 && t.every((n) => number(n) !== null) ? t.map(Number) : [0, 0, 0]);
  // What goes in the print file: the model's items by name, and the turn that puts each on its printing side.
  const parts = (b.parts ?? []).slice(0, 30).map((p) => ({ label: text(p.label, 80), items: (p.items ?? []).map((i) => text(i, 120)).filter(Boolean), turn: angles(p.turn), file: p.file ? plain(p.file) : output, note: text(p.note, 200) })).filter((p) => p.items.length);
  if (parts.length && !(fits && output)) throw new UserError("Laying parts out needs an output file and the printer's size.");
  if (parts.length && !parts.some((p) => p.file === output)) throw new UserError(`No part goes in ${output}.`);
  const cuts = (b.cuts ?? []).slice(0, 30).map((c) => ({ label: text(c.label, 80), body: text(c.body, 120) })).filter((c) => c.body);
  return { model: path(b.model, ".sc"), output, fits, parts, cuts, limits: (b.limits ?? []).map((l) => ({ key: text(l.key, 60), label: text(l.label, 80), min: number(l.min), max: number(l.max), below: text(l.below, 60), message: text(l.message, 300) })) };
}
/** Checks a form's values against its parameters. */
export function checkValues(parameters, input) {
  const out = {};
  for (const p of parameters) {
    const v = input?.[p.key];
    if (p.type === "number") {
      const n = number(v);
      if (n === null) throw new UserError(`${p.label} needs a number.`);
      if ((p.min !== null && n < p.min) || (p.max !== null && n > p.max)) throw new UserError(`${p.label} must be ${p.min !== null && p.max !== null ? `from ${p.min} to ${p.max}` : p.min !== null ? `${p.min} or more` : `${p.max} or less`}${p.unit ? ` ${p.unit}` : ""}.`);
      out[p.key] = n;
    } else if (p.type === "list") {
      out[p.key] = (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => text(x, 80)).filter(Boolean).slice(0, 200);
      if (!out[p.key].length) throw new UserError(`${p.label} is empty.`);
    } else if (p.type === "text") out[p.key] = text(v, 300);
    else {
      if (!p.options.some((o) => o.value === String(v))) throw new UserError(`Choose one of the options for ${p.label}.`);
      out[p.key] = String(v);
    }
  }
  return out;
}

/** Keeps only known fields, so a request can't write anything else into an entry. */
export function cleanFields(input) {
  const name = text(input.name, 120);
  if (!name) throw new UserError("Give the design a name.");
  const status = STATUSES.includes(input.status) ? input.status : "designed";
  const links = (input.links ?? []).map((l) => {
    const url = text(l.url, 2000);
    let u;
    try { u = new URL(url); } catch { throw new UserError(`“${url}” is not a web address. Start it with https://.`); }
    if (!["http:", "https:"].includes(u.protocol)) throw new UserError("Links must start with http:// or https://.");
    return { title: text(l.title, 120), url };
  });
  return {
    name,
    method: METHODS.filter((m) => (input.method ?? []).includes(m)),
    material: [...new Set((input.material ?? []).map((m) => text(m, 60)).filter(Boolean))],
    size: text(input.size, 300),
    status,
    completed: status === "completed" ? date(input.completed, "The completion date") : "",
    summary: text(input.summary, 2000),
    brief: text(input.brief, 12000),
    links,
    notes: (input.notes ?? []).map((n) => ({ date: date(n.date, "A note's date"), text: text(n.text, 5000) })).filter((n) => n.text),
    parameters: cleanParameters(input.parameters),
    build: cleanBuild(input.build),
    match: [...new Set((input.match ?? []).map((m) => text(m, 200)).filter(Boolean))],
  };
}

/** Puts a file's record into the entry and picks its stored name. Doesn't store the bytes. */
export function recordFile(entry, { name, size, source = "", modified = "" }) {
  if (size === 0) throw new UserError(`${name} is empty.`);
  if (size > MAX_FILE) throw new UserError(`${name} is over 95 MB, which is more than GitHub accepts.`);
  const kind = isPicture(name) ? "pictures" : "files";
  const list = entry[kind];
  const known = source ? list.find((f) => f.source === source) : null;
  const clean = String(name).split("/").pop().replace(/[^\p{L}\p{N} ._()+-]/gu, "_").replace(/^\.+/, "") || "file";
  let stored = known?.name ?? clean;
  if (!known) {
    const dot = clean.lastIndexOf("."), cut = dot > 0 ? dot : clean.length;
    for (let n = 2; list.some((f) => f.name.toLowerCase() === stored.toLowerCase()); n++) stored = `${clean.slice(0, cut)}-${n}${clean.slice(cut)}`;
  }
  const record = { name: stored, size, modified, source };
  if (known) Object.assign(known, record); else list.push(record);
  list.sort((a, b) => a.name.localeCompare(b.name));
  if (kind === "pictures" && !entry.picture) entry.picture = stored;
  return { kind, record };
}

/** The workshop page: titled notes that every session gets. Folder paths are kept as they were. */
export function editWorkshop(old, input) {
  if ((input.updated ?? "") !== (old.updated ?? "")) throw new UserError("The workshop page was changed somewhere else since you opened it. Reload the page, then make your change again.", 409);
  const sections = (input.sections ?? []).slice(0, 30).map((s) => ({ title: text(s.title, 120), text: text(s.text, 8000) })).filter((s) => s.title || s.text);
  if (sections.some((s) => !s.title)) throw new UserError("Give each section a title.");
  return { ...old, sections, updated: new Date().toISOString() };
}

/** Turns the commits of one design (newest first) into versions: the commits that changed its files. */
export function versions(commits) {
  const out = [];
  let before = { files: [] };
  for (const c of [...commits].reverse()) {
    if (!c.entry) { before = { files: [] }; continue; }
    const was = new Map(before.files.map((f) => [f.name, f])), now = new Set(c.entry.files.map((f) => f.name));
    const changes = [
      ...c.entry.files.filter((f) => !was.has(f.name)).map((f) => ({ name: f.name, change: "added" })),
      ...c.entry.files.filter((f) => { const w = was.get(f.name); return w && (w.size !== f.size || w.modified !== f.modified); }).map((f) => ({ name: f.name, change: "changed" })),
      ...before.files.filter((f) => !now.has(f.name)).map((f) => ({ name: f.name, change: "removed" }))];
    before = c.entry;
    const note = /^Version: ([\s\S]+)/.exec(c.message)?.[1].split(/\n\nCo-Authored-By:/)[0].trim();
    if (changes.length || note) out.push({ number: out.length + 1, oid: c.oid, date: c.date, note: note ?? "", changes, entry: c.entry });
  }
  return out.reverse();
}

const quote = (s) => /^[\w./~-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
/** The first message of a session that changes a design. The briefing itself comes from the command. */
export const request = (d, want, folders, version) =>
  `I want to change my design "${d.name}" from my design catalog.\n\nWhat I want: ${want.trim()}\n\nFirst run this for your briefing, and follow it:\nnode ${quote(`${folders.catalog}/catalog.mjs`)} brief ${d.id}${version ? ` --from ${version.oid.slice(0, 10)}` : ""}`;
/** Opens a draft in the Claude app on this Mac. The person reads it and sends it. */
export const claudeLink = (folder, prompt) => `claude://code/new?folder=${encodeURIComponent(folder)}&q=${encodeURIComponent(prompt)}`;

/** A new entry, under an id that is not taken. */
export function newEntry(input, wantedId, taken) {
  const fields = cleanFields(input);
  const base = slug(wantedId || fields.name) || "design";
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return { id, ...fields, picture: "", pictures: [], files: [] };
}

/** An entry with edits applied. Refuses edits made to an older version. */
export function editEntry(old, input) {
  if (input.updated && input.updated !== old.updated)
    throw new UserError("This design was changed somewhere else since you opened it. Reload the page, then make your change again.", 409);
  const picture = old.pictures.some((p) => p.name === input.picture) ? input.picture : old.picture;
  return { ...old, ...cleanFields({ ...input, brief: input.brief ?? old.brief, parameters: input.parameters ?? old.parameters, build: input.build ?? old.build }), picture };
}
