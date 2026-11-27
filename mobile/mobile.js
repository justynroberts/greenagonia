/* MIT License - Copyright (c) fintonlabs.com */
/* ============================================================
   Greenagonia mobile — storefront, checkout and chaos engine.

   Behaves like site/ (chaos.js + app.js): the same URL parameters,
   the same localStorage keys, the same scenarios.json and the same
   Events API v2 payloads and dedup keys, so an incident fired from
   a phone can be resolved from the desktop site and vice versa.
   ============================================================ */

const PD_ENDPOINT      = "https://events.pagerduty.com/v2/enqueue";
const LS_KEY_ROUTING   = "gn_pd_routing_key";
const LS_KEY_CHANGE    = "gn_pd_change_key";
const LS_KEY_LD        = "gn_pd_ld_key";
const LS_KEY_INCIDENTS = "gn_pd_active_incidents";
const LS_KEY_CART      = "gn_mobile_cart";
const SCENARIO_NAME    = "bad-payment-deploy";

const $ = (id) => document.getElementById(id);
const fmt = (n) => `$${n.toFixed(2)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

// localStorage throws in some private modes; fall back to memory so the page still works.
const store = (() => {
  const mem = {};
  return {
    get(k) { try { return localStorage.getItem(k) ?? mem[k] ?? ""; } catch { return mem[k] ?? ""; } },
    set(k, v) { mem[k] = v; try { localStorage.setItem(k, v); } catch { /* memory only */ } },
    del(k) { delete mem[k]; try { localStorage.removeItem(k); } catch { /* memory only */ } },
  };
})();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "html") {                        // trusted markup only (generated product art)
      node.innerHTML = v;
      node.querySelector("svg")?.setAttribute("preserveAspectRatio", "xMidYMid slice");
    }
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

let statusTimer = null;
function say(msg, fail = false) {
  const s = $("status");
  s.textContent = msg;
  s.classList.toggle("is-fail", fail);
  s.classList.add("is-on");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => s.classList.remove("is-on"), 4500);
}

/* ------------------------------------------------------------
   Chaos engine
   ------------------------------------------------------------ */
const Chaos = {
  env: "demo",          // ?pdenv= ; part of every dedup key, must match the CLI
  doc: null,            // scenarios.json
  scenario: null,       // the bad-payment-deploy entry
  pending: [],          // cascade steps still to send: { i, dueAt }
  timer: null,
  wakeLock: null,

  get routingKey() { return store.get(LS_KEY_ROUTING); },
  set routingKey(v) { store.set(LS_KEY_ROUTING, v.trim()); this.renderStatus(); },
  get changeKey() { return store.get(LS_KEY_CHANGE); },
  set changeKey(v) { store.set(LS_KEY_CHANGE, v.trim()); },
  get ldKey() { return store.get(LS_KEY_LD); },
  set ldKey(v) { store.set(LS_KEY_LD, v.trim()); },

  get activeIncidents() {
    try { return JSON.parse(store.get(LS_KEY_INCIDENTS)) || []; } catch { return []; }
  },
  set activeIncidents(list) {
    store.set(LS_KEY_INCIDENTS, JSON.stringify(list));
    this.renderIncidentCount();
  },

  /** What the checkout pipeline should do. Healthy unless a key and a scenario are present. */
  current() {
    if (!this.routingKey || !this.scenario) return { failStep: null, slowFactor: 1 };
    const ui = this.scenario.ui;
    return {
      failStep: ui.fail_step, slowFactor: ui.slow_factor,
      errorCode: ui.error_code, userMessage: ui.user_message, component: ui.component,
    };
  },

  /* ---------- Events API v2 ---------- */

  async sendEvent(body) {
    if (!this.routingKey) {
      this.log("error", "No routing key configured, event not sent");
      return { ok: false, reason: "no routing key configured" };
    }
    body.routing_key = this.routingKey;
    try {
      const res = await fetch(PD_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 202) return { ok: true, data };
      const reason = data.message || `HTTP ${res.status}`;
      this.log("error", `PagerDuty rejected the event (${res.status}): ${reason}`);
      return { ok: false, reason };
    } catch (err) {
      this.log("error", `Could not reach PagerDuty: ${err.message}`);
      return { ok: false, reason: err.message };
    }
  },

  async sendChangeEvents(sc) {
    for (const ch of sc.changes || []) {
      const key = ch.source_tool === "LaunchDarkly" ? this.ldKey : this.changeKey;
      if (!key) continue;
      try {
        const res = await fetch(PD_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            routing_key: key,
            event_action: "change",
            payload: {
              summary:        ch.summary,
              timestamp:      new Date(Date.now() - ch.ago_minutes * 60 * 1000).toISOString(),
              source:         ch.source_tool,
              custom_details: { ...ch.custom },
              links:          ch.links || [],
            },
          }),
        });
        if (res.status === 202) this.log("change", `${ch.source_tool} · ${ch.summary} (backdated ${ch.ago_minutes}m)`);
        else this.log("error", `${ch.source_tool} change event rejected (HTTP ${res.status})`);
      } catch (err) {
        this.log("error", `${ch.source_tool} change event failed: ${err.message}`);
      }
    }
  },

  dedupKey(i) {
    const sc = this.scenario;
    return `greenagonia/${this.env}/${sc.name}/${sc.steps[i].service}/${i}`;
  },

  async fireStep(i) {
    const sc = this.scenario, doc = this.doc, st = sc.steps[i];
    const first = sc.steps.find((s) => s.service === st.service);
    const dk = this.dedupKey(i);
    const result = await this.sendEvent({
      event_action: "trigger",
      dedup_key:    dk,
      payload: {
        summary:   st.summary,
        source:    st.source,
        severity:  st.severity,
        component: st.service,
        group:     sc.name,
        class:     "greenagonia-scenario",
        custom_details: {
          ...(doc.common || {}),
          ...((doc.service_meta || {})[st.service] || {}),
          ...(sc.shared || {}),
          service:        st.service,
          scenario:       sc.name,
          host:           first ? first.source : st.service,
          reporting_host: st.source,
          synthetic:      true,
          ...st.extra,
          description:    st.desc,
        },
      },
    });
    const row = document.querySelector(`#cascade li[data-i="${i}"]`);
    if (result.ok) {
      const incidents = this.activeIncidents;
      if (!incidents.includes(dk)) incidents.push(dk);
      this.activeIncidents = incidents;
      this.log("trigger", `${st.severity.toUpperCase()} · ${st.service} · ${st.summary}`);
      if (row) row.className = "is-sent";
    } else if (row) {
      row.className = "is-fail";
    }
    return result;
  },

  /** Fire the cascade: change events, the first alert now, the rest on their delays. */
  async triggerIncident() {
    if (!this.scenario) return { ok: false, reason: "scenario data did not load" };
    if (!this.routingKey) {
      this.log("error", "No routing key configured, event not sent");
      return { ok: false, reason: "no routing key configured" };
    }
    const sc = this.scenario;
    this.stopCascade();
    document.querySelectorAll("#cascade li").forEach((li) => (li.className = ""));
    $("pd-fire").disabled = true;

    await this.sendChangeEvents(sc);

    const t0 = Date.now();
    const first = await this.fireStep(0);
    if (first.ok) {
      this.pending = sc.steps.slice(1).map((st, idx) => ({ i: idx + 1, dueAt: t0 + st.delay_sec * 1000 }));
      this.holdAwake();
      this.pump();
      say(`PagerDuty alert cascade started: ${sc.name}`);
    } else {
      say(`PagerDuty alert not sent: ${first.reason}`, true);
    }
    $("pd-fire").disabled = false;
    return first;
  },

  /* Send every step that is due, then sleep until the next one. Phones freeze
     timers when the tab is hidden or the screen locks, so this is also called
     when the page becomes visible again and catches up on whatever was missed. */
  async pump() {
    clearTimeout(this.timer);
    if (this.pumping) return;
    this.pumping = true;
    while (this.pending.length && this.pending[0].dueAt <= Date.now()) {
      const next = this.pending.shift();
      await this.fireStep(next.i);
    }
    this.pumping = false;
    if (this.pending.length) {
      this.timer = setTimeout(() => this.pump(), Math.max(0, this.pending[0].dueAt - Date.now()));
    } else {
      this.releaseAwake();
    }
  },

  stopCascade() {
    clearTimeout(this.timer);
    this.pending = [];
    this.releaseAwake();
  },

  async holdAwake() {
    try { this.wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* not supported or denied */ }
  },
  releaseAwake() {
    try { this.wakeLock?.release(); } catch { /* already released */ }
    this.wakeLock = null;
  },

  async sendTestAlert() {
    const result = await this.sendEvent({
      event_action: "trigger",
      dedup_key: `greenagonia-test-${Date.now()}`,
      client: "Greenagonia Storefront",
      client_url: location.origin + location.pathname,
      payload: {
        summary:   "[Greenagonia] Test alert from the operations console",
        source:    "greenagonia-checkout-prod",
        severity:  "info",
        component: "ops-console",
        group:     "commerce",
        class:     "TEST_EVENT",
        custom_details: { service: "payment-gateway", note: "If you can read this, the integration works." },
      },
    });
    if (result.ok) {
      this.log("trigger", "INFO · test alert accepted by PagerDuty");
      this.renderStatus("Test alert accepted by PagerDuty");
    } else {
      this.renderStatus(`Test alert failed: ${result.reason}`, true);
    }
  },

  async resolveAll() {
    const incidents = this.activeIncidents;
    this.stopCascade();
    if (!incidents.length) { this.renderStatus("No active incidents to resolve"); return; }
    $("pd-resolve").disabled = true;
    let resolved = 0;
    const left = [];
    for (const dk of incidents) {
      const parts = dk.split("/");           // greenagonia/{env}/{scenario}/{service}/{i}
      const service = parts.length >= 4 ? parts[3] : "payment-gateway";
      const result = await this.sendEvent({
        event_action: "resolve",
        dedup_key:    dk,
        payload: {
          summary:  "resolved",
          source:   "greenagonia-checkout-prod",
          severity: "info",
          custom_details: { service },
        },
      });
      if (result.ok) { resolved++; this.log("resolve", dk); } else { left.push(dk); }
    }
    // keep the ones PagerDuty did not accept, so they can be retried
    this.activeIncidents = left;
    document.querySelectorAll("#cascade li").forEach((li) => (li.className = ""));
    $("pd-resolve").disabled = false;
    this.renderStatus(
      left.length ? `Resolved ${resolved}, ${left.length} failed. Try again.` : `Resolved ${resolved} alert${resolved === 1 ? "" : "s"}`,
      left.length > 0
    );
  },

  /* ---------- rendering ---------- */

  log(kind, msg) {
    const list = $("log");
    list.querySelector(".log__empty")?.remove();
    list.prepend(el("li", {},
      el("time", {}, clock()),
      el("span", { class: `log__kind log__kind--${kind}` }, kind),
      el("span", {}, msg)));
  },

  renderStatus(text, fail = false) {
    const s = $("pd-status");
    s.style.color = fail ? "var(--fail)" : "";
    if (text) { s.textContent = text; return; }
    s.textContent = this.routingKey
      ? `Key …${this.routingKey.slice(-4)} · env ${this.env}`
      : "No key configured";
  },

  renderIncidentCount() {
    const n = this.activeIncidents.length;
    $("incident-count").textContent = n;
    $("incident-count").classList.toggle("is-hot", n > 0);
  },

  renderScenario() {
    const sc = this.scenario;
    if (!sc) {
      $("sc-impact").textContent = "Scenario data did not load. Reload the page.";
      $("pd-fire").disabled = true;
      return;
    }
    $("sc-name").textContent = sc.name;
    $("sc-impact").textContent = sc.impact || sc.desc || "";
    const list = $("cascade");
    list.replaceChildren(...sc.steps.map((st, i) =>
      el("li", { "data-i": i },
        el("span", { class: "cascade__t" }, `+${String(st.delay_sec).padStart(2, "0")}s`),
        el("span", { class: "cascade__sum" }, el("span", { class: "cascade__svc" }, st.service), st.summary),
        el("span", { class: "cascade__sev" }, st.severity))));
  },

  renderKeys() {
    $("pd-routing-key").value = this.routingKey;
    $("pd-change-key").value = this.changeKey;
    $("pd-ld-key").value = this.ldKey;
    this.renderStatus();
  },

  async init() {
    // Keys and env arrive on the URL, are saved, then scrubbed from the address bar.
    const params = new URLSearchParams(location.search);
    if (params.get("pdenv")) this.env = params.get("pdenv");
    let found = false;
    for (const [param, prop] of [["pdkey", "routingKey"], ["pdchangekey", "changeKey"], ["pdldkey", "ldKey"]]) {
      if (params.get(param)) { this[prop] = params.get(param); found = true; }
      params.delete(param);
    }
    const wantsOps = params.get("ops") === "1";
    params.delete("pdenv");
    if (found) {
      history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
    }

    try {
      const res = await fetch("scenarios.json", { cache: "no-cache" });
      if (res.ok) {
        this.doc = await res.json();
        this.scenario = (this.doc.scenarios || []).find((s) => s.name === SCENARIO_NAME) || null;
      }
    } catch (e) {
      console.warn("Could not load scenarios.json:", e.message);
    }

    this.renderKeys();
    this.renderIncidentCount();
    this.renderScenario();

    $("pd-routing-key").addEventListener("change", (e) => (this.routingKey = e.target.value));
    $("pd-change-key").addEventListener("change", (e) => (this.changeKey = e.target.value));
    $("pd-ld-key").addEventListener("change", (e) => (this.ldKey = e.target.value));
    $("pd-test").addEventListener("click", () => this.sendTestAlert());
    $("pd-fire").addEventListener("click", async () => {
      const r = await this.triggerIncident();
      this.renderStatus(r.ok ? "Cascade running" : `Not sent: ${r.reason}`, !r.ok);
    });
    $("pd-resolve").addEventListener("click", () => this.resolveAll());
    $("pd-clear").addEventListener("click", () => {
      [LS_KEY_ROUTING, LS_KEY_CHANGE, LS_KEY_LD].forEach((k) => store.del(k));
      this.renderKeys();
    });
    $("log-clear").addEventListener("click", () =>
      $("log").replaceChildren(el("li", { class: "log__empty" }, "No events dispatched yet")));

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (this.pending.length) { this.holdAwake(); this.pump(); }
    });

    if (found) {
      this.log("resolve", `PagerDuty keys loaded from URL (env: ${this.env})`);
      say("PagerDuty keys saved");
    }
    if (wantsOps) $("ops").showModal();
    else if (!this.routingKey && !sessionStorage.getItem("gn_pdkey_skip")) Shop.openKeyPrompt();
  },
};

