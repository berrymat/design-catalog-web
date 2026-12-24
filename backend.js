// Reads and saves the private catalog repository directly, with the token kept in this browser.
import { UserError, slug, newEntry, editEntry, editWorkshop, versions, recordFile } from "./entry.js";

// On localhost, a test server stands in for GitHub.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const API = LOCAL ? `${location.origin}/github` : "https://api.github.com";
const KEY = "design-catalog", PICTURES = "design-catalog-pictures";
const MAX_UPLOAD = 20e6;
const saved = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
let sync = { state: "checking", detail: "" };

const problem = (message, signIn) => Object.assign(new UserError(message), { signIn });
async function call(path, init = {}, login = saved()) {
  let r;
  try { r = await fetch(API + path, { ...init, headers: { authorization: `Bearer ${login.token}`, "x-github-api-version": "2022-11-28", ...init.headers } }); }
  catch { throw problem("GitHub could not be reached. Check your connection and try again."); }
  if (r.status === 401) throw problem("GitHub no longer accepts this token. It may have expired. Create a new one and sign in again.", true);
  if (r.status === 429 || (r.status === 403 && r.headers.get("x-ratelimit-remaining") === "0")) throw problem("GitHub is limiting requests right now. Try again in a few minutes.");
  return r;
}
async function graphql(query, variables, login) {
  const r = await call("/graphql", { method: "POST", body: JSON.stringify({ query, variables }) }, login);
  const body = await r.json().catch(() => ({}));
  const e = body.errors?.[0];
  if (e?.type === "STALE_DATA" || /expected branch to point to|is at [0-9a-f]{40} but expected/i.test(e?.message ?? "")) throw Object.assign(new Error("stale"), { stale: true });
  if (e?.type === "NOT_FOUND") throw problem("This token can't see that repository. Check the repository's name and the token's repository access.");
  if (e?.type === "FORBIDDEN" || r.status === 403 || /not accessible by personal access token/i.test(e?.message ?? "")) throw problem("This token can read the catalog but not save to it. It needs Contents set to Read and write.");
  if (e || !r.ok) throw problem(`GitHub refused the request: ${e?.message ?? r.status}`);
  return body.data;
}
const where = (login) => { const [owner, name] = login.repo.split("/"); return { owner, name }; };
const branch = (login) => login.branch ?? "main";

let replaced = null; // the commit our last save replaced
/** Every entry and the commit they belong to. GitHub can answer with the old copy just after a save, so that one is asked for again. */
async function read(login = saved()) {
  for (let i = 0; ; i++) {
    const all = await readOnce(login);
    if (all.head !== replaced || i >= 8) return all;
    await new Promise((r) => setTimeout(r, 500));
  }
}
async function readOnce(login) {
  const { repository: r } = await graphql(`query($owner: String!, $name: String!, $ref: String!, $path: String!, $workshop: String!) {
    repository(owner: $owner, name: $name) {
      ref(qualifiedName: $ref) { target { oid } }
      workshop: object(expression: $workshop) { ... on Blob { text } }
      object(expression: $path) { ... on Tree { entries { name object { ... on Tree { entries { name object { ... on Blob { text } } } } } } } }
    } }`, { ...where(login), ref: `refs/heads/${branch(login)}`, path: `${branch(login)}:designs`, workshop: `${branch(login)}:workshop.json` }, login);
  if (!r) throw problem("This token can't see that repository. Check the repository's name and the token's repository access.");
  if (!r.ref) throw problem("That repository has no catalog in it yet.");
  const designs = [];
  for (const d of r.object?.entries ?? []) {
    const text = d.object?.entries?.find((e) => e.name === "entry.json")?.object?.text;
    if (text) try { designs.push(JSON.parse(text)); } catch { console.error(`Skipped ${d.name}: its entry is not readable`); }
  }
  const workshop = r.workshop?.text ? JSON.parse(r.workshop.text) : { sections: [], updated: "" };
  return { head: r.ref.target.oid, workshop, designs: designs.sort((a, b) => a.name.localeCompare(b.name)) };
}

async function base64(blob) {
  const url = await new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(problem("The file could not be read.")); r.readAsDataURL(blob); });
  return url.slice(url.indexOf(",") + 1);
}

/** Makes one change as one commit. If something else was saved first, it starts again from that. */
async function commit(change) {
  const login = saved();
  sync = { state: "syncing", detail: "" };
  try {
    for (let attempt = 0; ; attempt++) {
      const { head, designs, workshop } = await read(login);
      const { message, entry, additions = [], deletions = [], result } = await change(designs, login, workshop);
      if (entry) {
        entry.updated = new Date().toISOString();
        additions.push({ path: `designs/${entry.id}/entry.json`, contents: await base64(new Blob([JSON.stringify(entry, null, 2) + "\n"])) });
      }
      try {
        await graphql(`mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`,
          { input: { branch: { repositoryNameWithOwner: login.repo, branchName: branch(login) }, expectedHeadOid: head, message: { headline: message }, fileChanges: { additions, deletions } } }, login);
        replaced = head;
        sync = { state: "synced", detail: "" };
        return result ?? entry;
      } catch (e) { if (!e.stale || attempt >= 3) throw e.stale ? problem("The catalog keeps changing somewhere else. Try again in a moment.") : e; }
    }
  } catch (e) { sync = { state: "synced", detail: "" }; throw e; } // nothing was changed, on GitHub or here
}
const find = (designs, id) => designs.find((d) => d.id === id) ?? (() => { throw new UserError("This design is no longer in the catalog."); })();

