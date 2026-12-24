import { backend } from "./backend.js";
import { request, claudeLink, checkValues } from "./entry.js";
const $ = (s) => document.querySelector(s);
const main = $("#main"), dialog = $("#dialog");
const STATUS = { designed: "Designed", "in-progress": "In progress", completed: "Completed" };
const METHOD = { cnc: "CNC", "3d-print": "3D print" };
const KIND = { sc: "SolidCraft design", stl: "Mesh for printing", "3mf": "Print project", step: "CAD exchange", stp: "CAD exchange", dxf: "Cut drawing", nc: "G-code", gcode: "G-code", svg: "Drawing", py: "Script", pdf: "Document" };
const NOTHING = { designs: [], workshop: { sections: [] }, sync: {}, folder: {} };
const APP = { sc: "SolidCraft", step: "SolidCraft", stp: "SolidCraft", "3mf": "Bambu Studio", stl: "Bambu Studio" };
const kindOf = (name) => name.split(".").pop().toLowerCase();
let state = NOTHING;
const filter = { q: "", status: "", method: "", material: "" };
let shownPicture = null;

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e && !["list", "form"].includes(k)) e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const api = (method, path, body) => backend.api(method, path, body);
let toastTimer;
function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove("on"), 4500); }
const attempt = (work) => async (...a) => { try { await work(...a); } catch (e) { toast(e.message); } };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const showDate = (d) => d ? new Date(d.length === 10 ? d + "T12:00" : d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
const bytes = (n) => n < 1e3 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`;
/** A stored picture. It is fetched once it is close to being seen. */
const nearby = new IntersectionObserver((seen) => { for (const s of seen) if (s.isIntersecting) { nearby.unobserve(s.target); s.target.load(); } }, { rootMargin: "400px" });
function picture(d, name, alt = "", at) {
  const img = h("img", { alt });
  img.load = () => backend.picture(d, d.pictures.find((p) => p.name === name), at).then((url) => { img.src = url; }, () => { img.alt = "This picture could not be loaded"; });
  nearby.observe(img);
  return img;
}
/** Phone photos are large and may be HEIC, so they are stored as JPEG, 2400 pixels at most. */
async function forUpload(file) {
  const heic = /\.(heic|heif)$/i.test(file.name);
  if (!heic && !(/\.jpe?g$/i.test(file.name) && file.size > 1.5e6)) return { name: file.name, blob: file };
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const c = h("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
    if (blob) return { name: file.name.replace(/\.[^.]+$/, ".jpg"), blob };
  } catch {}
  if (heic) throw new Error(`This browser can't read ${file.name}. Add it as a JPEG instead.`);
  return { name: file.name, blob: file };
}
const methods = (d) => d.method.length ? d.method.map((m) => h("span", { className: `how ${m === "cnc" ? "cnc" : "print"}` }, METHOD[m])) : [h("span", { className: "none" }, "Method not recorded")];
const count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

async function load() { state = await api("GET", "state"); drawSync(); draw(); }
async function changed() { await load(); watchSync(); }

/* GitHub status */
function drawSync() {
  const s = state.sync, b = $("#sync");
  b.textContent = { checking: "Checking GitHub…", syncing: "Saving to GitHub…", synced: "Saved to GitHub", local: "Saved on this Mac only", error: "Not saved to GitHub" }[s.state] ?? "";
  b.className = "sync " + s.state;
  b.title = "Sync with GitHub now";
}
let watching = false;
async function watchSync() {
  if (watching) return;
  watching = true;
  try { do { await new Promise((r) => setTimeout(r, 900)); state.sync = await api("GET", "sync"); drawSync(); } while (["syncing", "checking"].includes(state.sync.state)); }
  catch {} finally { watching = false; }
}
$("#sync").onclick = attempt(async () => {
  state.sync = { state: "syncing" }; drawSync();
  const s = await api("POST", "sync"); await load();
  if (s.state === "synced") return toast(backend.onMac ? "This Mac and GitHub match." : "This is the latest version from GitHub.");
  open("GitHub", h("p", {}, s.state === "local" ? "Everything is saved on this Mac, but no GitHub repository is connected." : "Your changes are saved on this Mac but did not reach GitHub. Check your connection, then sync again."),
    s.detail && h("p", { className: "hint" }, s.detail), foot(h("button", { className: "btn", onclick: () => dialog.close() }, "Close")));
});

