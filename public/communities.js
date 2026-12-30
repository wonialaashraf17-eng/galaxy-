(() => {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  let activeCommunity = null;
  let searchTimer = null;
  const api = (url, options) => apiRequest(url, options);
  function card(c) {
    const joined = c.my_status === "active";
    const pending = c.my_status === "pending";
    const cover = c.cover_url && /^https:\/\//i.test(c.cover_url) ? `<img src="${esc(c.cover_url)}" alt="" loading="lazy">` : '<span class="gc-cover-mark">✦</span>';
    return `<article class="gc-card"><button class="gc-card-open" type="button" data-open-community="${esc(c.id)}"><div class="gc-cover">${cover}</div><div class="gc-card-copy"><div class="gc-card-title"><h3>${esc(c.name)}</h3><span class="gc-visibility">${c.visibility === "private" ? "Private" : "Public"}</span></div><p>${esc(c.description || "A place to connect and share with the community.")}</p><small>${Number(c.member_count || 0)} members</small></div></button><div class="gc-card-actions">${joined ? '<span class="gc-member-state">✓ Joined</span>' : pending ? '<span class="gc-member-state">Request pending</span>' : `<button class="primary-button" type="button" data-join-community="${esc(c.id)}">${c.visibility === "private" ? "Request to join" : "Join community"}</button>`}</div></article>`;
  }
  async function showCommunity() {
    activeCommunity = null;
    showScreen("Galaxy Communities", `<section class="gc-shell"><div class="gc-heading"><div><p class="section-hint">Find your people, share ideas and build something together.</p></div><button id="gcCreateOpen" class="primary-button" type="button">＋ Create</button></div><label class="gc-search"><span>⌕</span><input id="gcSearch" type="search" maxlength="80" placeholder="Search communities"></label><div class="gc-tabs"><button class="active" type="button" data-gc-tab="discover">Discover</button><button type="button" data-gc-tab="mine">Your communities</button></div><div id="gcResults" class="gc-grid" aria-live="polite">Loading communities…</div></section>`);
    document.getElementById("gcCreateOpen")?.addEventListener("click", createDialog);
    document.getElementById("gcSearch")?.addEventListener("input", e => {
      clearTimeout(searchTimer); const q = e.target.value.trim();
      searchTimer = setTimeout(() => loadCommunities(q, document.querySelector("[data-gc-tab].active")?.dataset.gcTab || "discover"), 220);
    });
    document.querySelectorAll("[data-gc-tab]").forEach(b => b.addEventListener("click", () => {
      document.querySelectorAll("[data-gc-tab]").forEach(x => x.classList.toggle("active", x === b));
      loadCommunities(document.getElementById("gcSearch")?.value.trim() || "", b.dataset.gcTab);
    }));
    await loadCommunities();
  }
  async function loadCommunities(q = "", tab = "discover") {
    const results = document.getElementById("gcResults"); if (!results) return;
    results.textContent = "Loading communities…";
    try {
      const data = await api("/api/communities" + (q ? "?q=" + encodeURIComponent(q) : ""));
      const list = tab === "mine" ? data.communities.filter(c => c.my_status === "active" || c.my_status === "pending") : data.communities;
      results.innerHTML = list.length ? list.map(card).join("") : '<p class="gc-empty">No communities found. Create one and invite people to join.</p>';
      results.querySelectorAll("[data-open-community]").forEach(b => b.addEventListener("click", () => openCommunity(b.dataset.openCommunity)));
      results.querySelectorAll("[data-join-community]").forEach(b => b.addEventListener("click", async () => {
        b.disabled = true;
        try { const r = await api(`/api/communities/${b.dataset.joinCommunity}/join`, { method: "POST" }); toast(r.message); await loadCommunities(q, tab); }
        catch (e) { toast(e.message); b.disabled = false; }
      }));
    } catch (e) { results.innerHTML = `<p class="gc-empty">${esc(e.message || "Could not load communities.")} <button id="gcRetry" type="button">Try again</button></p>`; results.querySelector("#gcRetry")?.addEventListener("click", () => loadCommunities(q, tab)); }
  }
  function createDialog() {
    const old = document.getElementById("gcDialog"); old?.remove();
    document.body.insertAdjacentHTML("beforeend", `<div class="gc-dialog-backdrop" id="gcDialog"><form class="gc-dialog" id="gcCreateForm"><button class="gc-dialog-close" type="button" aria-label="Close">×</button><p class="section-hint">START A COMMUNITY</p><h2>Create your community</h2><label>Name<input name="name" minlength="3" maxlength="60" required placeholder="e.g. Photography Uganda"></label><label>Description<textarea name="description" maxlength="500" rows="3" placeholder="What brings members together?"></textarea></label><label>Cover image URL (optional)<input name="cover_url" type="url" placeholder="https://…"></label><label>Privacy<select name="visibility"><option value="public">Public — anyone can join</option><option value="private">Private — members need approval</option></select></label><p class="gc-form-error" role="status"></p><button class="primary-button" type="submit">Create community</button></form></div>`);
    const dialog = document.getElementById("gcDialog");
    dialog.querySelector(".gc-dialog-close").onclick = () => dialog.remove();
    dialog.addEventListener("click", e => { if (e.target === dialog) dialog.remove(); });
    dialog.querySelector("form").onsubmit = async e => {
      e.preventDefault(); const form = e.currentTarget; const button = form.querySelector('[type="submit"]'); button.disabled = true;
      try { const values = Object.fromEntries(new FormData(form).entries()); const { community } = await api("/api/communities", { method: "POST", body: JSON.stringify(values) }); dialog.remove(); await openCommunity(community.id); }
      catch (error) { form.querySelector(".gc-form-error").textContent = error.message; button.disabled = false; }
    };
  }
  async function openCommunity(id) {
    activeCommunity = id;
    showScreen("Community", '<section class="gc-detail" id="gcDetail">Loading community…</section>');
    try {
      const data = await api("/api/communities/" + encodeURIComponent(id));
      if (activeCommunity !== id) return;
      const c = data.community; const joined = c.my_status === "active";
      const ownerTools = ["owner","admin","moderator"].includes(c.my_role);
      const cover = c.cover_url && /^https:\/\//i.test(c.cover_url) ? `<img src="${esc(c.cover_url)}" alt="">` : '<span>✦</span>';
      document.getElementById("gcDetail").innerHTML = `<button class="gc-back" id="gcBack" type="button">← Communities</button><header class="gc-detail-head"><div class="gc-detail-cover">${cover}</div><div class="gc-detail-info"><span class="gc-visibility">${c.visibility} community</span><h2>${esc(c.name)}</h2><p>${esc(c.description)}</p><small>${c.member_count} members</small></div><div class="gc-detail-actions">${joined ? (c.my_role === "owner" ? '<span class="gc-member-state">Owner</span>' : '<button id="gcLeave" class="secondary" type="button">Leave</button>') : c.my_status === "pending" ? '<span class="gc-member-state">Request pending</span>' : '<button id="gcJoin" class="primary-button" type="button">Request to join</button>'}${ownerTools ? '<button id="gcMembers" class="secondary" type="button">Manage members</button>' : ''}</div></header>${joined ? `<form id="gcPostForm" class="gc-post-form"><label for="gcPostBody">Start a discussion</label><textarea id="gcPostBody" name="body" maxlength="3000" rows="3" placeholder="Share an idea with your community…" required></textarea><div><small>Be respectful and keep it relevant.</small><button class="primary-button" type="submit">Publish</button></div></form>` : '<p class="gc-join-hint">Join this community to take part in discussions.</p>'}<div class="gc-discussions"><h3>Discussions</h3><div id="gcPosts">${data.posts.length ? data.posts.map(postCard).join("") : '<p class="gc-empty">No discussions yet.</p>'}</div></div>`;
      document.getElementById("gcBack").onclick = showCommunity;
      document.getElementById("gcJoin")?.addEventListener("click", async e => { e.currentTarget.disabled = true; try { const r = await api(`/api/communities/${id}/join`, {method:"POST"}); toast(r.message); await openCommunity(id); } catch(err) { toast(err.message); e.currentTarget.disabled=false; } });
      document.getElementById("gcLeave")?.addEventListener("click", async () => { if (!confirm("Leave this community?")) return; try { await api(`/api/communities/${id}/join`, {method:"DELETE"}); await showCommunity(); } catch(err) { toast(err.message); } });
      document.getElementById("gcPostForm")?.addEventListener("submit", async e => { e.preventDefault(); const form=e.currentTarget; const button=form.querySelector("button"); button.disabled=true; try { await api(`/api/communities/${id}/posts`,{method:"POST",body:JSON.stringify({body:form.elements.body.value})}); await openCommunity(id); } catch(err) { toast(err.message); button.disabled=false; } });
      document.getElementById("gcMembers")?.addEventListener("click", () => manageMembers(id));
    } catch (error) {
      const detail = document.getElementById("gcDetail");
      if (detail) detail.innerHTML = `<button class="gc-back" id="gcBack" type="button">← Communities</button><p class="gc-empty">${esc(error.message || "Could not open community.")}</p>`;
      document.getElementById("gcBack")?.addEventListener("click", showCommunity);
    }
  }
  function postCard(p) {
    const name = p.display_name || p.username || "Galaxy member";
    const photo = p.avatar_url && /^https:\/\//i.test(p.avatar_url) ? `<img src="${esc(p.avatar_url)}" alt="">` : '<span>✦</span>';
    return `<article class="gc-post"><div class="gc-post-author"><div class="gc-avatar">${photo}</div><div><strong>${esc(name)}</strong><small>@${esc(p.username)} · ${new Date(p.created_at).toLocaleString()}</small></div></div><p>${esc(p.body)}</p></article>`;
  }
  async function manageMembers(id) {
    try {
      const { members } = await api(`/api/communities/${id}/members`);
      const body = members.map(m => `<article class="gc-member"><div><strong>${esc(m.display_name || m.username)}</strong><small>@${esc(m.username)} · ${esc(m.role)} · ${esc(m.status)}</small></div>${m.status === "pending" ? `<button type="button" data-member-action="approve" data-user="${m.id}">Approve</button><button type="button" data-member-action="reject" data-user="${m.id}">Decline</button>` : m.role !== "owner" ? `<button type="button" data-member-action="remove" data-user="${m.id}">Remove</button>` : ""}</article>`).join("");
      document.body.insertAdjacentHTML("beforeend", `<div class="gc-dialog-backdrop" id="gcMembersDialog"><section class="gc-dialog"><button class="gc-dialog-close" type="button">×</button><h2>Community members</h2><div class="gc-member-list">${body || "No members yet."}</div></section></div>`);
      const dialog = document.getElementById("gcMembersDialog");
      dialog.querySelector(".gc-dialog-close").onclick = () => dialog.remove();
      dialog.querySelectorAll("[data-member-action]").forEach(b => b.onclick = async () => {
        b.disabled = true;
        try { await api(`/api/communities/${id}/members/${b.dataset.user}`, {method:"PATCH",body:JSON.stringify({action:b.dataset.memberAction})}); dialog.remove(); manageMembers(id); openCommunity(id); }
        catch(error) { toast(error.message); b.disabled=false; }
      });
    } catch(error) { toast(error.message); }
  }
  function toast(message) {
    if (typeof window.showMessage === "function") window.showMessage(message);
    else window.alert(message);
  }
  window.showCommunity = async () => {
    try { await api("/api/auth/me"); await showCommunity(); }
    catch (_) { showAccountForm("login", "community"); }
  };
})();