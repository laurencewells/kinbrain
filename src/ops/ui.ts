import { DEFAULT_APP_NAME } from "../brand";
import { FAVICON_LINK } from "../portal/favicon";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Lightweight optional Host Console HTML served at `GET /` on the ops Worker.
 * Strictly zero-knowledge regarding private household content (no graph, calendar,
 * TODO, message, or R2 document reads — only adding friends/family households,
 * routing metadata, Telegram command sync, and offboarding wipe).
 */
export function renderOpsHtml(appName = DEFAULT_APP_NAME): string {
  const brand = escapeHtml(appName);
  return `<!doctype html>
<html lang="en">
<head>
${FAVICON_LINK}
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${brand} Host Console</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0f17; --surface: #131924; --raised: #1a2230; --border: #263042; --border-strong: #3a475e;
      --text: #e6edf3; --muted: #8b9bb4; --accent: #60a5fa;
      --green: #34d399; --red: #f87171; --amber: #fbbf24;
    }
    * { box-sizing: border-box; }
    ::selection { background: rgba(96, 165, 250, 0.35); }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; accent-color: var(--accent); }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 24px; border-bottom: 1px solid var(--border); background: var(--surface); }
    header h1 { margin: 0; font-size: 17px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
    .badge { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--border); white-space: nowrap; }
    .badge.ok { color: var(--green); border-color: var(--green); }
    .badge.err { color: var(--red); border-color: var(--red); }
    .badge.warn { color: var(--amber); border-color: var(--amber); }
    main { max-width: 1200px; margin: 24px auto 64px; padding: 0 16px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
    section { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px; min-width: 0; }
    h2 { margin: 0 0 4px; font-size: 15px; }
    h3 { margin: 20px 0 4px; font-size: 14px; }
    .sub { color: var(--muted); font-size: 12px; margin: 0 0 12px; max-width: 75ch; }
    .muted { color: var(--muted); font-size: 12px; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .row + .row, .row + button { margin-top: 8px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 16px; }
    input, select, button { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 7px; padding: 7px 11px; font-size: 13px; font-family: inherit; min-height: 34px; }
    input { min-width: 0; }
    input::placeholder { color: #6b7a92; }
    input:hover, select:hover { border-color: var(--border-strong); }
    button { cursor: pointer; font-weight: 600; transition: background-color 120ms ease-out, border-color 120ms ease-out; }
    button:hover { background: var(--raised); border-color: var(--border-strong); }
    button.primary { background: var(--accent); color: #0b0f17; border-color: var(--accent); }
    button.primary:hover { background: #7db5fb; border-color: #7db5fb; }
    button.danger { color: var(--red); border-color: rgba(248, 113, 113, 0.55); }
    button.danger:hover { background: rgba(248, 113, 113, 0.1); border-color: var(--red); }
    button.small { min-height: 26px; padding: 2px 8px; font-size: 12px; font-weight: 500; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    input:focus-visible, select:focus-visible { outline-offset: 0; border-color: var(--accent); }
    label.check { font-size: 13px; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    label.check input { min-height: 0; padding: 0; }
    .table-wrap { position: relative; overflow-x: auto; margin-top: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    td.actions { white-space: nowrap; text-align: right; }
    td.actions button + button { margin-left: 4px; }
    .binding { display: flex; align-items: center; gap: 6px; }
    .binding + .binding { margin-top: 4px; }
    td.actions button.wipe { margin-left: 10px; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    code { background: var(--bg); padding: 2px 5px; border-radius: 4px; font-size: 12px; overflow-wrap: anywhere; }
    td code, td { white-space: nowrap; }
    td.wrap { white-space: normal; min-width: 240px; }
    #status { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); max-width: min(640px, calc(100vw - 32px)); padding: 10px 14px; border-radius: 10px; font-size: 13px; background: var(--raised); border: 1px solid var(--green); color: var(--text); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); z-index: 10; }
    #status:empty { display: none; }
    #status.err { border-color: var(--red); }
  </style>
</head>
<body>
  <header>
    <h1>${brand} Host Console <span class="badge warn">Friends &amp; Family &middot; metadata-only</span></h1>
    <div class="row">
      <button onclick="syncTelegram()">Sync Telegram menu</button>
      <button onclick="loadOverview()">Refresh</button>
      <span id="opsAuthBadge" class="badge">Connecting…</span>
    </div>
  </header>

  <div id="status" role="status" aria-live="polite"></div>

  <main>
    <section>
      <h2>Households</h2>
      <p class="sub">Routing and portal bindings only. Household content isn&rsquo;t shown here, except recent messages in Support view when a household allows it. Changes you make to a household appear in its app.</p>
      <div id="householdsBox" class="muted">Loading…</div>
    </section>

    <div class="grid-2">
      <section>
        <h2>Provision a household</h2>
        <p class="sub">Creates a Family Portal admin binding (<code>portal:&lt;email&gt;</code>), an optional inbound email route, and a first Telegram <code>/join</code> code.</p>
        <div class="row">
          <input id="provFamilyId" aria-label="Family ID" placeholder="familyId (e.g. smiths)" style="flex:1 1 140px" />
          <input id="provAdminEmail" type="email" aria-label="Family admin email" placeholder="Family admin email" style="flex:2 1 190px" />
        </div>
        <div class="row">
          <input id="provAdminLabel" aria-label="Admin name (optional)" placeholder="Admin name (optional)" style="flex:1 1 140px" />
          <input id="provInboundEmail" aria-label="Inbound email (optional)" placeholder="Auto: familyId-xxxx@your-domain (or override)" style="flex:2 1 190px" />
        </div>
        <button class="primary" onclick="provisionHousehold()">Provision household</button>
      </section>

      <section>
        <h2>Bind an inbound email route</h2>
        <p class="sub">Maps a Cloudflare Email Routing address to a household (metadata only).</p>
        <div class="row">
          <input id="routeAddr" type="email" aria-label="Inbound address" placeholder="family-k4m9@your-domain" style="flex:2 1 180px" />
          <input id="routeFam" aria-label="Family ID" placeholder="familyId" style="flex:1 1 100px" />
          <button class="primary" onclick="bindEmailRoute()">Bind</button>
        </div>
        <h3>Grant Family Portal login</h3>
        <p class="sub">Remove a login from the household&rsquo;s row above.</p>
        <div class="row">
          <input id="portalEmail" type="email" aria-label="Email to grant" placeholder="parent@domain.com" style="flex:2 1 180px" />
          <input id="portalFam" aria-label="Family ID" placeholder="familyId" style="flex:1 1 100px" />
          <button class="primary" onclick="addPortalUser()">Grant</button>
        </div>
      </section>
    </div>

    <section>
      <h2>AI usage &amp; limits</h2>
      <p class="sub">Token counts per day and channel, never message content. Allowance blank = the Worker default (<code>AI_DAILY_TOKEN_ALLOWANCE</code>), 0 = no limit; households on their own AI key are exempt. Changes appear in the household&rsquo;s app.</p>
      <div class="row">
        <input id="usageFam" aria-label="Family ID" placeholder="familyId" style="width:140px" />
        <button onclick="loadUsage()">Load</button>
        <input id="usageAllowance" inputmode="numeric" aria-label="Daily token allowance" placeholder="default" title="Daily tokens. Blank = Worker default, 0 = no limit." style="width:120px" />
        <label class="check"><input type="checkbox" id="usagePaused" /> Paused</label>
        <button class="primary" onclick="saveGuard()">Save</button>
      </div>
      <div id="usageBox" class="muted" style="margin-top:12px">Pick a household.</div>
    </section>

    <section>
      <h2>Support view</h2>
      <p class="sub">Recent messages, only while the household has turned on support access in the app (Security). Every view shows up in the household&rsquo;s staff-access log.</p>
      <div id="supportBox" class="muted">Use &ldquo;Support&rdquo; on a household above.</div>
    </section>

    <section>
      <h2>Channel routing directory</h2>
      <p class="sub">Which household each chat account (for example a Telegram user) belongs to, and with what role.</p>
      <div class="row">
        <input id="memKey" aria-label="Routing key" placeholder="telegram:123456" style="flex:2 1 180px" />
        <input id="memFam" aria-label="Family ID" placeholder="familyId" style="flex:1 1 100px" />
        <select id="memRole" aria-label="Role"><option value="member">member</option><option value="admin">admin</option><option value="child">child</option></select>
        <button class="primary" onclick="addMember()">Add or update</button>
      </div>
      <div id="membersBox" class="muted">Loading…</div>
    </section>
  </main>

  <script>
    let statusTimer;
    function setStatus(msg, isErr = false) {
      const el = document.getElementById("status");
      el.textContent = msg;
      el.className = isErr ? "err" : "";
      clearTimeout(statusTimer);
      // Confirmations clear themselves; errors stay until the next action.
      if (!isErr) statusTimer = setTimeout(() => { el.textContent = ""; }, 8000);
    }
    function table(head, rows) {
      return "<div class='table-wrap'><table><thead><tr>" + head + "</tr></thead><tbody>" + rows + "</tbody></table></div>";
    }
    function binding(value, removeCall, what) {
      return "<div class='binding'><code>" + esc(value) + "</code><button class='danger small' aria-label='Remove " + what + " " + esc(value) + "' onclick=\\"" + removeCall + "\\">Remove</button></div>";
    }
    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
    }
    async function api(path, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }

    async function loadOverview() {
      try {
        const d = await api("/ops/api/overview");
        const badge = document.getElementById("opsAuthBadge");
        badge.textContent = d.authMethod === "cf-access" ? "CF Access: " + d.actor : "connected (" + d.authMethod + ")";
        badge.className = "badge ok";

        const none = "<span class='muted'>None</span>";
        const hhRows = (d.households || []).map((h) =>
          "<tr><td><b>" + esc(h.familyId) + "</b></td>" +
          "<td>" + (h.portalUsers.map((u) => binding(u.email, "removePortalUser('" + esc(u.email) + "')", "portal login")).join("") || none) + "</td>" +
          "<td>" + (h.emailRoutes.map((e) => binding(e, "unbindEmailRoute('" + esc(e) + "')", "email route")).join("") || none) + "</td>" +
          "<td class='num'>" + h.activeMembers + " active<div class='muted'>" + h.revokedMembers + " revoked</div></td>" +
          "<td class='actions'><button onclick=\\"showUsage('" + esc(h.familyId) + "')\\">AI usage</button><button onclick=\\"loadSupport('" + esc(h.familyId) + "')\\">Support</button><button class='danger wipe' onclick=\\"wipeHousehold('" + esc(h.familyId) + "')\\">Emergency wipe…</button></td></tr>"
        ).join("");
        document.getElementById("householdsBox").innerHTML = hhRows
          ? table("<th>Family</th><th>Portal admins</th><th>Inbound email</th><th class='num'>Chat members</th><th><span class='sr-only'>Actions</span></th>", hhRows)
          : "<div class='muted'>No households provisioned yet.</div>";

        const memRows = (d.memberships || []).map((m) => {
          const active = m.record.status === "active";
          return "<tr><td><code>" + esc(m.key) + "</code><div class='muted'>" + esc(m.record.label || "") + "</div></td>" +
            "<td>" + esc(m.record.familyId) + "</td><td>" + esc(m.record.role) + "</td>" +
            "<td><span class='badge " + (active ? "ok" : "err") + "'>" + esc(m.record.status) + "</span></td>" +
            "<td class='actions'><button class='" + (active ? "danger" : "") + "' onclick=\\"toggleMember('" + esc(m.key) + "','" + esc(m.record.familyId) + "','" + esc(m.record.role) + "','" + (active ? "revoked" : "active") + "')\\">" +
            (active ? "Revoke" : "Restore") + "</button></td></tr>";
        }).join("");
        document.getElementById("membersBox").innerHTML = memRows
          ? table("<th>Routing key</th><th>Family</th><th>Role</th><th>Status</th><th></th>", memRows)
          : "<div class='muted'>No channel memberships.</div>";
      } catch (e) {
        document.getElementById("opsAuthBadge").textContent = "Sign-in required";
        document.getElementById("opsAuthBadge").className = "badge err";
        setStatus(e.message, true);
      }
    }

    async function provisionHousehold() {
      try {
        const res = await api("/ops/api/households", {
          method: "POST",
          body: JSON.stringify({
            familyId: document.getElementById("provFamilyId").value.trim(),
            adminEmail: document.getElementById("provAdminEmail").value.trim(),
            adminLabel: document.getElementById("provAdminLabel").value.trim() || undefined,
            inboundEmail: document.getElementById("provInboundEmail").value.trim() || undefined,
          }),
        });
        setStatus("Provisioned " + res.familyId + "! Inbox: " + (res.inboundEmail || "none") + " | Telegram invite: /join " + res.invite.code + " (add " + res.portalUser.email + " to Family Portal Access policy).");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function addPortalUser() {
      try {
        await api("/ops/api/portal-users", {
          method: "POST",
          body: JSON.stringify({
            email: document.getElementById("portalEmail").value.trim(),
            familyId: document.getElementById("portalFam").value.trim(),
          }),
        });
        setStatus("Portal user granted.");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function removePortalUser(email) {
      try {
        await api("/ops/api/portal-users/" + encodeURIComponent(email), { method: "DELETE" });
        setStatus("Portal user removed.");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function bindEmailRoute() {
      try {
        await api("/ops/api/email-routes", {
          method: "POST",
          body: JSON.stringify({
            address: document.getElementById("routeAddr").value.trim(),
            familyId: document.getElementById("routeFam").value.trim(),
          }),
        });
        setStatus("Bound email route.");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function unbindEmailRoute(address) {
      try {
        await api("/ops/api/email-routes/" + encodeURIComponent(address), { method: "DELETE" });
        setStatus("Unbound " + address);
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function addMember() {
      try {
        await api("/ops/api/members", {
          method: "POST",
          body: JSON.stringify({
            routingKey: document.getElementById("memKey").value.trim(),
            familyId: document.getElementById("memFam").value.trim(),
            role: document.getElementById("memRole").value,
            status: "active",
          }),
        });
        setStatus("Member saved.");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function toggleMember(routingKey, familyId, role, status) {
      try {
        await api("/ops/api/members", {
          method: "POST",
          body: JSON.stringify({ routingKey, familyId, role, status }),
        });
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    async function syncTelegram() {
      try {
        const res = await api("/ops/api/telegram/sync-commands", { method: "POST" });
        setStatus("Synced " + res.count + " Telegram bot commands.");
      } catch (e) { setStatus(e.message, true); }
    }

    function showUsage(familyId) {
      document.getElementById("usageFam").value = familyId;
      document.getElementById("usageBox").scrollIntoView({ behavior: "smooth", block: "center" });
      loadUsage();
    }

    let usageLoadedFor = "";
    async function loadUsage() {
      const familyId = document.getElementById("usageFam").value.trim();
      if (!familyId) return;
      try {
        usageLoadedFor = "";
        const d = await api("/ops/api/households/" + encodeURIComponent(familyId) + "/usage");
        usageLoadedFor = familyId;
        document.getElementById("usageAllowance").value = d.settings.dailyTokenAllowance == null ? "" : String(d.settings.dailyTokenAllowance);
        document.getElementById("usagePaused").checked = !!d.settings.paused;
        const today = "<p style='margin:0'><b>Today (" + esc(d.today.day) + "):</b> " + d.today.used.toLocaleString() + " tokens of " +
          (d.today.allowance == null ? "no limit" : d.today.allowance.toLocaleString()) +
          (d.settings.paused ? " <span class='badge err'>paused</span>" : "") + "</p>";
        const rows = (d.days || []).map((r) =>
          "<tr><td>" + esc(r.day) + "</td><td>" + esc(r.source) + "</td><td class='num'>" + r.calls + "</td><td class='num'>" +
          r.inputTokens.toLocaleString() + "</td><td class='num'>" + r.cachedInputTokens.toLocaleString() + "</td><td class='num'>" + r.outputTokens.toLocaleString() + "</td></tr>"
        ).join("");
        document.getElementById("usageBox").innerHTML = today + (rows
          ? table("<th>Day</th><th>Channel</th><th class='num'>Calls</th><th class='num'>Input</th><th class='num'>Cached</th><th class='num'>Output</th>", rows)
          : "<div class='muted'>No AI use in the last 14 days.</div>");
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadSupport(familyId) {
      if (!confirm("Open " + familyId + "'s recent messages? This only works if they've allowed support access, and the view is listed in their app.")) return;
      const box = document.getElementById("supportBox");
      box.scrollIntoView({ behavior: "smooth", block: "center" });
      try {
        const d = await api("/ops/api/households/" + encodeURIComponent(familyId) + "/support");
        const rows = (d.messages || []).map((m) =>
          "<tr><td style='white-space:nowrap'>" + esc(new Date(m.createdAt).toLocaleString()) + "</td><td>" + esc(m.channel) + "</td><td>" + esc(m.senderName || m.role) + "</td><td class='wrap'>" + esc(m.text) + "</td></tr>"
        ).join("");
        box.innerHTML = "<p><b>" + esc(familyId) + "</b>: access granted by " + esc(d.grant.grantedBy) + " until " + esc(new Date(d.grant.expiresAtMs).toLocaleString()) + "</p>" +
          (rows ? table("<th>When</th><th>Channel</th><th>From</th><th>Text</th>", rows) : "<div class='muted'>No messages.</div>");
      } catch (e) {
        box.textContent = e.message;
      }
    }

    async function saveGuard() {
      const familyId = document.getElementById("usageFam").value.trim();
      if (!familyId) return;
      if (familyId !== usageLoadedFor) {
        setStatus("Load " + familyId + " first, so you're saving its own settings.", true);
        return;
      }
      const raw = document.getElementById("usageAllowance").value.trim();
      const allowance = raw === "" ? null : Number(raw);
      if (allowance !== null && (!Number.isFinite(allowance) || allowance < 0)) {
        setStatus("Allowance must be a number of tokens, or blank for the default.", true);
        return;
      }
      try {
        await api("/ops/api/households/" + encodeURIComponent(familyId) + "/guard", {
          method: "POST",
          body: JSON.stringify({ dailyTokenAllowance: allowance, paused: document.getElementById("usagePaused").checked }),
        });
        setStatus("Saved AI limits for " + familyId + ".");
        await loadUsage();
      } catch (e) { setStatus(e.message, true); }
    }

    async function wipeHousehold(familyId) {
      const typed = prompt("Type WIPE " + familyId + " to permanently destroy ALL data for " + familyId + ":");
      if (typed !== "WIPE " + familyId) return;
      try {
        const res = await api("/ops/api/households/" + encodeURIComponent(familyId) + "/wipe", {
          method: "POST",
          body: JSON.stringify({ confirm: typed }),
        });
        setStatus("Wiped " + familyId + " (" + res.deletedR2Objects + " R2 objects, " + res.deletedKvKeys + " KV keys).");
        await loadOverview();
      } catch (e) { setStatus(e.message, true); }
    }

    loadOverview();
  </script>
</body>
</html>`;
}