/* Browsing */
const terms = (d) => [d.name, d.summary, d.size, STATUS[d.status], ...d.material, ...d.method.map((m) => METHOD[m]), ...d.notes.map((n) => n.text), ...d.files.map((f) => f.name)].join(" ").toLowerCase();
function visible(skipStatus) {
  const words = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
  return state.designs.filter((d) =>
    (skipStatus || !filter.status || d.status === filter.status) &&
    (!filter.method || (filter.method === "both" ? d.method.length === 2 : filter.method === "none" ? !d.method.length : d.method.includes(filter.method))) &&
    (!filter.material || (filter.material === "-" ? !d.material.length : d.material.includes(filter.material))) &&
    words.every((w) => terms(d).includes(w)));
}
function card(d) {
  return h("a", { className: "card", href: `#/d/${d.id}` },
    h("div", { className: "stage" }, d.picture ? picture(d, d.picture) : "No picture yet"),
    h("div", { className: "info" }, h("h2", {}, d.name), h("p", { className: "size" }, [d.material.join(", "), d.size].filter(Boolean).join(" · "))),
    h("div", { className: "block" }, h("div", {}, methods(d)),
      h("div", { className: d.status === "completed" ? "completed" : "" }, STATUS[d.status], d.completed ? ` ${showDate(d.completed)}` : "")));
}
function drawGrid() {
  const within = visible(true), found = visible();
  $("#tabs").replaceChildren(...["", "completed", "in-progress", "designed"].map((s) =>
    h("button", { type: "button", "aria-pressed": String(filter.status === s), onclick: () => { filter.status = s; drawGrid(); } },
      s ? STATUS[s] : "All", h("span", { className: "count" }, String(s ? within.filter((d) => d.status === s).length : within.length)))));
  const narrowed = filter.q || filter.method || filter.material;
  $("#grid").replaceChildren(found.length ? h("div", { className: "grid" }, found.map(card)) : h("div", { className: "empty" },
    !state.designs.length ? [h("h2", {}, "No designs yet"), h("p", {}, backend.onMac ? "Scan your designs folder to fill the catalog, or add a design by hand." : "Add a design by hand, or scan your designs folder with the app on your Mac.")]
    : filter.status === "completed" && !narrowed ? [h("h2", {}, "Nothing marked as completed yet"), h("p", {}, "Open a design you have finished making and choose Mark as completed.")]
    : [h("h2", {}, "No designs match"), h("button", { className: "btn", onclick: () => { Object.assign(filter, { q: "", status: "", method: "", material: "" }); drawList(); } }, "Clear filters")]));
}
function select(label, key, options) {
  const s = h("select", { onchange: (e) => { filter[key] = e.target.value; drawGrid(); } }, options.map(([v, t]) => h("option", { value: v }, t)));
  s.value = filter[key];
  if (s.selectedIndex < 0) { filter[key] = ""; s.value = ""; }
  return h("label", {}, label, s);
}
function drawList() {
  document.title = "Design catalog";
  const materials = [...new Set(state.designs.flatMap((d) => d.material))].sort();
  main.replaceChildren(
    h("div", { className: "filters" },
      h("label", { className: "search" }, "Search", h("input", { type: "search", value: filter.q, placeholder: "Name, note or file", oninput: (e) => { filter.q = e.target.value; drawGrid(); } })),
      select("Method", "method", [["", "Any method"], ["cnc", "CNC"], ["3d-print", "3D print"], ["both", "CNC and 3D print"], ["none", "Not recorded"]]),
      select("Material", "material", [["", "Any material"], ...materials.map((m) => [m, m]), ["-", "Not recorded"]]),
      h("div", { className: "tabs", id: "tabs", role: "group", "aria-label": "Status" })),
    h("div", { id: "grid" }));
  drawGrid();
}

/* One design */
const download = attempt(async (d, f, at) => {
  toast(`Getting ${f.name}…`);
  const url = await backend.file(d, f, at);
  const a = h("a", { href: url, download: f.name }); document.body.append(a); a.click(); a.remove();
  toast(`${f.name} is downloading.`);
});
const openFile = (d, name, extra) => attempt(() => api("POST", `designs/${d.id}/open`, { name, ...extra }));
const fileRow = (d, f, at) => h("li", { className: "file" },
  h("div", { className: "name" }, h("a", { href: "#", onclick: (e) => { e.preventDefault(); download(d, f, at); } }, f.name),
    h("small", {}, [KIND[kindOf(f.name)], bytes(f.size), f.modified && showDate(f.modified)].filter(Boolean).join(" · "))),
  !backend.onMac && h("button", { className: "btn small", type: "button", "aria-label": `Download ${f.name}`, onclick: () => download(d, f, at) }, "Download"),
  backend.onMac && h("button", { className: "btn small", type: "button", "aria-label": `Open ${f.name}`, onclick: openFile(d, f.name, { at }) }, APP[kindOf(f.name)] ? `Open in ${APP[kindOf(f.name)]}` : "Open"),
  backend.onMac && h("button", { className: "btn small", type: "button", "aria-label": `Show ${f.name} in Finder`, onclick: openFile(d, f.name, { at, reveal: true }) }, "Show in Finder"));