/* ------------------------------------------------------------
   Shop: pack, checkout pipeline
   ------------------------------------------------------------ */
const STEPS = ["validate", "inventory", "payment", "order", "confirm"];
const BASE_MS = { validate: 420, inventory: 780, payment: 1500, order: 650, confirm: 500 };
const ICON_PLUS = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>`;
const ICON_MINUS = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 8h10"/></svg>`;

const Shop = {
  cart: {},
  orderId: null,
  run: 0,               // bumps on every checkout run or close, so a stale run stops itself

  load() {
    try { this.cart = JSON.parse(store.get(LS_KEY_CART)) || {}; } catch { this.cart = {}; }
    for (const id of Object.keys(this.cart)) {
      if (!PRODUCTS.some((p) => p.id === id) || !(this.cart[id] > 0)) delete this.cart[id];
    }
  },
  save() { store.set(LS_KEY_CART, JSON.stringify(this.cart)); },
  entries() { return PRODUCTS.filter((p) => this.cart[p.id]).map((p) => ({ product: p, qty: this.cart[p.id] })); },
  count() { return Object.values(this.cart).reduce((a, b) => a + b, 0); },
  total() { return this.entries().reduce((sum, e) => sum + e.product.price * e.qty, 0); },

  /** The front page leads with checkout: an empty pack gets the bestseller. */
  ensureCart() {
    if (this.count()) return;
    const pick = PRODUCTS.find((p) => p.badge === "Bestseller") || PRODUCTS[0];
    this.cart[pick.id] = 1;
    this.save();
  },

  change(id, delta) {
    const qty = Math.min(9, Math.max(0, (this.cart[id] || 0) + delta));
    if (qty) this.cart[id] = qty; else delete this.cart[id];
    this.save();
    this.render();
  },

  stepper(p) {
    const qty = this.cart[p.id] || 0;
    const wrap = el("div", { class: "gear__buy" });
    if (qty) {
      const minus = el("button", { class: "step", type: "button", "aria-label": `Remove one ${p.name}`, html: ICON_MINUS });
      minus.addEventListener("click", () => this.change(p.id, -1));
      wrap.append(minus, el("span", { class: "gear__qty", "aria-label": `${qty} in pack` }, String(qty)));
    }
    const plus = el("button", { class: "step", type: "button", "aria-label": `Add ${p.name} to pack`, html: ICON_PLUS });
    plus.addEventListener("click", () => this.change(p.id, 1));
    wrap.append(plus);
    return wrap;
  },

  render() {
    const lead = PRODUCTS.find((p) => p.badge === "Bestseller") || PRODUCTS[0];
    $("lead").replaceChildren(
      el("div", { class: "lead__art", html: lead.art }),
      el("div", { class: "lead__body" },
        el("span", { class: "lead__badge" }, `${lead.badge || "Featured"} · ${lead.category}`),
        el("h1", { class: "lead__name" }, lead.name),
        el("span", { class: "lead__price" }, `$${lead.price}`),
        el("p", { class: "lead__desc" }, lead.desc)));

    $("gear-count").textContent = `${PRODUCTS.length} pieces`;
    $("gear-list").replaceChildren(...PRODUCTS.map((p) =>
      el("li", { class: "gear__row" },
        el("div", { class: "gear__art", html: p.art }),
        el("div", {},
          el("span", { class: "gear__name" }, p.name),
          el("span", { class: "gear__cat" }, `${p.category} · $${p.price}`)),
        this.stepper(p))));

    const n = this.count();
    $("bar-count").textContent = n ? `${n} item${n === 1 ? "" : "s"} in pack` : "Pack is empty";
    $("bar-total").textContent = fmt(this.total());
    $("checkout-btn").disabled = n === 0;
  },

  /* ---------- checkout ---------- */

  show(state) {
    $("step-form").hidden = state !== "form";
    $("step-route").hidden = state === "form";
    $("result-ok").hidden = state !== "success";
    $("result-fail").hidden = state !== "failure";
    $("pay-btn").hidden = state !== "form";
    $("done-btn").hidden = state !== "success";
    $("fail-actions").hidden = state !== "failure";
    $("route-title").textContent =
      state === "success" ? "Order placed" : state === "failure" ? "Order stopped" : "Processing your order";
  },

  openCheckout() {
    if (!this.count()) return;
    this.orderId = `GN-${Math.floor(100000 + Math.random() * 900000)}`;
    $("order-id").textContent = this.orderId;
    $("ok-order-id").textContent = this.orderId;
    $("summary").replaceChildren(
      ...this.entries().map((e) => el("div", {},
        el("span", {}, `${e.qty} × ${e.product.name}`),
        el("span", {}, fmt(e.product.price * e.qty)))),
      el("div", {}, el("span", {}, "Total"), el("span", {}, fmt(this.total()))));
    $("pay-amount").textContent = fmt(this.total());
    this.show("form");
    $("checkout").showModal();
  },

  /* The simulated order pipeline. The scenario decides which waypoint the
     route breaks at; a break pages the on-call through PagerDuty. */
  async runCheckout() {
    const run = ++this.run;
    const scenario = Chaos.current();
    const slow = scenario.slowFactor || 1;
    this.show("route");
    const rows = {};
    for (const s of STEPS) {
      rows[s] = document.querySelector(`#route li[data-step="${s}"]`);
      rows[s].className = "";
      rows[s].querySelector(".route__time").textContent = "";
    }

    for (const step of STEPS) {
      const row = rows[step], time = row.querySelector(".route__time");
      row.className = "is-active";
      const t0 = performance.now();
      const willFail = scenario.failStep === step;
      let duration = BASE_MS[step] * slow * (0.8 + Math.random() * 0.5);
      if (willFail) duration = Math.max(duration, 2600);   // a failing stage hangs before erroring

      const tick = setInterval(() => (time.textContent = `${((performance.now() - t0) / 1000).toFixed(1)}s`), 100);
      await sleep(duration);
      clearInterval(tick);
      if (run !== this.run) return;                        // checkout was closed mid-run

      time.textContent = `${((performance.now() - t0) / 1000).toFixed(2)}s`;
      if (willFail) {
        row.className = "is-failed";
        time.textContent += " · failed";
        return this.failCheckout(scenario, run);
      }
      row.className = "is-done";
    }

    this.cart = {};
    this.save();
    this.render();
    this.show("success");
  },

  async failCheckout(scenario, run) {
    const trace = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2).padEnd(18, "0")).slice(0, 18);
    $("fail-message").textContent = scenario.userMessage;
    $("fail-meta").textContent =
      `order_id: ${this.orderId}\nerror: ${scenario.errorCode}\ncomponent: ${scenario.component}\ntrace_id: ${trace}`;
    const note = $("fail-pd");
    note.hidden = false;
    note.className = "pdnote";
    note.textContent = "Paging the on-call engineer…";
    $("retry-btn").disabled = true;
    this.show("failure");

    const result = await Chaos.triggerIncident();
    if (run === this.run) $("retry-btn").disabled = false;
    note.classList.toggle("is-fail", !result.ok);
    note.textContent = result.ok
      ? "Incident dispatched to the on-call engineer via PagerDuty."
      : `PagerDuty alert not sent: ${result.reason}`;
  },

  openKeyPrompt() {
    $("key-input").value = "";
    $("keyprompt").showModal();
    $("key-input").focus();
  },

  saveKey() {
    const v = $("key-input").value.trim();
    if (!v) return;
    Chaos.routingKey = v;
    Chaos.renderKeys();
    Chaos.log("resolve", "routing key saved");
    $("keyprompt").close();
    say("PagerDuty routing key saved");
  },

  init() {
    this.load();
    this.ensureCart();
    this.render();

    $("checkout-btn").addEventListener("click", () => this.openCheckout());
    $("checkout-form").addEventListener("submit", (e) => { e.preventDefault(); this.runCheckout(); });
    $("retry-btn").addEventListener("click", () => this.runCheckout());
    $("done-btn").addEventListener("click", () => $("checkout").close());
    $("checkout").addEventListener("close", () => {
      this.run++;                 // stop any pipeline still running
      this.ensureCart();          // a fresh order is always one tap away
      this.render();
    });

    // every sheet: close button, and a tap on the backdrop
    document.querySelectorAll("dialog").forEach((dlg) => {
      dlg.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dlg.close()));
      dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
    });

    $("info-btn").addEventListener("click", () => $("about").showModal());
    $("ops-link").addEventListener("click", () => $("ops").showModal());

    $("key-form").addEventListener("submit", (e) => { e.preventDefault(); this.saveKey(); });
    $("key-input").addEventListener("input", (e) => { if (e.target.value.trim().length >= 32) this.saveKey(); });
    $("key-skip").addEventListener("click", () => {
      sessionStorage.setItem("gn_pdkey_skip", "1");
      $("keyprompt").close();
    });

    // discreet entry points, as on the desktop site: double-tap the header
    // wordmark for the key prompt, triple-tap the footer brand for the console
    const taps = (node, needed, fn) => {
      let n = 0, t = null;
      node.addEventListener("click", () => {
        n++;
        clearTimeout(t);
        t = setTimeout(() => (n = 0), 500);
        if (n >= needed) { n = 0; fn(); }
      });
    };
    taps($("brand"), 2, () => this.openKeyPrompt());
    taps($("foot-brand"), 3, () => $("ops").showModal());
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        $("ops").open ? $("ops").close() : $("ops").showModal();
      }
    });

    Chaos.init();
  },
};

document.addEventListener("DOMContentLoaded", () => Shop.init());
