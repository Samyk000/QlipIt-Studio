/* Offline UI regressions. Run with node tests/test_homepage.js; no server or user data is used. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../web/index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const boot = [...script.matchAll(/\n\s*\(async \(\) => \{/g)].pop()?.index ?? -1;
assert.ok(boot > 0, "the network bootstrap must be excluded from offline tests");

function page(width = 1440, savedMini = "1") {
  const listeners = new Map(), nodes = new Map(), stored = new Map([["mini", savedMini]]);
  const document = {
    hidden: false,
    querySelector: selector => nodes.get(selector) || null,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => {
      const key = "document:" + name;
      listeners.set(key, [...(listeners.get(key) || []), fn]);
    },
  };
  function node(dataset = {}) {
    const classes = new Set();
    const el = {
      dataset, tagName: "BUTTON", hidden: true, innerHTML: "", style: {},
      classList: {
        contains: name => classes.has(name),
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        toggle: (name, force) => {
          const on = force ?? !classes.has(name);
          if (on) classes.add(name); else classes.delete(name);
          return on;
        },
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      setAttribute: () => {},
      contains: other => {
        for (let current = other; current; current = current.parentElement) if (current === el) return true;
        return false;
      },
      closest: selector => {
        for (let current = el; current; current = current.parentElement) {
          if (selector === "[data-act]" && current.dataset.act) return current;
          if (selector === ".ai-warning" && current.classList.contains("ai-warning")) return current;
        }
        return null;
      },
      scrollTo: () => {},
      focus: () => { document.activeElement = el; },
    };
    return el;
  }
  for (const id of ["app", "main", "clipdlg", "file", "bellpop", "bellBtn", "bellDot",
                    "nav", "foot", "topbarAiPill", "tpic", "utabs", "title", "subtitle", "actions",
                    "view", "ov", "ov-hero", "ov-dash", "ov-recent", "usage", "jobs", "sform", "selbar", "vbanner"]) nodes.set("#" + id, node());
  nodes.set(".topbar", node());
  const window = {addEventListener: (name, fn) => {
    const key = "window:" + name;
    listeners.set(key, [...(listeners.get(key) || []), fn]);
  }};
  const context = vm.createContext({
    document, window, innerWidth: width,
    addEventListener: window.addEventListener,
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, String(value)),
    },
    requestAnimationFrame: fn => fn(), setTimeout: () => 1, clearTimeout: () => {},
    fetch: () => { throw new Error("Unexpected API call in an offline test"); },
    location: {pathname: "/app", hostname: "127.0.0.1"},
  });
  context.history = {pushState: (_, __, url) => { context.location.pathname = url; },
                     replaceState: (_, __, url) => { context.location.pathname = url; }};
  // Execute the actual page, including startup preferences, but not its API bootstrap.
  vm.runInContext(script.slice(0, boot), context);
  return {
    context, nodes, stored, node,
    state: vm.runInContext("S", context),
    run: code => vm.runInContext(code, context),
    dispatch: (name, event) => Promise.all((listeners.get(name) || []).map(fn => fn(event))),
  };
}

const quota = "Gemini says the key has hit its limit or has no credit left. Check the account with Gemini, or try again later.";
const unavailable = 'Gemini does not know the model "gemini-old". Find models & pick another <model>.';
function warningPage(problem = quota) {
  const p = page();
  Object.assign(p.state.status, {
    accounts: false, user: {is_admin: true, role: "admin", verified: true},
    ai: {ready: true, provider: "Gemini", model: "gemini-old", problem, today_calls: 0, today_tokens: 0},
  });
  p.run("drawShell()");
  return p;
}
const banner = p => p.nodes.get("#vbanner").innerHTML;
const hasAIWarning = p => banner(p).includes('class="vb ai-warning"');
async function dismiss(p) {
  assert.ok(hasAIWarning(p), "an AI warning must be present before dismissal");
  const button = p.node({act: "dismissai"}), warning = p.node();
  warning.classList.add("ai-warning");
  if (hasAIWarning(p)) { warning.parentElement = p.nodes.get("#vbanner"); button.parentElement = warning; }
  await p.dispatch("document:click", {target: button});
}

let failures = 0, checks = 0;
async function check(name, test) {
  checks++;
  try { await test(); console.log("PASS " + name); }
  catch (error) { failures++; console.error("FAIL " + name + ": " + error.message); }
}

(async () => {
  await check("all inline JavaScript parses", () => { new vm.Script(script); });
  for (const saved of ["1", "0", "true", ""]) {
    await check(`desktop ignores the old mini preference (${JSON.stringify(saved)})`, () => {
      const p = page(1440, saved);
      assert.equal(p.nodes.get("#app").classList.contains("mini"), false);
      assert.equal(p.stored.get("mini"), saved, "the old preference is not rewritten");
    });
  }
  await check("crossing from the mobile breakpoint to desktop expands the sidebar", async () => {
    const p = page(900);
    assert.equal(p.nodes.get("#app").classList.contains("mini"), true);
    p.context.innerWidth = 901;
    await p.dispatch("window:resize");
    assert.equal(p.nodes.get("#app").classList.contains("mini"), false);
    assert.equal(p.stored.get("mini"), "1");
  });
  await check("desktop cannot be collapsed through a stale action", async () => {
    const p = page(1440, "");
    await p.dispatch("document:click", {target: p.node({act: "collapse"})});
    assert.equal(p.nodes.get("#app").classList.contains("mini"), false);
    assert.equal(p.stored.get("mini"), "");
  });
  await check("the mobile navigation drawer still opens and closes", async () => {
    const p = page(390);
    const event = {target: p.node({act: "menu"})};
    await p.dispatch("document:click", event);
    assert.equal(p.nodes.get("#app").classList.contains("open"), true);
    await p.dispatch("document:click", event);
    assert.equal(p.nodes.get("#app").classList.contains("open"), false);
  });
  await check("Homepage renders composer and Recent clips without old dashboard widgets", () => {
    const p = page();
    p.state.creators = [{id: "creator-1", name: "Example"}];
    p.state.jobs = [{
      id: "job-1", creator: "creator-1", created: 1000,
      clips: [
        {id: "clip-1", status: "done", file: "clip1.mp4", made_at: 1010, hook: "First Clip", title: "Clip 1"},
        {id: "clip-2", status: "done", file: "clip2.mp4", made_at: 1020, hook: "Second Clip", title: "Clip 2"},
      ]
    }];
    const hero = p.nodes.get("#ov-hero");
    hero.innerHTML = "existing composer";
    p.run("drawOverview()");
    const recent = (p.nodes.get("#ov-recent") || p.nodes.get("#ov-dash")).innerHTML;
    assert.equal(recent.includes('class="metrics-strip"'), false, "Homepage has no summary strip");
    for (const text of ["Clip activity", "Creators Fleet", "AI INTELLIGENCE", "NEURAL SPEECH ENGINE", "Next steps"])
      assert.equal(recent.includes(text), false, text + " is removed from Homepage");
    assert.ok(recent.includes("Recent"), "Recent heading is rendered");
    assert.ok(recent.includes("Second Clip"), "Clips are rendered");
    assert.ok(recent.indexOf("Second Clip") < recent.indexOf("First Clip"), "Newest clip appears first");
    assert.ok(recent.includes('data-v="library"'), "View all links to All videos");
    assert.equal(recent.includes('class="clip-tags"'), false, "clip cards have no cluttered tags");
    p.run("drawShell()");
    assert.equal(p.nodes.get("#nav").innerHTML.includes('data-v="settings"'), false, "Settings moved out of top nav");
    assert.ok(p.nodes.get("#foot").innerHTML.includes('data-v="settings"'), "Settings placed at bottom of sidebar");
    assert.equal(hero.innerHTML, "existing composer");
  });
  await check("Usage renders Soft Bento KPI cards and interactive chart", () => {
    const p = page();
    p.state.usage = {ready: true, today_calls: 3, today_tokens: 1200, calls_total: 8, tokens_total: 2500,
                     daily: [{day: "2026-11-19", tokens: 1200, calls: 3}]};
    p.run("drawUsage()");
    const usage = p.nodes.get("#usage").innerHTML;
    assert.match(usage, /class="metrics-strip usage-kpis"/);
    assert.ok(usage.includes('class="kpi-card"'), "Usage uses Soft Bento KPI cards");
    for (const text of ["Calls today", "Tokens today", "Calls total", "Tokens total"])
      assert.ok(usage.includes(text), text + " stays on Usage");
  });
  await check("sidebar keeps the compact updated app icon with QlipIt Studio badge", () => {
    const brand = html.match(/<a href="\/" class="brand-link"[\s\S]*?<\/a>/)[0];
    assert.ok(brand.includes('class="brand-icon"'), "app icon stays on sidebar");
    assert.ok(brand.includes('/public/AppIcon.png'), "uses updated AppIcon.png");
    assert.ok(brand.includes('class="brand-name">QlipIt</span>'), "brand wordmark QlipIt renders");
    assert.ok(brand.includes('class="brand-badge">Studio</span>'), "Studio badge renders");
    assert.match(html, /\.brand-icon\s*\{[^}]*width:\s*36px;\s*height:\s*36px;/);
  });
  await check("Home uses compact empty state and All videos keeps brand empty state", () => {
    const p = page();
    p.state.creators = [];
    p.state.jobs = [];
    p.run("drawOverview()");
    const homeHtml = (p.nodes.get("#ov-recent") || p.nodes.get("#ov-dash")).innerHTML;
    assert.ok(homeHtml.includes('class="ov-empty"'), "Home uses compact ov-empty state");
    assert.equal(homeHtml.includes("brand-empty"), false, "Home does not use the giant brand logo");
    assert.ok(homeHtml.includes("No clips yet"), "Home indicates no clips");
    assert.ok(homeHtml.includes("Add your first creator"), "Prompts to add creator when empty");
    p.state.view = "library";
    p.run("drawJobs()");
    assert.ok(p.nodes.get("#jobs").innerHTML.includes('class="empty brand-empty"'), "All videos logo is sized for its empty state");
    assert.match(html, /\.empty\.brand-empty img\s*\{\s*width:\s*80px;\s*height:\s*80px;\s*object-fit:\s*contain/);
    p.state.view = "c:example";
    p.run("drawJobs()");
    assert.equal(p.nodes.get("#jobs").innerHTML.includes("brand-empty"), false, "creator empty states are not restyled");
  });
  await check("Settings renders single-column layout without duplicate title or side nav", async () => {
    const p = page();
    p.state.status = {
      accounts: true,
      user: {is_admin: true, email: "user@example.com", name: "User", verified: true, has_password: true},
    };
    p.state.ai = {ready: true, provider: "gemini", label: "Gemini", models: ["gemini-2.5-flash"], providers: [{id: "gemini", label: "Gemini"}]};
    p.state.stor = {path: "C:\\QlipIt", total_gb: 500, free_gb: 42, used_gb: 12, drive: "C:"};
    await p.run("drawSettings()");
    const settingsHtml = p.nodes.get("#sform").innerHTML;
    assert.equal(settingsHtml.includes('class="set-nav"'), false, "no side navigation rail");
    assert.equal(settingsHtml.includes("Configure AI models, local storage, and your account preferences."), false, "no duplicate subtitle");
    assert.ok(settingsHtml.includes('id="set-ai"'), "AI section rendered");
    assert.ok(settingsHtml.includes('id="set-account"'), "Account section rendered");
    assert.ok(settingsHtml.includes('id="set-storage"'), "Storage section rendered");
    assert.ok(settingsHtml.includes('id="set-danger"'), "Danger Zone rendered");
    assert.ok(settingsHtml.includes('data-t="charcoal"') && settingsHtml.includes("Pitch Charcoal"), "Pitch Charcoal 3rd theme option rendered");
    assert.ok(settingsHtml.includes('data-act="aitest"') && settingsHtml.includes('>Save</button>'), "Settings separates Test connection and Save buttons");
    assert.ok(settingsHtml.includes('data-act="aiguide"'), "Local AI guide icon/link rendered");
    assert.ok(html.includes("qwen3.5:4b") && html.includes("granite4:3b") && html.includes("qwen3.5:2b") && html.includes("Live Streams require Cloud AI"), "Local AI guide lists recommended models, setup steps, and live stream notice");
    assert.equal(p.run('cleanToastText(\'HTTP 400 {"error":{"message":"bad model"}}\')'), "bad model", "Toast unwraps raw JSON provider error");
    const procJob = {id: "jproc", status: "running", progress_detail: {phase: "Finding the best moments"}, blocks: 2, done_blocks: 1, word_count: 140, clips: [], ai: {tokens: 250}};
    p.state.jobs = [procJob];
    p.run('S.openProcInfo = new Set(["jproc"])');
    assert.ok(p.run('procDrawerHtml(jobOf("jproc"))').includes("140 words"), "Clickable % drawer exposes live transcript/AI progress");
    const editJob = {id: "jedit", status: "done", word_count: 2500, clips: [{id: "clip01", attempt: {id: "att1", kind: "render", status: "running", progress: {phase: "Rendering clip", completed: 2, total: 10}}}]};
    p.state.jobs.push(editJob);
    p.run('S.openProcInfo.add("jedit")');
    const editDrawer = p.run('procDrawerHtml(jobOf("jedit"))');
    assert.ok(editDrawer.includes("Rendering updated clip") && !editDrawer.includes("proc-steps") && !editDrawer.includes("2,500 words"), "Clip edit drawer stays minimal without 4-stage pipeline track or full-video word count");
    p.run('setTheme("charcoal")');
    assert.equal(p.state.theme, "charcoal", "setTheme switches cleanly to charcoal");
  });
  for (const problem of [quota, unavailable]) {
    await check(`${problem === quota ? "credit-limit" : "unavailable-model"} warning is compact, escaped, and accessible`, () => {
      const p = warningPage(problem);
      assert.ok(hasAIWarning(p), "the AI-only warning is rendered");
      assert.match(banner(p), /<b>AI unavailable\.<\/b> Clips use loudness\./);
      assert.match(banner(p), /data-act="go" data-v="settings" data-tab="ai">AI settings<\/button>/);
      assert.match(banner(p), /type="button"[^>]*data-act="dismissai"[^>]*aria-label="Dismiss AI warning"/);
      const escaped = p.run("esc(S.status.ai.problem)");
      assert.ok(banner(p).includes(`title="${escaped}"`), "the complete escaped reason is available as a tooltip");
      assert.equal(banner(p).replace(/title="[^"]*"/g, "").includes(escaped), false, "the reason is not an inline paragraph");
    });
  }
  await check("dismissal is page-memory only and restores focus to the persistent AI action", async () => {
    const p = warningPage(), stored = [...p.stored];
    await dismiss(p);
    assert.equal(hasAIWarning(p), false);
    assert.deepEqual([...p.stored], stored);
    assert.equal(p.state.status.ai.problem, quota, "dismissal does not change AI health or fallback");
    assert.ok(p.nodes.get("#topbarAiPill") === p.context.document.activeElement, "focus returns to AI settings");
  });
  await check("actual sync polling preserves dismissal across AI object replacement and usage changes", async () => {
    const p = warningPage();
    await dismiss(p);
    p.state.view = "library";
    p.context.fetch = async url => {
      assert.ok(url.startsWith("/api/sync?"));
      return {ok: true, status: 200, json: async () => ({v: "fixture-2", jobs: [], creators: [], unread: 0,
        ai: {...p.state.status.ai, today_calls: 99}})};
    };
    await p.run("tick()");
    assert.equal(p.state.status.ai.today_calls, 99, "the full sync was applied");
    assert.equal(hasAIWarning(p), false);
  });
  await check("SPA navigation and full status replacement keep the same issue dismissed", async () => {
    const p = warningPage();
    await dismiss(p);
    p.run('go("library")');
    assert.equal(p.context.location.pathname, "/app/videos");
    assert.equal(hasAIWarning(p), false);
    p.state.status = {...p.state.status, ai: {...p.state.status.ai}};
    for (const view of ["overview", "usage", "library"]) {
      p.state.view = view; p.run("drawShell()");
      assert.equal(hasAIWarning(p), false, view + " keeps the issue hidden");
    }
  });
  await check("a full page refresh shows a previously dismissed issue again", async () => {
    const old = warningPage(); await dismiss(old);
    assert.ok(hasAIWarning(warningPage()));
  });
  await check("Usage responses also observe recovery before the same issue fails again", async () => {
    const p = warningPage(); await dismiss(p);
    p.state.view = "usage";
    let problem = "";
    p.context.fetch = async url => {
      assert.equal(url, "/api/usage");
      return {ok: true, status: 200, json: async () => ({...p.state.status.ai, problem})};
    };
    await p.run("loadUsage()");
    assert.equal(p.state.status.ai.problem, "", "the existing usage payload reports recovery");
    problem = quota;
    await p.run("loadUsage()");
    assert.ok(hasAIWarning(p), "a new failure after observed recovery is visible");
  });
  await check("the AI settings action selects the existing AI tab without testing the provider", async () => {
    const p = warningPage();
    p.run("drawSettings = async () => {}");
    await p.dispatch("document:click", {target: p.node({act: "go", v: "settings", tab: "ai"})});
    assert.equal(p.state.view, "settings");
    assert.equal(p.state.stab, "ai");
    assert.equal(p.context.location.pathname, "/app/settings/ai");
    assert.equal(hasAIWarning(p), false);
  });
  for (const field of ["problem", "provider", "model"]) {
    await check(`a changed AI ${field} is not hidden by the previous dismissal`, async () => {
      const p = warningPage(); await dismiss(p);
      p.state.status.ai[field] = field === "problem" ? unavailable : "different-" + field;
      p.run("drawShell()");
      assert.ok(hasAIWarning(p));
    });
  }
  for (const hiddenBy of ["none", "settings", "disk", "ffmpeg"]) {
    await check(`an observed recovery resets dismissal even while hidden by ${hiddenBy}`, async () => {
      const p = warningPage(); await dismiss(p);
      p.state.view = hiddenBy === "settings" ? "settings" : "overview";
      p.state.status.disk_full = hiddenBy === "disk";
      p.state.status.no_ffmpeg = hiddenBy === "ffmpeg";
      p.state.status.ai.problem = ""; p.run("drawShell()");
      p.state.status.ai.problem = quota; p.run("drawShell()");
      p.state.view = "overview"; p.state.status.disk_full = false; p.state.status.no_ffmpeg = false;
      p.run("drawShell()");
      assert.ok(hasAIWarning(p));
    });
  }
  await check("AI settings action keeps its admin boundary and warning priority", () => {
    const p = warningPage();
    p.state.status.update = {latest: "fixture", notes: []};
    p.state.status.user.verified = false;
    p.run("drawShell()");
    assert.ok(hasAIWarning(p), "AI warning precedes update/account banners");
    p.state.status.disk_full = true; p.run("drawShell()");
    assert.equal(hasAIWarning(p), false);
    assert.ok(banner(p).includes("almost full"));
    p.state.status.no_ffmpeg = true; p.run("drawShell()");
    assert.ok(banner(p).includes("ffmpeg"));
    p.state.status.no_ffmpeg = false; p.state.status.disk_full = false; p.state.status.update = null;
    p.state.status.user.is_admin = false; p.run("drawShell()");
    assert.equal(hasAIWarning(p), false);
    assert.ok(banner(p).includes("Confirm your email"));
    p.state.status.user.is_admin = true; p.state.view = "settings"; p.run("drawShell()");
    assert.equal(hasAIWarning(p), false, "the issue is not repeated on Settings");
  });
  for (const kind of ["disk", "ffmpeg", "account", "setup"]) {
    await check(`the AI close action cannot dismiss a ${kind} warning`, async () => {
      const p = warningPage("");
      p.state.status.disk_full = kind === "disk";
      p.state.status.no_ffmpeg = kind === "ffmpeg";
      p.state.status.user.verified = kind !== "account";
      p.state.status.ai.ready = kind !== "setup";
      p.run("drawShell()");
      const before = banner(p);
      assert.ok(before);
      const forged = p.node({act: "dismissai"});
      forged.parentElement = p.nodes.get("#vbanner");
      await p.dispatch("document:click", {target: forged});
      assert.equal(banner(p), before);
      assert.equal(hasAIWarning(p), false);
    });
  }
  await check("Settings Test connection sends live candidate provider/model without wiping unsaved fields, and accents apply globally", async () => {
    const p = page();
    p.state.status = { accounts: false, user: { is_admin: true, name: "User" }, ai: { ready: true, provider: "openrouter", model: "google/gemini-2.5-flash", problem: "" } };
    p.state.ai = {
      ready: true, provider: "openrouter", models: ["google/gemini-2.5-flash"], base_url: "", has_key: true, key_hint: "1234",
      providers: [
        { id: "openrouter", label: "OpenRouter", address: "https://openrouter.ai/api/v1", needs_key: true, example: "google/gemini-2.5-flash" },
        { id: "ollama", label: "Ollama (on this machine)", address: "http://127.0.0.1:11434/v1", needs_key: false, example: "llama3.1" }
      ]
    };
    const posted = [];
    p.context.fetch = async (url, opt) => {
      if (url === "/api/ai/test") {
        posted.push(JSON.parse(opt.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, model: "qwen3.5:4b", provider: "ollama", answer: "['ok']", hint: "" }) };
      }
      if (url === "/api/status") return { ok: true, status: 200, json: async () => p.state.status };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    p.run('var __toasts=[]; toast = (m, k) => __toasts.push([m, k]);');
    const prov = p.node(); prov.value = "ollama";
    const mod = p.node(); mod.value = "qwen3.5:4b";
    const base = p.node(); base.value = "http://127.0.0.1:11434/v1";
    const keyEl = p.node(); keyEl.value = "";
    p.nodes.set("#ai_provider", prov);
    p.nodes.set("#ai_model", mod);
    p.nodes.set("#ai_base", base);
    p.nodes.set("#ai_key", keyEl);
    const btn = p.node({ act: "aitest" });
    await p.dispatch("document:click", { target: btn });
    assert.equal(posted.length, 1, "POST /api/ai/test called once");
    assert.equal(posted[0].provider, "ollama", "sends unsaved provider");
    assert.equal(posted[0].models, "qwen3.5:4b", "sends unsaved model");
    assert.equal(p.nodes.get("#ai_provider").value, "ollama", "unsaved provider stays selected after test");
    assert.equal(p.nodes.get("#ai_model").value, "qwen3.5:4b", "unsaved model stays selected after test");
    assert.ok(p.run('__toasts[0]?.[1] === "ok" && __toasts[0][0].includes("qwen3.5:4b")'), "success toast mentions tested model");
    assert.doesNotMatch(html, /\.btn\.primary\s*\{\s*background-color:\s*#111111/, "Light Canvas primary CTA binds to --accent");
    assert.doesNotMatch(html, /\.nav-item\.on\s*\{\s*background-color:\s*#111111/, "Light Canvas active nav binds to --accent");
    assert.doesNotMatch(html, /\.dotn\s*\{[^}]*#FFA000/, "Notification dot uses --accent token");
  });
  console.log(`${checks - failures}/${checks} checks passed`);
  process.exitCode = failures ? 1 : 0;
})();