/* Versions */
const whatChanged = (v) => v.note || (v.number === 1 ? "First version" : v.changes.map((c) => `${c.name} ${c.change}`).join(", "));
async function drawVersions(d, box) {
  let all;
  try { all = await api("GET", `designs/${d.id}/history`); } catch (e) { return box.replaceChildren(h("p", { className: "none" }, e.message)); }
  box.replaceChildren(all.length ? h("ul", { className: "list" }, all.map((v, i) => h("li", { className: "file" },
    h("div", { className: "name" }, whatChanged(v), h("small", {}, `Version ${v.number} · ${showDate(v.date)}${i ? "" : " · current"}`)),
    i > 0 && h("button", { className: "btn small", type: "button", "aria-label": `View version ${v.number}`, onclick: () => versionDialog(d, v) }, "View")))) : h("p", { className: "none" }, "No versions saved yet."));
}
function versionDialog(d, v) {
  const e = v.entry;
  open(`${d.name}, version ${v.number}`,
    h("p", { className: "hint" }, `${showDate(v.date)} · ${whatChanged(v)}`),
    e.picture && h("div", { className: "stage big" }, picture(e, e.picture, `Version ${v.number}`, v.oid)),
    [e.summary, e.size].filter(Boolean).map((t) => h("p", {}, t)),
    h("ul", { className: "list" }, e.files.map((f) => fileRow(e, f, v.oid))),
    foot(h("button", { className: "btn", type: "button", onclick: () => dialog.close() }, "Close"), h("button", { className: "btn primary", type: "button", onclick: () => changeDialog(d, v) }, "Change from this version")));
}

/* Changing a design in a Claude session */
const canOpenClaude = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2;
function changeDialog(d, v) {
  const here = canOpenClaude && state.folder.designs;
  const text = (f) => request(d, new FormData(f).get("want"), state.folder, v);
  form(v ? `Change ${d.name} from version ${v.number}` : `Change ${d.name}`, [
    h("label", {}, "What do you want to change?", h("textarea", { name: "want", rows: 5, required: true, maxLength: 6000, placeholder: "For example: print these names instead" }),
      h("span", { className: "hint" }, here ? "This opens a new Claude Code session in your designs folder, with a briefing on this design and your workshop. Read the message there, then send it." : "Claude needs your Mac for this. Your request is saved as a note on this design, and the next session's briefing includes it."))],
  async (values) => {
    if (here) { const a = h("a", { href: claudeLink(state.folder.designs, request(d, values.get("want"), state.folder, v)) }); document.body.append(a); a.click(); a.remove(); toast("Opening Claude. If nothing opens, use Copy message instead."); }
    else { await api("PUT", `designs/${d.id}`, { ...d, notes: [{ date: today(), text: `To change${v ? ` (starting from version ${v.number})` : ""}: ${values.get("want").trim()}` }, ...d.notes] }); await changed(); toast("Saved as a note for your next session."); }
  }, here ? "Open in Claude" : "Save request",
  here && h("button", { type: "button", className: "btn copy", onclick: attempt(async (e) => { const f = e.target.form; if (!f.reportValidity()) return; await navigator.clipboard.writeText(text(f)); toast("Copied. Paste it into a new session in your designs folder."); }) }, "Copy message"));
}