/** The paths really stored for a design, including any its entry doesn't list. */
async function paths(login, id) {
  const { repository: r } = await graphql(`query($owner: String!, $name: String!, $path: String!) { repository(owner: $owner, name: $name) { object(expression: $path) { ... on Tree { entries { name type object { ... on Tree { entries { name } } } } } } } }`,
    { ...where(login), path: `${branch(login)}:designs/${id}` }, login);
  return (r.object?.entries ?? []).flatMap((e) => e.type === "tree" ? e.object.entries.map((f) => `designs/${id}/${e.name}/${f.name}`) : `designs/${id}/${e.name}`);
}

/** The versions of a design, from the commits that touched it. */
async function history(id) {
  const login = saved(), commits = [];
  for (let after = null; ;) {
    const { repository: r } = await graphql(`query($owner: String!, $name: String!, $ref: String!, $dir: String!, $file: String!, $after: String) {
      repository(owner: $owner, name: $name) { ref(qualifiedName: $ref) { target { ... on Commit { history(first: 50, path: $dir, after: $after) {
        pageInfo { hasNextPage endCursor } nodes { oid message committedDate file(path: $file) { object { ... on Blob { text } } } } } } } } } }`,
      { ...where(login), ref: `refs/heads/${branch(login)}`, dir: `designs/${id}`, file: `designs/${id}/entry.json`, after }, login);
    const page = r.ref.target.history;
    for (const c of page.nodes) { let entry = null; try { entry = JSON.parse(c.file.object.text); } catch {} commits.push({ oid: c.oid, date: c.committedDate, message: c.message, entry }); }
    if (!page.pageInfo.hasNextPage) return versions(commits);
    after = page.pageInfo.endCursor;
  }
}

async function bytes(d, kind, f, at) {
  const login = saved();
  const path = ["designs", d.id, kind, f.name].map(encodeURIComponent).join("/");
  const r = await call(`/repos/${login.repo}/contents/${path}?ref=${encodeURIComponent(at ?? branch(login))}`, { headers: { accept: "application/vnd.github.raw+json" } });
  if (!r.ok) throw problem(`${f.name} could not be loaded from GitHub.`);
  return r.blob();
}

const TYPE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const shown = new Map(); // object URLs for pictures already loaded
export const backend = {
  onMac: false,
  defaultRepo: LOCAL ? "" : `${location.hostname.split(".")[0]}/design-catalog`,
  ready: async () => Boolean(saved()?.token),
  async signIn(repo, token) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw problem("Write the repository as owner/name.");
    const login = { repo, token };
    await read(login);
    localStorage.setItem(KEY, JSON.stringify(login));
  },
  signOut() {
    localStorage.removeItem(KEY);
    for (const url of shown.values()) url.then(URL.revokeObjectURL, () => {});
    shown.clear();
    globalThis.caches?.delete(PICTURES).catch(() => {});
  },
  picture(d, p, at) {
    // The size and date are in the key, so a replaced picture is fetched again.
    const key = `${location.origin}/picture/${encodeURIComponent(d.id)}/${encodeURIComponent(p.name)}?${p.size}-${encodeURIComponent(p.modified)}`;
    if (!shown.has(key)) {
      const url = (async () => {
        const cache = await globalThis.caches?.open(PICTURES).catch(() => null);
        const hit = await cache?.match(key);
        const blob = hit ? await hit.blob() : await bytes(d, "pictures", p, at);
        if (!hit) cache?.put(key, new Response(blob)).catch(() => {});
        return URL.createObjectURL(new Blob([blob], { type: TYPE[p.name.split(".").pop().toLowerCase()] ?? "image/png" }));
      })();
      url.catch(() => shown.delete(key));
      shown.set(key, url);
    }
    return shown.get(key);
  },
  async file(d, f, at) {
    const url = URL.createObjectURL(new Blob([await bytes(d, "files", f, at)], { type: "application/octet-stream" }));
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return url;
  },
  async api(method, path, body) {
    const [route, query] = path.split("?");
    const [what, id, sub] = route.split("/");
    if (what === "sync") { if (method === "POST") { await read(); sync = { state: "synced", detail: "" }; } return sync; }
    if (what === "state") { const { designs, workshop } = await read(); sync = { state: "synced", detail: "" }; return { designs, workshop, sync, folder: workshop.folders ?? {} }; }
    if (what === "workshop") return commit(async (all, login, old) => {
      const next = editWorkshop(old, body);
      return { additions: [{ path: "workshop.json", contents: await base64(new Blob([JSON.stringify(next, null, 2) + "\n"])) }], message: "Catalog: update the workshop page", result: next };
    });
    if (what !== "designs" || (id && slug(id) !== id)) throw new UserError("Not found.");
    if (method === "GET" && sub === "history") return history(id);
    if (method === "POST" && !id) return commit((all) => { const entry = newEntry(body, "", (x) => all.some((d) => d.id === x)); return { entry, message: `Catalog: add ${entry.name}` }; });
    if (method === "PUT") return commit((all) => { const entry = editEntry(find(all, id), body); return { entry, message: `Catalog: update ${entry.name}` }; });
    if (method === "DELETE") return commit(async (all, login) => ({ message: `Catalog: remove ${find(all, id).name}`, deletions: (await paths(login, id)).map((p) => ({ path: p })), result: {} }));
    if (method === "POST" && sub === "files") {
      const name = new URLSearchParams(query).get("name") || "file";
      if (body.size > MAX_UPLOAD) throw new UserError(`${name} is over 20 MB. Add files that large with the app on your Mac.`);
      const contents = await base64(body);
      return commit((all) => {
        const entry = find(all, id);
        const { kind, record } = recordFile(entry, { name, size: body.size, modified: new Date().toISOString() });
        return { entry, additions: [{ path: `designs/${id}/${kind}/${record.name}`, contents }], message: `Catalog: add ${record.name} to ${entry.name}` };
      });
    }
    throw new UserError("Not found.");
  },
};
