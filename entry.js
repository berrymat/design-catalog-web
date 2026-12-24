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
  return { ...old, ...cleanFields({ ...input, brief: input.brief ?? old.brief }), picture };
}