/* Workshop */
function drawWorkshop() {
  document.title = "Workshop · Design catalog";
  const w = state.workshop;
  main.replaceChildren(h("a", { className: "back", href: "#/" }, "All designs"), h("div", { className: "workshop" },
    h("div", { className: "head" }, h("h1", {}, "Workshop"), h("button", { className: "btn", onclick: () => workshopDialog(w) }, "Edit")),
    h("p", { className: "none" }, "Your machines, materials and house rules. Every Claude session gets this page, and adds to it when it learns something that applies to all your designs."),
    w.sections.map((s) => h("section", {}, h("h2", {}, s.title), h("p", { className: "summary" }, s.text))),
    !w.sections.length && h("p", { className: "none" }, "Nothing here yet. Add your machines with Edit.")));
}
function workshopDialog(w) {
  const list = rows("Sections", w.sections, (s) => h("div", { className: "row section" }, h("input", { "data-k": "title", value: s.title ?? "", placeholder: "Title", "aria-label": "Section title" }), h("textarea", { "data-k": "text", rows: 7, value: s.text ?? "", "aria-label": "Section text" })), "Add section");
  form("Edit workshop", [list.view], async () => { await api("PUT", "workshop", { updated: w.updated, sections: list.read() }); await changed(); toast("Changes saved."); }, "Save changes");
}

/* Parameters */
const drafts = new Map(); // what has been typed but not saved, by design
function field(p, value, set) {
  if (p.type === "color") return h("fieldset", {}, h("legend", {}, p.label), h("div", { className: "swatches" }, p.options.map((o) => h("label", { className: "swatch" },
    h("input", { type: "radio", name: p.key, value: o.value, checked: o.value === value, onchange: () => set(o.value) }), (() => { const c = h("span", { className: "chip" }); c.style.background = o.color ?? "transparent"; return c; })(), o.label))), p.help && h("span", { className: "hint" }, p.help));
  const on = { oninput: (e) => set(e.target.value) };
  const input = p.type === "list" ? h("textarea", { rows: Math.min(10, Math.max(4, [value].flat().length)), value: [value].flat().join("\n"), ...on })
    : p.type === "choice" ? h("select", { onchange: on.oninput }, p.options.map((o) => h("option", { value: o.value, selected: o.value === value }, o.label)))
    : p.type === "number" ? h("input", { type: "number", value, min: p.min, max: p.max, step: p.step ?? "any", ...on }) : h("input", { value, ...on });
  const range = p.type === "number" && p.min !== null && p.max !== null ? `${p.min} to ${p.max}${p.unit ? " " + p.unit : ""}` : "";
  return h("label", {}, p.label + (p.unit ? ` (${p.unit})` : ""), input, (p.help || range) && h("span", { className: "hint" }, [p.help, range].filter(Boolean).join(" ")));
}
function parameters(d) {
  const start = Object.fromEntries(d.parameters.map((p) => [p.key, p.value]));
  const values = { ...start, ...drafts.get(d.id) };
  const problem = h("p", { className: "problem", role: "alert", hidden: true });
  const go = h("button", { className: "btn primary" }, backend.onMac ? "Build" : "Save request");
  const same = (a, b) => String([a].flat().join("\n")).trim() === String([b].flat().join("\n")).trim();
  const f = h("form", { className: "params", noValidate: true, onsubmit: async (e) => {
    e.preventDefault(); problem.hidden = true; go.disabled = true;
    try {
      const v = checkValues(d.parameters, values);
      const changes = d.parameters.filter((p) => !same(v[p.key], p.value)).map((p) => `${p.label}: ${p.options?.find((o) => o.value === v[p.key])?.label ?? [v[p.key]].flat().join(", ")}${p.unit ? " " + p.unit : ""}`);
      if (!backend.onMac) {
        if (!changes.length) throw new Error("Change something first.");
        await api("PUT", `designs/${d.id}`, { ...d, notes: [{ date: today(), text: `To build with: ${changes.join("; ")}` }, ...d.notes] });
        drafts.delete(d.id); await changed(); return toast("Saved as a note. Build it from the app on your Mac.");
      }
      go.textContent = "Building…";
      builtDialog(d, await api("POST", `designs/${d.id}/build`, v), changes);
    } catch (err) { problem.textContent = err.message; problem.hidden = false; }
    finally { go.disabled = false; go.textContent = backend.onMac ? "Build" : "Save request"; }
  } }, d.parameters.map((p) => field(p, values[p.key], (x) => { values[p.key] = x; drafts.set(d.id, { ...values }); })), problem,
    h("div", { className: "actions" }, go, h("button", { type: "button", className: "btn", onclick: () => { drafts.delete(d.id); drawDetail(d); } }, "Reset")),
    h("p", { className: "hint" }, backend.onMac ? "Makes the files and checks them. Nothing is saved until you have seen the result." : "Building needs your Mac. The values are saved as a note on this design."));
  return h("section", {}, h("h2", {}, "Parameters"), f);
}
function builtDialog(d, b, changes) {
  const url = (n) => `/built/${encodeURIComponent(d.id)}/${encodeURIComponent(n)}?${b.key}`;
  const act = (name, reveal) => attempt(() => api("POST", `designs/${d.id}/build/open`, { name, reveal }));
  form(`${d.name}: new build`, [
    h("div", { className: "stage big" }, h("img", { src: url(b.picture), alt: "The new build" })),
    h("ul", { className: "checks" }, b.checks.map((c) => h("li", {}, c))),
    b.before.length > 0 && h("div", {}, h("strong", {}, "Before you print"), h("ul", { className: "before" }, b.before.map((c) => h("li", {}, c)))),
    h("ul", { className: "list" }, b.files.map((f) => h("li", { className: "file" }, h("div", { className: "name" }, f.name, h("small", {}, [KIND[kindOf(f.name)], bytes(f.size)].filter(Boolean).join(" · "))),
      h("button", { type: "button", className: "btn small", "aria-label": `Open ${f.name}`, onclick: act(f.name) }, APP[kindOf(f.name)] ? `Open in ${APP[kindOf(f.name)]}` : "Open"),
      h("button", { type: "button", className: "btn small", "aria-label": `Show ${f.name} in Finder`, onclick: act(f.name, true) }, "Show in Finder")))),
    h("label", {}, "Name this version", h("input", { name: "note", required: true, maxLength: 500, value: changes.join("; ").slice(0, 200) || "Rebuilt with the same values" }), h("span", { className: "hint" }, "Saving replaces this design's files in your designs folder. The files from before stay under Versions."))].filter(Boolean),
  async (v) => { await api("POST", `designs/${d.id}/build/save`, { key: b.key, note: v.get("note") }); drafts.delete(d.id); shownPicture = null; await changed(); toast("Saved as a new version."); }, "Save as a version");
}

