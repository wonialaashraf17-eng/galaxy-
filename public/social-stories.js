(() => {
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  async function mountGalaxyStories(){
    const root=document.querySelector(".welcome"),main=root&&root.querySelector(".social-layout main");
    if(!main||root.querySelector(".social-stories"))return;
    const section=document.createElement("section");section.className="social-stories";
    section.innerHTML='<div class="social-section-title"><b>Stories</b><small>Disappear after 24 hours</small></div><div class="social-story-row" id="socialStories"><button class="story-add" id="addStory">＋<small>Your Story</small></button></div><form id="storyForm" class="story-upload-form" hidden><input type="file" name="media" accept="image/*,video/mp4,video/webm,video/quicktime" required><input name="caption" maxlength="240" placeholder="Add a caption (optional)"><button type="submit">Share Story</button><button type="button" id="cancelStory">Cancel</button><small class="story-upload-status" role="status" aria-live="polite"></small></form><div class="story-viewer" id="storyViewer" hidden><button class="story-close">×</button><div class="story-viewer-content"></div><div class="story-viewer-footer"></div></div>';
    main.prepend(section);
    const form=section.querySelector("#storyForm"),viewer=section.querySelector("#storyViewer");
    // Keep the viewer directly under body so transformed app containers cannot constrain fixed positioning.
    document.body.appendChild(viewer);
    const add=async()=>{if(window.galaxySessionReady)await window.galaxySessionReady;if(!window.galaxyCurrentUser){showAccountForm("login");return;}form.hidden=false;};
    section.querySelector("#addStory").onclick=add;
    section.querySelector("#cancelStory").onclick=()=>{form.reset();form.hidden=true;};
    section.querySelector(".story-close").onclick=()=>viewer.hidden=true;
    // Stop native form navigation and keep the user informed throughout upload.
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!window.galaxyCurrentUser) { showAccountForm("login"); return; }
      const file = form.elements.namedItem("media")?.files?.[0];
      const status = form.querySelector(".story-upload-status");
      const button = form.querySelector("button[type=submit]");
      if (!file) { if (status) status.textContent = "Choose a photo or video first."; return; }
      const data = new FormData();
      data.append("media", file);
      data.append("caption", form.elements.namedItem("caption")?.value || "");
      button.disabled = true;
      button.textContent = "Uploading…";
      if (status) status.textContent = "Uploading your Story…";
      try {
        const response = await fetch("/api/social-feed/stories", { method: "POST", credentials: "include", body: data, cache: "no-store" });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Upload failed (" + response.status + ").");
        if (!result.story?.id) throw new Error("The server did not confirm the Story upload. Please try again.");
        if (status) status.textContent = "Story uploaded. Refreshing your Stories…";
        await load();
        form.reset();
        form.hidden = true;
      } catch (error) {
        console.error("Galaxy Story upload failed:", error);
        if (status) status.textContent = error.message || "Could not upload your Story. Please try again.";
      } finally {
        button.disabled = false;
        button.textContent = "Share Story";
      }
    });
    async function load(){try{const response=await fetch("/api/social-feed/stories",{credentials:"include"}),data=await response.json();if(!response.ok)throw new Error(data.error||"Could not load Stories.");const row=section.querySelector("#socialStories");row.innerHTML='<button class="story-add" id="addStory">＋<small>Your Story</small></button>'+(data.stories||[]).map((story,i)=>'<button class="story-avatar" data-story="'+i+'"><img src="'+esc(story.avatar_url||"")+'" alt=""><small>'+esc(story.display_name||story.username)+'</small></button>').join("");row.querySelector("#addStory").onclick=add;row.querySelectorAll("[data-story]").forEach(button=>button.onclick=()=>view(data.stories[+button.dataset.story]));}catch(error){
      console.error("Galaxy Stories load failed:", error);
      const row=section.querySelector("#socialStories");
      if(row){
        row.innerHTML='<button class="story-add" id="addStory">＋<small>Your Story</small></button><p class="story-load-error" role="status">Loading Stories failed. <button type="button" id="retryStories">Try again</button></p>';
        row.querySelector("#addStory").onclick=add;
        row.querySelector("#retryStories").onclick=load;
      }
    }}
    function view(story){
      viewer.querySelector(".story-viewer-content").innerHTML=story.media_type==="video"?'<video src="'+esc(story.media_url)+'" autoplay controls playsinline></video>':'<img src="'+esc(story.media_url)+'" alt="Story">';
      viewer.querySelector(".story-viewer-footer").innerHTML='<b>'+esc(story.display_name||story.username)+'</b><p>'+esc(story.caption||"")+'</p>'+
        (story.is_mine?'<div class="story-owner-tools"><button class="story-activity">View activity</button><button class="story-delete">Delete Story</button></div>':
        '<div class="story-interactions"><div class="story-reactions">'+["❤️","😂","😮","🔥","😢"].map(x=>'<button type="button" data-reaction="'+x+'">'+x+'</button>').join("")+'</div><form class="story-reply-form"><input name="body" maxlength="1000" placeholder="Reply to story…" required><button type="submit">Send</button></form><small class="story-feedback" aria-live="polite"></small></div>');
      viewer.hidden=false;
      if(window.galaxyCurrentUser)fetch("/api/social-feed/stories/"+story.id+"/view",{method:"POST",credentials:"include"}).catch(()=>{});
      viewer.querySelectorAll("[data-reaction]").forEach(button=>button.onclick=async()=>{const response=await fetch("/api/social-feed/stories/"+story.id+"/reaction",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({reaction:button.dataset.reaction})});const data=await response.json();viewer.querySelector(".story-feedback").textContent=response.ok?"Reaction sent.":(data.error||"Could not react.");});
      viewer.querySelector(".story-reply-form")?.addEventListener("submit",async e=>{e.preventDefault();const replyForm=e.currentTarget;const input=replyForm.elements.body;const response=await fetch("/api/social-feed/stories/"+story.id+"/replies",{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify({body:input.value})});const data=await response.json();viewer.querySelector(".story-feedback").textContent=response.ok?"Reply sent.":(data.error||"Could not send reply.");if(response.ok)replyForm.reset();});
      viewer.querySelector(".story-activity")?.addEventListener("click",async()=>{const response=await fetch("/api/social-feed/stories/"+story.id+"/activity",{credentials:"include"});const data=await response.json();if(!response.ok)return alert(data.error||"Could not load activity.");alert("Views: "+data.viewers.length+"\n"+data.viewers.map(x=>x.display_name||x.username).join("\n")+"\n\nReplies:\n"+(data.replies||[]).map(x=>(x.display_name||x.username)+": "+x.body).join("\n"));});
      viewer.querySelector(".story-delete")?.addEventListener("click",async()=>{if(!confirm("Delete this Story?"))return;const response=await fetch("/api/social-feed/stories/"+story.id,{method:"DELETE",credentials:"include"});if(response.ok){viewer.hidden=true;await load();}});
    }
    await load();
  }
  window.mountGalaxyStories = mountGalaxyStories;
  window.showGalaxyStoriesPage = async function(){
    document.querySelectorAll("body > .story-viewer").forEach(node=>node.remove());
    const root=document.querySelector(".welcome");
    if(!root)return;
    document.body.classList.remove("video-mode");
    root.innerHTML='<section class="social-shell story-page-shell"><header class="social-heading"><div><small>YOUR MOMENTS, RIGHT NOW</small><h1>Galaxy <span>Stories</span></h1><p>Share a moment. See what your community is up to.</p></div><b>✦</b></header><div class="social-layout story-page-layout"><main></main></div></section>';
    await mountGalaxyStories();
    window.scrollTo({top:0,behavior:"instant"});
  };
  document.getElementById("storiesBtn")?.addEventListener("click", () => {
    window.showGalaxyStoriesPage?.();
  });
})();