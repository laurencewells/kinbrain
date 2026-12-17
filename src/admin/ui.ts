import { FAVICON_LINK } from "../portal/favicon";
/**
 * Lightweight, zero-dependency Admin Panel HTML served at `GET /admin`.
 * Contains no embedded household data; all data is fetched from `/admin/api/*`
 * which enforces Cloudflare Access JWT or `ADMIN_API_TOKEN` authentication.
 */
export function renderAdminHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
${FAVICON_LINK}
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Admin — Household Second Brain</title>
  <style>
    :root {
      --bg: #0d1117; --surface: #161b22; --border: #30363d;
      --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff;
      --green: #3fb950; --red: #f85149; --amber: #d29922;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--border); background: var(--surface); }
    header h1 { margin: 0; font-size: 18px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--border); }
    .badge.ok { color: var(--green); border-color: var(--green); }
    .badge.warn { color: var(--amber); border-color: var(--amber); }
    .badge.err { color: var(--red); border-color: var(--red); }
    main { max-width: 1120px; margin: 20px auto; padding: 0 16px 48px; display: grid; gap: 16px; }
    section { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
    h2 { margin: 0 0 12px; font-size: 15px; display: flex; align-items: center; justify-content: space-between; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select, textarea, button {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 7px 10px; font-size: 13px; font-family: inherit;
    }
    textarea { width: 100%; min-height: 110px; font-family: ui-monospace, monospace; }
    button { cursor: pointer; font-weight: 600; }
    button.primary { background: var(--accent); color: #0d1117; border-color: var(--accent); }
    button.danger { color: var(--red); border-color: var(--red); }
    button.tab-active { background: var(--accent); color: #0d1117; border-color: var(--accent); }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; }
    code { background: var(--bg); padding: 2px 5px; border-radius: 4px; font-size: 12px; }
    .muted { color: var(--muted); font-size: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
    #status { font-size: 13px; color: var(--green); }
    #status.err { color: var(--red); }
    pre { background: var(--bg); padding: 10px; border-radius: 6px; overflow: auto; max-height: 280px; font-size: 12px; margin: 0; }
  </style>
</head>
<body>
  <header>
    <h1>Admin Console</h1>
    <div class="row">
      <input id="tokenInput" type="password" placeholder="Admin token (if not via CF Access)" style="width:240px" />
      <button id="tokenConnectBtn" class="primary" onclick="saveTokenAndReload()">Connect</button>
      <button onclick="syncTelegramCommands()">Sync Telegram Menu</button>
      <span id="authBadge" class="badge">disconnected</span>
    </div>
  </header>

  <main>
    <div id="status"></div>

    <div class="grid-2">
      <section>
        <h2>Allowlist & Memberships <button onclick="loadDirectory()">Refresh</button></h2>
        <div class="row" style="margin-bottom:10px">
          <input id="newKey" placeholder="telegram:123456" />
          <input id="newFamily" placeholder="hartley" style="width:110px" />
          <select id="newRole"><option value="member">member</option><option value="admin">admin</option><option value="child">child</option></select>
          <button class="primary" onclick="addMember()">Add / Update</button>
        </div>
        <div id="membersBox" class="muted">Connect to load directory...</div>
      </section>

      <section>
        <h2>DM Pairing & One-Time Invites</h2>
        <div class="row" style="margin-bottom:10px">
          <input id="invFamily" value="hartley" style="width:110px" />
          <select id="invRole"><option value="member">member</option><option value="admin">admin</option><option value="child">child</option></select>
          <button class="primary" onclick="createInvite()">Generate /join Code</button>
        </div>
        <div id="invitesBox" class="muted">No active invites.</div>
        <h3 style="font-size:13px;margin:14px 0 6px">Pending /pair Requests</h3>
        <div id="pairingsBox" class="muted">No pending pairing requests.</div>
      </section>
    </div>

    <section>
      <h2>
        Household Inspector
        <span class="row">
          <input id="inspectFamily" value="hartley" style="width:130px" />
          <button class="primary" onclick="loadHousehold()">Inspect</button>
          <select id="approvalMode" onchange="changeMode()">
            <option value="smart">Mode: smart</option>
            <option value="strict">Mode: strict</option>
            <option value="relaxed">Mode: relaxed</option>
          </select>
        </span>
      </h2>

      <div class="grid-2" style="margin-bottom:14px">
        <div>
          <div class="muted" style="margin-bottom:4px">Living Household Profile (HOUSEHOLD.md)</div>
          <textarea id="profileText" placeholder="No living household profile yet..."></textarea>
          <div class="row" style="margin-top:6px">
            <button class="primary" onclick="saveProfile()">Save Profile</button>
          </div>
        </div>
        <div>
          <div class="muted" style="margin-bottom:4px">BYOK AI Provider (Encrypted AES-256-GCM) <span id="aiKeyBadge" class="badge">default</span></div>
          <div class="row" style="margin-bottom:6px">
            <select id="aiProvider">
              <option value="google">Google Gemini</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="openai">OpenAI</option>
              <option value="openrouter">OpenRouter</option>
              <option value="ollama">Ollama / Local</option>
            </select>
            <input id="aiModel" placeholder="Model (blank = default)" style="flex:1;min-width:160px" />
          </div>
          <div class="row" style="margin-bottom:6px">
            <input id="aiKey" type="password" placeholder="API key (leave blank to keep existing)" style="flex:1;min-width:180px" />
            <input id="aiBaseUrl" placeholder="Base URL (optional, e.g. CF AI Gateway)" style="flex:1;min-width:180px" />
          </div>
          <div class="row" style="margin-bottom:12px">
            <button class="primary" onclick="saveAiConfig()">Save BYOK</button>
            <button class="danger" onclick="resetAiConfig()">Reset to Default</button>
          </div>

          <div class="muted" style="margin-bottom:4px">Graph Hygiene &amp; Playbooks</div>
          <div class="row" style="margin-bottom:8px">
            <input id="dupId" placeholder="duplicateId" />
            <input id="canonId" placeholder="canonicalId" />
            <button onclick="mergeNodes()">Merge</button>
            <button class="primary" onclick="runGraphHygiene()">Run Hygiene Scan</button>
          </div>
          <div id="hygieneBox" class="muted" style="margin-bottom:8px"></div>
          <div id="playbooksBox" class="muted">No playbooks loaded.</div>
        </div>
      </div>

      <div style="margin-bottom:14px">
        <div class="muted" style="margin-bottom:6px">Household TODOs (<span id="todoCount">0</span>)</div>
        <div id="todoFilterTabs" class="row" style="margin-bottom:8px">
          <button class="tab-active" onclick="setTodoFilter('all')">All</button>
          <button onclick="setTodoFilter('shared')">Shared</button>
          <button onclick="setTodoFilter('done')">Done</button>
        </div>
        <div class="row" style="margin-bottom:8px">
          <input id="todoTitle" placeholder="Add a household TODO..." style="flex:2;min-width:180px" />
          <select id="todoAssignee" title="Assignee">
            <option value="">Shared</option>
          </select>
          <input id="todoDueDate" type="date" title="Optional due date" />
          <select id="todoRecurrencePreset" onchange="toggleTodoCustomRrule()" title="Recurrence">
            <option value="">One-off</option>
            <option value="FREQ=DAILY">Daily</option>
            <option value="FREQ=WEEKLY">Weekly</option>
            <option value="FREQ=MONTHLY">Monthly</option>
            <option value="custom">Custom RRULE</option>
          </select>
          <input id="todoCustomRrule" placeholder="FREQ=WEEKLY;BYDAY=TH" style="display:none;width:170px" />
          <select id="todoPriority" title="Priority">
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
          <button class="primary" onclick="addTodo()">Add TODO</button>
        </div>
        <div id="todosBox" class="muted">Connect to load household TODOs...</div>
      </div>

      <div class="grid-2" style="margin-bottom:14px">
        <div>
          <div class="muted" style="margin-bottom:4px">Calendar Occurrences (Next 30d) (<span id="calCount">0</span>)</div>
          <div id="calendarBox" class="muted">Connect to load upcoming calendar...</div>
        </div>
        <div>
          <div class="muted" style="margin-bottom:4px">Live <code>.ics</code> Subscription Feed Tokens (Apple / Google Calendar)</div>
          <div class="row" style="margin-bottom:8px">
            <input id="feedLabel" placeholder="Feed label (e.g. Family Calendar)" style="flex:1;min-width:150px" />
            <select id="feedPreset">
              <option value="all">All Family (Events, Routines, Deadlines)</option>
              <option value="no-deadlines">No Deadlines (Events &amp; Routines)</option>
              <option value="events-only">Events Only</option>
            </select>
            <input id="feedPersonId" placeholder="Optional person:id" style="width:140px" />
            <button class="primary" onclick="mintCalendarFeed()">Mint .ics Link</button>
          </div>
          <div id="feedsBox" class="muted">No active feed tokens.</div>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:14px">
        <div>
          <div class="muted" style="margin-bottom:4px">Inbound Email Routes (Cloudflare Email Routing)</div>
          <div class="row" style="margin-bottom:8px">
            <input id="emailRouteAddr" placeholder="hartley@yourdomain.com" style="flex:1;min-width:180px" />
            <input id="emailRouteLabel" placeholder="Label (optional)" style="width:130px" />
            <button class="primary" onclick="addEmailRoute()">Bind Address</button>
          </div>
          <div id="emailRoutesBox" class="muted">No inbound email addresses bound.</div>
        </div>
        <div>
          <div class="muted" style="margin-bottom:4px">Approved Email Senders (<code>exact@addr</code> or <code>@domain</code>)</div>
          <div class="row" style="margin-bottom:8px">
            <input id="emailAllowPattern" placeholder="parent@gmail.com or @school.org.uk" style="flex:1;min-width:180px" />
            <input id="emailAllowLabel" placeholder="Label (optional)" style="width:130px" />
            <button class="primary" onclick="addEmailAllowlist()">Allow Sender</button>
          </div>
          <div id="emailAllowBox" class="muted">No approved senders (all inbound emails dropped).</div>
          <div id="recentEmailsBox" class="muted" style="margin-top:8px"></div>
        </div>
      </div>

      <div style="margin-bottom:14px">
        <div class="muted" style="margin-bottom:4px">MCP Server Tokens (Streamable HTTP <code>POST /mcp</code> — Antigravity, Cursor, Claude Desktop)</div>
        <div class="row" style="margin-bottom:8px">
          <input id="mcpLabel" placeholder="Client label (e.g. Robin Antigravity)" style="flex:1;min-width:180px" />
          <select id="mcpScope">
            <option value="read">read (query calendar, graph, SQL, docs)</option>
            <option value="read-write">read-write (+ low-stakes &amp; Telegram-approved proposals)</option>
          </select>
          <button class="primary" onclick="mintMcpToken()">Mint MCP Token</button>
        </div>
        <pre id="mcpMintedBox" style="display:none;margin-bottom:8px"></pre>
        <div id="mcpTokensBox" class="muted">No active MCP tokens.</div>
      </div>

      <div style="margin-bottom:14px;padding:12px;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <div style="font-weight:600;font-size:13px">Security &amp; R2 Encryption Vault (Per-Household AES-256-GCM) <span id="vaultBadge" class="badge">—</span></div>
          <div class="row">
            <button onclick="migrateLegacyR2()">Encrypt Legacy Files</button>
            <label class="muted" style="display:flex;align-items:center;gap:4px">
              <input id="rotateReencrypt" type="checkbox" checked /> Re-encrypt &amp; prune old keys
            </label>
            <button class="primary" onclick="rotateHouseholdKey()">Rotate Key</button>
          </div>
        </div>
        <div id="vaultSummaryBox" class="muted" style="margin-bottom:8px">Inspect a household to view key status.</div>
        <div id="vaultKeysBox" class="muted" style="margin-bottom:10px"></div>
        <div style="padding-top:10px;border-top:1px solid var(--border)">
          <div class="muted" style="color:var(--red);font-weight:600;margin-bottom:6px">Danger Zone (Irreversible — Webapp Only)</div>
          <div class="row" style="margin-bottom:6px">
            <input id="shredConfirmInput" placeholder="Type SHRED <familyId>" style="width:210px" />
            <button class="danger" onclick="shredHouseholdFiles()">Shred R2 Files (Destroy Keys)</button>
            <input id="wipeConfirmInput" placeholder="Type WIPE <familyId>" style="width:210px" />
            <button class="danger" onclick="wipeEntireHousehold()">Wipe Entire Household</button>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div>
          <div class="muted" style="margin-bottom:4px">Graph Nodes (<span id="nodeCount">0</span>)</div>
          <div id="nodesBox" class="muted">—</div>
        </div>
        <div>
          <div class="muted" style="margin-bottom:4px">Audit Trail & Episodes</div>
          <pre id="auditBox">—</pre>
        </div>
      </div>
    </section>
  </main>

  <script>
    const tokenEl = document.getElementById("tokenInput");
    tokenEl.value = sessionStorage.getItem("kinbrain_admin_token") || "";

    function setStatus(msg, isErr = false) {
      const el = document.getElementById("status");
      el.textContent = msg;
      el.className = isErr ? "err" : "";
    }

    async function api(path, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      const tok = sessionStorage.getItem("kinbrain_admin_token");
      if (tok) headers["Authorization"] = "Bearer " + tok;
      if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }

    async function saveTokenAndReload() {
      sessionStorage.setItem("kinbrain_admin_token", tokenEl.value.trim());
      await Promise.all([loadDirectory(), loadHousehold()]);
    }

    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
    }

    async function loadDirectory() {
      try {
        const d = await api("/admin/api/directory");
        const badge = document.getElementById("authBadge");
        if (d.authMethod === "cf-access") {
          badge.textContent = "CF Access: " + (d.actor || "verified");
          badge.className = "badge ok";
          tokenEl.style.display = "none";
          document.getElementById("tokenConnectBtn").style.display = "none";
          sessionStorage.removeItem("kinbrain_admin_token");
        } else {
          badge.textContent = "connected (" + (d.authMethod || "ok") + ")";
          badge.className = "badge ok";
        }

        const rows = d.memberships.map((m) =>
          "<tr><td><code>" + esc(m.key) + "</code><div class='muted'>" + esc(m.record.label || "") + "</div></td>" +
          "<td>" + esc(m.record.familyId) + "</td>" +
          "<td>" + esc(m.record.role) + "</td>" +
          "<td><span class='badge " + (m.record.status === "active" ? "ok" : "err") + "'>" + esc(m.record.status) + "</span></td>" +
          "<td><button class='danger' onclick=\\"toggleStatus('" + esc(m.key) + "','" + esc(m.record.familyId) + "','" + esc(m.record.role) + "','" + (m.record.status === "active" ? "revoked" : "active") + "')\\">" + (m.record.status === "active" ? "Revoke" : "Restore") + "</button></td></tr>"
        ).join("");
        document.getElementById("membersBox").innerHTML = rows
          ? "<table><thead><tr><th>Key</th><th>Family</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>" + rows + "</tbody></table>"
          : "<div class='muted'>No members configured.</div>";

        document.getElementById("invitesBox").innerHTML = d.activeInvites.length
          ? d.activeInvites.map((i) => "<div><code>/join " + esc(i.code) + "</code> — " + esc(i.familyId) + " (" + esc(i.role) + ")</div>").join("")
          : "<div class='muted'>No active invite codes.</div>";

        document.getElementById("pairingsBox").innerHTML = d.pendingPairings.length
          ? d.pendingPairings.map((p) =>
              "<div class='row' style='margin-bottom:6px'><code>" + esc(p.code) + "</code> " + esc(p.senderName) + " (" + esc(p.routingKey) + ") " +
              "<button class='primary' onclick=\\"approvePair('" + esc(p.code) + "','" + esc(p.requestedFamilyId || "hartley") + "','member')\\">Approve</button>" +
              "<button class='danger' onclick=\\"rejectPair('" + esc(p.code) + "')\\">Reject</button></div>"
            ).join("")
          : "<div class='muted'>No pending pairing requests.</div>";
        setStatus("Directory refreshed.");
      } catch (e) {
        document.getElementById("authBadge").textContent = "auth required";
        document.getElementById("authBadge").className = "badge err";
        setStatus(e.message, true);
      }
    }

    async function addMember() {
      try {
        await api("/admin/api/members", {
          method: "POST",
          body: JSON.stringify({
            routingKey: document.getElementById("newKey").value.trim(),
            familyId: document.getElementById("newFamily").value.trim(),
            role: document.getElementById("newRole").value,
            status: "active",
          }),
        });
        await loadDirectory();
      } catch (e) { setStatus(e.message, true); }
    }

    async function toggleStatus(routingKey, familyId, role, status) {
      try {
        await api("/admin/api/members", {
          method: "POST",
          body: JSON.stringify({ routingKey, familyId, role, status }),
        });
        await loadDirectory();
      } catch (e) { setStatus(e.message, true); }
    }

    async function createInvite() {
      try {
        const res = await api("/admin/api/invites", {
          method: "POST",
          body: JSON.stringify({
            familyId: document.getElementById("invFamily").value.trim(),
            role: document.getElementById("invRole").value,
          }),
        });
        setStatus("Created invite: /join " + res.invite.code);
        await loadDirectory();
      } catch (e) { setStatus(e.message, true); }
    }

    async function approvePair(code, familyId, role) {
      try {
        await api("/admin/api/pairings/approve", {
          method: "POST",
          body: JSON.stringify({ code, familyId, role }),
        });
        setStatus("Approved " + code);
        await loadDirectory();
      } catch (e) { setStatus(e.message, true); }
    }

    async function rejectPair(code) {
      try {
        await api("/admin/api/pairings/reject", {
          method: "POST",
          body: JSON.stringify({ code }),
        });
        setStatus("Rejected " + code);
        await loadDirectory();
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadHousehold() {
      const fam = document.getElementById("inspectFamily").value.trim();
      if (!fam) return;
      try {
        const h = await api("/admin/api/household/" + encodeURIComponent(fam));
        document.getElementById("approvalMode").value = h.approval_mode || "smart";
        const hhProf = (h.profiles || []).find((p) => p.key === "household");
        document.getElementById("profileText").value = hhProf ? hhProf.content : "";
        document.getElementById("nodeCount").textContent = String((h.nodes || []).length);

        const ai = h.ai_config || { provider: "google", model: "", hasCustomKey: false };
        document.getElementById("aiProvider").value = ai.provider || "google";
        document.getElementById("aiModel").value = ai.model || "";
        document.getElementById("aiBaseUrl").value = ai.baseUrl || "";
        document.getElementById("aiKey").value = "";
        const aiBadge = document.getElementById("aiKeyBadge");
        if (ai.hasCustomKey) {
          aiBadge.textContent = "BYOK: " + (ai.keyHint || "encrypted");
          aiBadge.className = "badge ok";
        } else {
          aiBadge.textContent = "default key";
          aiBadge.className = "badge";
        }

        const nodeRows = (h.nodes || []).slice(0, 40).map((n) =>
          "<tr><td><span class='badge'>" + esc(n.type) + "</span></td><td><code>" + esc(n.id) + "</code><div>" + esc(n.label) + "</div></td>" +
          "<td><button class='danger' onclick=\\"deleteNode('" + esc(n.id) + "')\\">Del</button></td></tr>"
        ).join("");
        document.getElementById("nodesBox").innerHTML = nodeRows
          ? "<table><tbody>" + nodeRows + "</tbody></table>"
          : "<div class='muted'>No nodes yet.</div>";

        const pbList = (h.playbooks || []).map((p) =>
          "<div><code>" + esc(p.slug) + "</code> — " + esc(p.title) + " (v" + p.version + ", used " + p.use_count + "x)</div>"
        ).join("");
        document.getElementById("playbooksBox").innerHTML = pbList || "<div class='muted'>No playbooks yet.</div>";

        document.getElementById("auditBox").textContent = JSON.stringify(
          {
            episodes: (h.episodes || []).slice(0, 5),
            audit_log: (h.audit_log || []).slice(0, 15),
          },
          null,
          2
        );
        updateTodoPeople((h.nodes || []).filter((n) => n.type === "Person"));
        await Promise.all([loadTodos(fam), loadCalendarAndFeeds(fam), loadEmailIngestion(fam), loadMcpTokens(fam), loadVaultStatus(fam)]);
      } catch (e) { setStatus(e.message, true); }
    }

    let todoFilter = "all";
    let todoPeople = [];

    function escJsArg(s) {
      return encodeURIComponent(String(s ?? "")).replace(/'/g, "%27");
    }

    function updateTodoPeople(personNodes) {
      todoPeople = (personNodes || []).slice().sort((a, b) => String(a.label || a.id).localeCompare(String(b.label || b.id)));
      if (todoFilter !== "all" && todoFilter !== "shared" && todoFilter !== "done" && !todoPeople.some((p) => p.id === todoFilter)) {
        todoFilter = "all";
      }
      const sel = document.getElementById("todoAssignee");
      const prev = sel.value;
      sel.innerHTML = "<option value=''>Shared</option>" + todoPeople.map((p) =>
        "<option value='" + esc(p.id) + "'>" + esc(p.label || p.id) + "</option>"
      ).join("");
      if (prev && todoPeople.some((p) => p.id === prev)) {
        sel.value = prev;
      }
      renderTodoFilterTabs();
    }

    function renderTodoFilterTabs() {
      const tabs = [
        { key: "all", label: "All" },
        { key: "shared", label: "Shared" },
        ...todoPeople.map((p) => ({ key: p.id, label: p.label || p.id })),
        { key: "done", label: "Done" },
      ];
      document.getElementById("todoFilterTabs").innerHTML = tabs.map((t) =>
        "<button class='" + (todoFilter === t.key ? "tab-active" : "") + "' onclick=\\"setTodoFilter(decodeURIComponent('" + escJsArg(t.key) + "'))\\">" + esc(t.label) + "</button>"
      ).join("");
    }

    async function setTodoFilter(nextFilter) {
      todoFilter = nextFilter;
      renderTodoFilterTabs();
      const fam = document.getElementById("inspectFamily").value.trim();
      if (fam) await loadTodos(fam);
    }

    function toggleTodoCustomRrule() {
      const preset = document.getElementById("todoRecurrencePreset").value;
      document.getElementById("todoCustomRrule").style.display = preset === "custom" ? "inline-block" : "none";
    }

    async function loadTodos(fam) {
      try {
        const params = new URLSearchParams();
        if (todoFilter === "done") {
          params.set("status", "done");
        } else {
          params.set("status", "open");
          if (todoFilter === "shared") {
            params.set("assignee", "shared");
          } else if (todoFilter !== "all") {
            params.set("assignee", todoFilter);
          }
        }
        const data = await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos?" + params.toString());
        const todos = data.todos || [];
        document.getElementById("todoCount").textContent = String(todos.length);
        const rows = todos.map((t) => {
          const assigneeBadge = "<span class='badge'>" + esc(t.assignee_label || (t.assignee_person_id ? t.assignee_person_id : "Shared")) + "</span>";
          const prioBadge = t.priority === "high" ? " <span class='badge warn'>high</span>" : "";
          const overdueBadge = t.overdue ? " <span class='badge err'>overdue " + esc(t.days_overdue) + "d</span>" : "";
          const metaParts = [];
          if (t.due_date) metaParts.push("Due " + esc(t.due_date));
          if (t.rrule) metaParts.push("Repeats: " + esc(t.rrule));
          if (t.notes) metaParts.push(esc(t.notes));
          const safeIdArg = escJsArg(t.id);
          const actions = t.status === "open"
            ? "<button class='primary' onclick=\\"completeTodo(decodeURIComponent('" + safeIdArg + "'))\\">Done</button>" +
              (t.rrule ? "<button onclick=\\"skipTodo(decodeURIComponent('" + safeIdArg + "'))\\">Skip</button>" : "") +
              "<button class='danger' onclick=\\"deleteTodoItem(decodeURIComponent('" + safeIdArg + "'))\\">Delete</button>"
            : "<button onclick=\\"reopenTodo(decodeURIComponent('" + safeIdArg + "'))\\">Reopen</button>" +
              "<button class='danger' onclick=\\"deleteTodoItem(decodeURIComponent('" + safeIdArg + "'),true)\\">Delete</button>";
          return "<tr><td>" + assigneeBadge + prioBadge + overdueBadge + "</td>" +
            "<td><strong>" + esc(t.title) + "</strong>" + (metaParts.length ? "<div class='muted'>" + metaParts.join(" · ") + "</div>" : "") + "</td>" +
            "<td><span class='row'>" + actions + "</span></td></tr>";
        }).join("");
        document.getElementById("todosBox").innerHTML = rows
          ? "<table><tbody>" + rows + "</tbody></table>"
          : "<div class='muted'>No TODOs in this view.</div>";
      } catch (e) {
        document.getElementById("todosBox").innerHTML = "<div class='muted'>Unable to load TODOs: " + esc(e.message) + "</div>";
      }
    }

    async function addTodo() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const title = document.getElementById("todoTitle").value.trim();
      if (!title) { setStatus("Enter a TODO title first.", true); return; }
      const assigneeVal = document.getElementById("todoAssignee").value;
      const dueVal = document.getElementById("todoDueDate").value.trim();
      const preset = document.getElementById("todoRecurrencePreset").value;
      const rrule = preset === "custom" ? document.getElementById("todoCustomRrule").value.trim() : preset;
      const priority = document.getElementById("todoPriority").value;
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos", {
          method: "POST",
          body: JSON.stringify({
            title,
            assignee_person_id: assigneeVal || null,
            due_date: dueVal || null,
            rrule: rrule || null,
            priority,
          }),
        });
        document.getElementById("todoTitle").value = "";
        document.getElementById("todoDueDate").value = "";
        document.getElementById("todoRecurrencePreset").value = "";
        document.getElementById("todoCustomRrule").value = "";
        document.getElementById("todoCustomRrule").style.display = "none";
        document.getElementById("todoPriority").value = "normal";
        setStatus("Added TODO: " + title);
        if (todoFilter === "done") {
          todoFilter = "all";
          renderTodoFilterTabs();
        }
        await loadTodos(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function completeTodo(todoId) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos/" + encodeURIComponent(todoId) + "/complete", {
          method: "POST",
        });
        setStatus("Completed TODO " + todoId);
        await loadTodos(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function skipTodo(todoId) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos/" + encodeURIComponent(todoId) + "/skip", {
          method: "POST",
        });
        setStatus("Skipped occurrence for " + todoId);
        await loadTodos(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function reopenTodo(todoId) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos/" + encodeURIComponent(todoId) + "/reopen", {
          method: "POST",
        });
        setStatus("Reopened TODO " + todoId);
        await loadTodos(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function deleteTodoItem(todoId, hard = false) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/todos/" + encodeURIComponent(todoId) + (hard ? "?hard=true" : ""), {
          method: "DELETE",
        });
        setStatus((hard ? "Deleted" : "Cancelled") + " TODO " + todoId);
        await loadTodos(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function syncTelegramCommands() {
      try {
        const res = await api("/admin/api/telegram/sync-commands", {
          method: "POST",
        });
        setStatus("Synced " + res.count + " Telegram slash commands.");
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadMcpTokens(fam) {
      try {
        const data = await api("/admin/api/household/" + encodeURIComponent(fam) + "/mcp/tokens");
        const tokens = data.tokens || [];
        document.getElementById("mcpTokensBox").innerHTML = tokens.length
          ? tokens.map((t) =>
              "<div class='row' style='margin-bottom:4px;justify-content:space-between'>" +
              "<span><code>" + esc(t.tokenPrefix) + "…</code> — <strong>" + esc(t.label) + "</strong> <span class='badge'>" + esc(t.scope) + "</span></span>" +
              "<button class='danger' onclick=\\"revokeMcpToken('" + esc(t.tokenHash) + "')\\">Revoke</button></div>"
            ).join("")
          : "<div class='muted'>No active MCP tokens. Endpoint: <code>" + esc(data.endpointUrl || "/mcp") + "</code></div>";
      } catch (e) {
        document.getElementById("mcpTokensBox").innerHTML = "<div class='muted'>Unable to load MCP tokens: " + esc(e.message) + "</div>";
      }
    }

    async function mintMcpToken() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const label = document.getElementById("mcpLabel").value.trim() || "MCP Client";
      const scope = document.getElementById("mcpScope").value;
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/mcp/tokens", {
          method: "POST",
          body: JSON.stringify({ label, scope }),
        });
        const box = document.getElementById("mcpMintedBox");
        box.style.display = "block";
        box.textContent = "Copy now (shown once):\\n" + JSON.stringify(res.clientConfig, null, 2);
        document.getElementById("mcpLabel").value = "";
        setStatus("Minted " + scope + " MCP token for " + label + " (copy config below).");
        await loadMcpTokens(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function revokeMcpToken(tokenHash) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/mcp/tokens", {
          method: "DELETE",
          body: JSON.stringify({ tokenHash }),
        });
        setStatus("Revoked MCP token.");
        await loadMcpTokens(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadEmailIngestion(fam) {
      try {
        const data = await api("/admin/api/household/" + encodeURIComponent(fam) + "/email");
        const routes = data.inboundRoutes || [];
        document.getElementById("emailRoutesBox").innerHTML = routes.length
          ? routes.map((r) =>
              "<div class='row' style='margin-bottom:4px;justify-content:space-between'>" +
              "<span><code>" + esc(r.address) + "</code>" + (r.label ? " — " + esc(r.label) : "") + "</span>" +
              "<button class='danger' onclick=\\"removeEmailRoute('" + esc(r.address) + "')\\">Remove</button></div>"
            ).join("")
          : "<div class='muted'>No inbound email addresses bound.</div>";

        const allowlist = data.allowlist || [];
        document.getElementById("emailAllowBox").innerHTML = allowlist.length
          ? allowlist.map((a) =>
              "<div class='row' style='margin-bottom:4px;justify-content:space-between'>" +
              "<span><code>" + esc(a.pattern) + "</code>" + (a.label ? " — " + esc(a.label) : "") + "</span>" +
              "<button class='danger' onclick=\\"removeEmailAllowlist('" + esc(a.pattern) + "')\\">Remove</button></div>"
            ).join("")
          : "<div class='muted'>No approved senders (all inbound emails dropped).</div>";

        const recent = data.recentEmails || [];
        document.getElementById("recentEmailsBox").innerHTML = recent.length
          ? "<div class='muted' style='margin-bottom:4px'>Recent Inbound Emails:</div>" +
            recent.slice(0, 5).map((e) =>
              "<div style='font-size:12px'><code>" + esc(e.status) + "</code> " + esc(e.subject) + " <span class='muted'>(" + esc(e.sender) + ", " + e.attachment_count + " att)</span></div>"
            ).join("")
          : "";
      } catch (e) {
        document.getElementById("emailRoutesBox").innerHTML = "<div class='muted'>Unable to load email config: " + esc(e.message) + "</div>";
      }
    }

    async function addEmailRoute() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const address = document.getElementById("emailRouteAddr").value.trim();
      const label = document.getElementById("emailRouteLabel").value.trim() || undefined;
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/email/routes", {
          method: "POST",
          body: JSON.stringify({ address, label }),
        });
        document.getElementById("emailRouteAddr").value = "";
        document.getElementById("emailRouteLabel").value = "";
        setStatus("Bound inbound email route: " + address);
        await loadEmailIngestion(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function removeEmailRoute(address) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/email/routes/" + encodeURIComponent(address), {
          method: "DELETE",
        });
        setStatus("Removed inbound email route: " + address);
        await loadEmailIngestion(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function addEmailAllowlist() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const pattern = document.getElementById("emailAllowPattern").value.trim();
      const label = document.getElementById("emailAllowLabel").value.trim() || undefined;
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/email/allowlist", {
          method: "POST",
          body: JSON.stringify({ pattern, label }),
        });
        document.getElementById("emailAllowPattern").value = "";
        document.getElementById("emailAllowLabel").value = "";
        setStatus("Approved email sender: " + pattern);
        await loadEmailIngestion(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function removeEmailAllowlist(pattern) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/email/allowlist/" + encodeURIComponent(pattern), {
          method: "DELETE",
        });
        setStatus("Removed approved email sender: " + pattern);
        await loadEmailIngestion(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadCalendarAndFeeds(fam) {
      try {
        const [cal, feedData] = await Promise.all([
          api("/admin/api/household/" + encodeURIComponent(fam) + "/calendar"),
          api("/admin/api/household/" + encodeURIComponent(fam) + "/calendar/feeds"),
        ]);
        const occs = cal.occurrences || [];
        document.getElementById("calCount").textContent = String(occs.length);
        const calRows = occs.slice(0, 20).map((o) =>
          "<tr><td><span class='badge'>" + esc(o.kind) + "</span></td>" +
          "<td><strong>" + esc(o.title) + "</strong><div class='muted'>" + esc(o.start_at) + (o.location ? " @ " + esc(o.location) : "") + "</div></td>" +
          "<td><button class='danger' onclick=\\"deleteCalendarEvent('" + esc(o.event_id) + "')\\">Del</button></td></tr>"
        ).join("");
        document.getElementById("calendarBox").innerHTML = calRows
          ? "<table><tbody>" + calRows + "</tbody></table>"
          : "<div class='muted'>No upcoming calendar entries in the next 30 days.</div>";

        const feeds = feedData.feeds || [];
        document.getElementById("feedsBox").innerHTML = feeds.length
          ? feeds.map((f) =>
              "<div class='row' style='margin-bottom:6px;justify-content:space-between'>" +
              "<div><strong>" + esc(f.label) + "</strong> <span class='muted'>(" + esc(f.personId || "all") + " / " + esc((f.kinds || ["all"]).join(",")) + ")</span><div><code>" + esc(f.subscribeUrl) + "</code></div></div>" +
              "<span class='row'><button onclick=\\"copyFeedUrl('" + esc(f.subscribeUrl) + "')\\">Copy URL</button><button class='danger' onclick=\\"revokeCalendarFeed('" + esc(f.token) + "')\\">Revoke</button></span></div>"
            ).join("")
          : "<div class='muted'>No active .ics feed tokens.</div>";
      } catch (e) {
        document.getElementById("calendarBox").innerHTML = "<div class='muted'>Unable to load calendar: " + esc(e.message) + "</div>";
      }
    }

    async function mintCalendarFeed() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const preset = document.getElementById("feedPreset").value;
      const personId = document.getElementById("feedPersonId").value.trim() || undefined;
      const label = document.getElementById("feedLabel").value.trim() || (preset === "no-deadlines" ? "Family (No Deadlines)" : "Family Calendar");
      const kinds = preset === "no-deadlines" ? ["event", "routine"] : preset === "events-only" ? ["event"] : undefined;
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/calendar/feeds", {
          method: "POST",
          body: JSON.stringify({ label, personId, kinds }),
        });
        setStatus("Minted .ics feed: " + res.subscribeUrl);
        await loadCalendarAndFeeds(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function revokeCalendarFeed(token) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/calendar/feeds", {
          method: "DELETE",
          body: JSON.stringify({ token }),
        });
        setStatus("Revoked .ics feed token.");
        await loadCalendarAndFeeds(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function deleteCalendarEvent(eventId) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/calendar/" + encodeURIComponent(eventId), {
          method: "DELETE",
        });
        setStatus("Deleted calendar entry " + eventId);
        await loadCalendarAndFeeds(fam);
      } catch (e) { setStatus(e.message, true); }
    }

    async function copyFeedUrl(url) {
      try {
        await navigator.clipboard.writeText(url);
        setStatus("Copied .ics URL to clipboard.");
      } catch {
        setStatus("Copy manually: " + url);
      }
    }

    async function changeMode() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/mode", {
          method: "POST",
          body: JSON.stringify({ mode: document.getElementById("approvalMode").value }),
        });
        setStatus("Updated approval mode.");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function saveProfile() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/profile", {
          method: "POST",
          body: JSON.stringify({ key: "household", content: document.getElementById("profileText").value }),
        });
        setStatus("Saved household profile.");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function saveAiConfig() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        const payload = {
          provider: document.getElementById("aiProvider").value,
          model: document.getElementById("aiModel").value.trim() || undefined,
          apiKey: document.getElementById("aiKey").value.trim() || undefined,
          baseUrl: document.getElementById("aiBaseUrl").value.trim() || undefined,
        };
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/ai-config", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setStatus("Saved BYOK config (" + res.config.provider + " / " + res.config.model + ").");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function resetAiConfig() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/ai-config", {
          method: "DELETE",
        });
        setStatus("Reset AI provider to default (" + res.config.provider + " / " + res.config.model + ").");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function mergeNodes() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/merge", {
          method: "POST",
          body: JSON.stringify({
            duplicateId: document.getElementById("dupId").value.trim(),
            canonicalId: document.getElementById("canonId").value.trim(),
          }),
        });
        setStatus("Merged nodes.");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function runGraphHygiene() {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/hygiene/run", {
          method: "POST",
        });
        const r = res.report;
        document.getElementById("hygieneBox").textContent =
          "Hygiene scan (" + r.scannedAt.slice(0, 10) + "): " +
          r.duplicateMerges.length + " duplicate node(s), " +
          (r.duplicateCalendarEvents ? r.duplicateCalendarEvents.length : 0) + " duplicate event(s), " +
          r.expiredEvents.length + " expired event(s), " +
          r.overdueTasks.length + " overdue task(s), " +
          r.expiringWarranties.length + " expiring warranty/renewal(s) — staged " +
          res.stagedCount + " approval card(s).";
        setStatus("Graph hygiene scan complete (staged " + res.stagedCount + ").");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function loadVaultStatus(fam) {
      try {
        const v = await api("/admin/api/household/" + encodeURIComponent(fam) + "/security/vault");
        const badge = document.getElementById("vaultBadge");
        if (v.activeVersion > 0) {
          badge.textContent = "active v" + v.activeVersion;
          badge.className = "badge ok";
        } else if (v.shredCount > 0) {
          badge.textContent = "shredded";
          badge.className = "badge err";
        } else {
          badge.textContent = "uninitialized (auto on upload)";
          badge.className = "badge warn";
        }
        document.getElementById("vaultSummaryBox").innerHTML =
          "Encrypted docs: <b>" + v.encryptedDocs + "</b> · " +
          "Legacy unencrypted docs: <b>" + v.legacyUnencryptedDocs + "</b> · " +
          "Shredded docs: <b>" + v.shreddedDocs + "</b>" +
          (v.shreddedAt ? " · Last shred: <code>" + esc(v.shreddedAt.slice(0, 19)) + "</code>" : "");
        const keyRows = (v.keys || []).map((k) =>
          "<tr><td><code>v" + k.version + "</code></td><td><code>" + esc(k.fingerprint) + "</code></td>" +
          "<td><span class='badge " + (k.status === "active" ? "ok" : "warn") + "'>" + esc(k.status) + "</span></td>" +
          "<td>" + esc((k.createdAt || "").slice(0, 19)) + "</td><td>" + esc(k.createdBy || "") + "</td></tr>"
        ).join("");
        document.getElementById("vaultKeysBox").innerHTML = keyRows
          ? "<table><thead><tr><th>Version</th><th>Fingerprint</th><th>Status</th><th>Created</th><th>By</th></tr></thead><tbody>" + keyRows + "</tbody></table>"
          : "<div class='muted'>No active DEKs yet (v" + v.nextVersion + " will be generated automatically on next upload or migration).</div>";
        document.getElementById("shredConfirmInput").placeholder = "Type SHRED " + fam;
        document.getElementById("wipeConfirmInput").placeholder = "Type WIPE " + fam;
      } catch (e) {
        document.getElementById("vaultSummaryBox").textContent = "Failed to load vault status: " + e.message;
      }
    }

    async function migrateLegacyR2() {
      const fam = document.getElementById("inspectFamily").value.trim();
      if (!fam) return;
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/security/migrate-r2", {
          method: "POST",
          body: JSON.stringify({ pruneRetired: false }),
        });
        setStatus("Migrated " + res.migratedCount + " legacy file(s) and re-encrypted " + res.reencryptedCount + " file(s) onto v" + res.activeVersion + ".");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function rotateHouseholdKey() {
      const fam = document.getElementById("inspectFamily").value.trim();
      if (!fam) return;
      const reencrypt = Boolean(document.getElementById("rotateReencrypt").checked);
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/security/rotate-key", {
          method: "POST",
          body: JSON.stringify({ reencryptExisting: reencrypt, pruneRetired: reencrypt }),
        });
        setStatus("Rotated to key v" + res.activeVersion + " (re-encrypted " + res.reencryptedCount + ", migrated " + res.migratedCount + ").");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function shredHouseholdFiles() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const confirmVal = document.getElementById("shredConfirmInput").value.trim();
      if (!fam) return;
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/security/shred-files", {
          method: "POST",
          body: JSON.stringify({ confirm: confirmVal }),
        });
        document.getElementById("shredConfirmInput").value = "";
        setStatus("Crypto-shredded " + res.destroyedKeyVersions.length + " key(s), deleted " + res.deletedR2Objects + " R2 object(s), marked " + res.affectedDocuments + " doc(s) shredded.");
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    async function wipeEntireHousehold() {
      const fam = document.getElementById("inspectFamily").value.trim();
      const confirmVal = document.getElementById("wipeConfirmInput").value.trim();
      if (!fam) return;
      try {
        const res = await api("/admin/api/household/" + encodeURIComponent(fam) + "/security/wipe-household", {
          method: "POST",
          body: JSON.stringify({ confirm: confirmVal }),
        });
        document.getElementById("wipeConfirmInput").value = "";
        setStatus("Wiped household " + fam + " (" + res.deletedR2Objects + " R2 objects, " + res.deletedKvKeys + " KV keys, " + res.tablesCleared + " SQLite tables cleared).");
        await Promise.all([loadDirectory(), loadHousehold()]);
      } catch (e) { setStatus(e.message, true); }
    }

    async function deleteNode(nodeId) {
      const fam = document.getElementById("inspectFamily").value.trim();
      try {
        await api("/admin/api/household/" + encodeURIComponent(fam) + "/node/" + encodeURIComponent(nodeId), {
          method: "DELETE",
        });
        setStatus("Deleted " + nodeId);
        await loadHousehold();
      } catch (e) { setStatus(e.message, true); }
    }

    // Attempt auto-connect (works seamlessly when behind Cloudflare Access)
    loadDirectory().then(loadHousehold);
  </script>
</body>
</html>`;
}