function drawDetail(d) {
  document.title = `${d.name} · Design catalog`;
  const pic = d.pictures.some((p) => p.name === shownPicture) ? shownPicture : d.picture;
  const show = (v) => v || h("span", { className: "none" }, "Not recorded");
  const upload = (label) => { const i = h("input", { type: "file", multiple: true, hidden: true, onchange: attempt(async () => { for (const f of i.files) { toast(`Adding ${f.name}…`); const u = await forUpload(f); await api("POST", `designs/${d.id}/files?name=${encodeURIComponent(u.name)}`, u.blob); } await changed(); toast("Added to the catalog."); }) }); return h("span", {}, i, h("button", { className: "btn small", onclick: () => i.click() }, label)); };
  const past = h("div", {}, h("p", { className: "none" }, "Loading versions…"));
  drawVersions(d, past);
  main.replaceChildren(
    h("a", { className: "back", href: "#/" }, "All designs"),
    h("div", { className: "detail" },
      h("div", {},
        h("div", { className: "stage big" }, pic ? picture(d, pic, `${d.name}: ${pic}`) : "No picture yet"),
        d.pictures.length > 1 && h("div", { className: "thumbs" }, d.pictures.map((p) => h("button", { type: "button", "aria-label": `Show ${p.name}`, "aria-pressed": String(p.name === pic), onclick: () => { shownPicture = p.name; drawDetail(d); } }, picture(d, p.name)))),
        h("div", { className: "actions" }, upload("Add pictures or files"),
          pic && pic !== d.picture && h("button", { className: "btn small", onclick: attempt(async () => { await api("PUT", `designs/${d.id}`, { ...d, picture: pic }); await changed(); }) }, "Use as main picture")),
        d.parameters?.length > 0 && parameters(d)),
      h("div", {},
        h("h1", {}, d.name),
        d.summary && h("p", { className: "summary" }, d.summary),
        h("div", { className: "actions" },
          h("button", { className: "btn primary", onclick: () => changeDialog(d) }, "Change with Claude"),
          d.status !== "completed" && h("button", { className: "btn", onclick: () => completeDialog(d) }, "Mark as completed"),
          h("button", { className: "btn", onclick: () => editDialog(d) }, "Edit")),
        h("dl", { className: "titleblock" },
          h("div", {}, h("dt", {}, "Status"), h("dd", { className: d.status === "completed" ? "completed" : "" }, STATUS[d.status])),
          h("div", {}, h("dt", {}, "Completed on"), h("dd", {}, d.status === "completed" ? show(showDate(d.completed)) : h("span", { className: "none" }, "Not completed"))),
          h("div", {}, h("dt", {}, "Method"), h("dd", {}, d.method.length ? methods(d) : show(""))),
          h("div", {}, h("dt", {}, "Material"), h("dd", {}, show(d.material.join(", ")))),
          h("div", { className: "wide" }, h("dt", {}, "Size"), h("dd", {}, show(d.size)))),
        h("section", {}, h("h2", {}, "Design pages"),
          d.links.length ? h("ul", { className: "list" }, d.links.map((l) => h("li", {}, h("a", { href: l.url, target: "_blank", rel: "noopener noreferrer" }, l.title || l.url)))) : h("p", { className: "none" }, "No links yet. Add one with Edit.")),
        h("section", {}, h("div", { className: "head" }, h("h2", {}, "Notes"), h("button", { className: "btn small", onclick: () => noteDialog(d) }, "Add note")),
          d.notes.length ? h("ul", { className: "list" }, d.notes.map((n) => h("li", { className: "note" }, n.date && h("span", { className: "meta" }, showDate(n.date)), h("p", {}, n.text)))) : h("p", { className: "none" }, "No notes yet.")),
        h("section", {}, h("h2", {}, `Files (${d.files.length})`),
          d.files.length ? h("ul", { className: "list" }, d.files.map((f) => fileRow(d, f))) : h("p", { className: "none" }, "No files yet.")),
        h("section", {}, h("h2", {}, "Versions"), past),
        h("section", {}, h("h2", {}, "What a new session should know"), d.brief ? h("p", { className: "summary" }, d.brief) : h("p", { className: "none" }, "Nothing yet. Claude adds what it learns when you change this design, and you can write here with Edit.")))));
}

/* Dialogs */
const foot = (...b) => h("div", { className: "foot" }, ...b);
const cancel = () => h("button", { type: "button", className: "btn", onclick: () => dialog.close() }, "Cancel");
function open(title, ...content) { dialog.replaceChildren(h("div", { className: "dialog" }, h("h2", {}, title), ...content)); if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0; }
function form(title, fields, submit, label, ...extra) {
  const problem = h("p", { className: "problem", role: "alert", hidden: true });
  const go = h("button", { className: "btn primary" }, label);
  const f = h("form", { className: "dialog", onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; problem.hidden = true;
    try { await submit(new FormData(f)); dialog.close(); } catch (err) { problem.textContent = err.message; problem.hidden = false; problem.scrollIntoView({ block: "nearest" }); }
    go.disabled = false;
  } }, h("h2", {}, title), ...fields, problem, foot(...extra, cancel(), go));
  dialog.replaceChildren(f); if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0;
}
function completeDialog(d) {
  form(`Mark ${d.name} as completed`, [
    h("label", {}, "Completed on", h("input", { type: "date", name: "date", value: today() }), h("span", { className: "hint" }, "Clear the date if you don't remember it.")),
    h("label", {}, "How did it turn out?", h("textarea", { name: "note", rows: 3 }), h("span", { className: "hint" }, "Optional. Saved as a note."))],
  async (v) => {
    const note = v.get("note").trim();
    await api("PUT", `designs/${d.id}`, { ...d, status: "completed", completed: v.get("date"), notes: note ? [{ date: v.get("date"), text: note }, ...d.notes] : d.notes });
    await changed(); toast(`${d.name} is marked as completed.`);
  }, "Mark as completed");
}
function noteDialog(d) {
  form("Add note", [h("label", {}, "Date", h("input", { type: "date", name: "date", value: today() })), h("label", {}, "Note", h("textarea", { name: "text", rows: 5, required: true }))],
    async (v) => { await api("PUT", `designs/${d.id}`, { ...d, notes: [{ date: v.get("date"), text: v.get("text") }, ...d.notes] }); await changed(); }, "Add note");
}
function rows(label, items, make, addLabel) {
  const box = h("div", { style: "display:grid;gap:8px" });
  const put = (item) => { const r = make(item); r.append(h("button", { type: "button", className: "btn small", onclick: () => r.remove() }, "Remove")); box.append(r); return r; };
  items.forEach(put);
  const read = () => [...box.children].map((x) => Object.fromEntries([...x.querySelectorAll("[data-k]")].map((i) => [i.dataset.k, i.value.trim()])));
  return { read, view: h("fieldset", {}, h("legend", {}, label), box, h("div", {}, h("button", { type: "button", className: "btn small", onclick: () => put({}).querySelector("input,textarea").focus() }, addLabel))) };
}
function editDialog(d) {
  const e = d ?? { name: "", method: [], material: [], size: "", status: "designed", completed: "", summary: "", brief: "", links: [], notes: [], match: [] };
  const done = h("label", { hidden: e.status !== "completed" }, "Completed on", h("input", { type: "date", name: "completed", value: e.completed }));
  const status = h("select", { name: "status", onchange: () => { done.hidden = status.value !== "completed"; } }, Object.entries(STATUS).map(([v, t]) => h("option", { value: v }, t)));
  status.value = e.status;
  const links = rows("Design pages", e.links, (l) => h("div", { className: "row" }, h("input", { "data-k": "title", value: l.title ?? "", placeholder: "Title", "aria-label": "Link title" }), h("input", { "data-k": "url", type: "url", value: l.url ?? "", placeholder: "https://claude.ai/artifact/…", "aria-label": "Web address" })), "Add link");
  const notes = rows("Notes", e.notes, (n) => h("div", { className: "row note" }, h("input", { "data-k": "date", type: "date", value: n.date ?? today(), "aria-label": "Note date" }), h("textarea", { "data-k": "text", rows: 2, value: n.text ?? "", "aria-label": "Note" })), "Add note");
  const split = (s, by) => s.split(by).map((x) => x.trim()).filter(Boolean);
  form(d ? `Edit ${d.name}` : "Add design", [
    h("label", {}, "Name", h("input", { name: "name", value: e.name, required: true, maxLength: 120 })),
    h("fieldset", {}, h("legend", {}, "Method"), Object.entries(METHOD).map(([v, t]) => h("label", { className: "check" }, h("input", { type: "checkbox", name: "method", value: v, checked: e.method.includes(v) }), t))),
    h("div", { className: "pair" }, h("label", {}, "Material", h("input", { name: "material", value: e.material.join(", ") }), h("span", { className: "hint" }, "Separate several with commas.")), h("label", {}, "Size", h("input", { name: "size", value: e.size }))),
    h("div", { className: "pair" }, h("label", {}, "Status", status), done),
    h("label", {}, "Description", h("textarea", { name: "summary", rows: 3, value: e.summary })),
    h("label", {}, "What a new session should know", h("textarea", { name: "brief", rows: 6, value: e.brief ?? "" }), h("span", { className: "hint" }, "How this design is built and what worked. Claude keeps this up to date too.")),
    links.view, notes.view,
    h("label", {}, "Files that belong to this design", h("textarea", { name: "match", rows: 2, value: e.match.join("\n") }), h("span", { className: "hint" }, "One per line, as named in the designs folder. * stands for anything, as in cable-tags/*. Scan folder uses this to find new versions."))],
  async (v) => {
    const body = { name: v.get("name"), method: v.getAll("method"), material: split(v.get("material"), ","), size: v.get("size"), status: v.get("status"), completed: v.get("completed"), summary: v.get("summary"), brief: v.get("brief"), links: links.read().filter((l) => l.url || l.title), notes: notes.read().filter((n) => n.text), match: split(v.get("match"), "\n"), picture: e.picture, updated: e.updated };
    const saved = d ? await api("PUT", `designs/${d.id}`, body) : await api("POST", "designs", body);
    if (!d) location.hash = `#/d/${saved.id}`;
    await changed(); toast(d ? "Changes saved." : `${saved.name} is in the catalog.`);
  }, d ? "Save changes" : "Add design",
  d && h("button", { type: "button", className: "btn danger", onclick: () => removeDialog(d) }, "Remove from catalog"));
}
function removeDialog(d) {
  form(`Remove ${d.name}?`, [h("p", {}, "This removes the entry and the catalog's copies of its files. Your designs folder is not touched, and earlier versions stay in the GitHub history.")],
    async () => { await api("DELETE", `designs/${d.id}`); location.hash = "#/"; await changed(); toast(`${d.name} was removed.`); }, "Remove from catalog");
}
$("#add").onclick = () => editDialog(null);
$("#scan").onclick = attempt(async () => {
  const b = $("#scan"); b.disabled = true;
  try {
    const found = await api("POST", "scan");
    if (!found.fresh.length && !found.updates.length) return open("Scan folder", h("p", {}, "The catalog already has everything in your designs folder."), h("p", { className: "hint" }, state.folder.path), foot(h("button", { className: "btn", onclick: () => dialog.close() }, "Close")));
    const pick = (name, g, detail) => h("label", { className: "check" }, h("input", { type: "checkbox", name, value: g.id, checked: true }), h("span", {}, h("strong", {}, g.name), h("span", { className: "hint", style: "display:block;overflow-wrap:anywhere" }, detail)));
    form("Found in your designs folder", [
      found.fresh.length > 0 && h("fieldset", {}, h("legend", {}, "New designs"), found.fresh.map((g) => pick("add", g, `${count(g.files.length, "file")}: ${g.files.map((f) => f.rel).join(", ")}`))),
      found.updates.length > 0 && h("fieldset", {}, h("legend", {}, "New or changed files"), found.updates.map((g) => pick("update", g, g.files.map((f) => `${f.rel} (${f.change})`).join(", ")))),
      h("p", { className: "hint" }, "Files are copied into the catalog and saved to GitHub. The originals stay as they are.")].filter(Boolean),
    async (v) => {
      const r = await api("POST", "scan/apply", { add: v.getAll("add"), update: v.getAll("update") });
      await changed(); toast(r.left.length ? `Updated ${count(r.touched.length, "design")}. Left out: ${r.left.join("; ")}.` : `Updated ${count(r.touched.length, "design")}.`);
    }, "Add to catalog");
  } finally { b.disabled = false; }
});

function draw() {
  if (location.hash === "#/workshop") return drawWorkshop();
  const id = location.hash.match(/^#\/d\/(.+)$/)?.[1];
  const d = id && state.designs.find((x) => x.id === id);
  if (d) return drawDetail(d);
  if (id) return main.replaceChildren(h("div", { className: "empty" }, h("h2", {}, "This design is not in the catalog"), h("a", { href: "#/" }, "All designs")));
  drawList();
}
addEventListener("hashchange", () => { shownPicture = null; if ($("#add").hidden) return; draw(); scrollTo(0, 0); });
// Coming back from Claude or another app: show what was saved meanwhile.
addEventListener("focus", async () => {
  if (dialog.open || $("#add").hidden) return;
  try { const next = await api("GET", "state"); const same = JSON.stringify([next.designs, next.workshop]) === JSON.stringify([state.designs, state.workshop]); if (same || dialog.open) return; state = next; drawSync(); draw(); } catch {}
});
async function start() {
  const ready = await backend.ready();
  $("#scan").hidden = !backend.onMac;
  $("#add").hidden = !ready;
  $("#sync").hidden = !ready;
  $("#workshop").hidden = !ready;
  $("#signout").hidden = backend.onMac || !ready;
  if (!ready) return signIn();
  try { await load(); watchSync(); }
  catch (e) { if (e.signIn) { backend.signOut(); return start().then(() => toast(e.message)); } main.replaceChildren(h("div", { className: "empty" }, h("h2", {}, "The catalog could not be loaded"), h("p", {}, e.message), h("button", { className: "btn", onclick: start }, "Try again"))); }
}
$("#signout").onclick = () => { backend.signOut(); state = NOTHING; start(); };
function signIn() {
  const problem = h("p", { className: "problem", role: "alert", hidden: true });
  const go = h("button", { className: "btn primary" }, "Sign in");
  const f = h("form", { className: "signin", onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; problem.hidden = true;
    const v = new FormData(f);
    try { await backend.signIn(v.get("repo").trim(), v.get("token").trim()); await start(); }
    catch (err) { problem.textContent = err.message; problem.hidden = false; }
    go.disabled = false;
  } },
    h("h1", {}, "Sign in with a GitHub token"),
    h("p", {}, "The token lets this page read and save your private catalog. It is kept only in this browser and sent only to GitHub."),
    h("label", {}, "Catalog repository", h("input", { name: "repo", value: backend.defaultRepo, required: true, autocomplete: "username", autocapitalize: "off", spellcheck: false })),
    h("label", {}, "Token", h("input", { name: "token", type: "password", required: true, autocomplete: "current-password" })),
    problem, h("div", {}, go),
    h("h2", {}, "Get a token"),
    h("ol", {}, h("li", {}, h("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener noreferrer" }, "Create a fine-grained token on GitHub"), "."),
      h("li", {}, "Under Repository access, choose Only select repositories and pick your catalog repository."),
      h("li", {}, "Under Permissions, add Contents and set it to Read and write."),
      h("li", {}, "Choose Generate token, copy it and paste it here.")));
  main.replaceChildren(f);
}
start();
