(() => {
  const root=document.querySelector(".welcome"); if(!root)return;
  let mode="for-you",posts=[],loading=false,hashtagView=null;
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const renderHashtags=v=>esc(v).replace(/#([\p{L}\p{N}_]{2,40})/gu,(_,tag)=>`<button type="button" class="social-inline-tag" data-inline-tag="${esc(tag)}">#${esc(tag)}</button>`).replace(/\n/g,"<br>");
  const ago=v=>{const n=Math.max(0,(Date.now()-new Date(v).getTime())/1000);return n<60?"just now":n<3600?Math.floor(n/60)+"m":n<86400?Math.floor(n/3600)+"h":Math.floor(n/86400)+"d";};
  function render(){
    root.innerHTML=`<section class="social-shell"><header class="social-heading"><div><small>YOUR WORLD, CONNECTED</small><h1>Galaxy <span>Feed</span></h1><p>Ideas, moments and people across the universe.</p></div><b>✦</b></header>
    <div class="social-layout"><main><section class="social-discovery" aria-labelledby="socialDiscoveryTitle"><header><div><small>EXPLORE WHAT'S HAPPENING</small><h2 id="socialDiscoveryTitle">Trending hashtags</h2></div></header><form class="social-tag-search" id="socialTagSearch"><label><span class="social-sr-only">Search Galaxy hashtags</span><input name="tag" type="search" maxlength="42" placeholder="Search hashtags, e.g. travel" autocomplete="off" required></label><button type="submit">Search</button></form><p class="social-tag-status" id="socialTagStatus" role="status" aria-live="polite"></p><div class="social-trending-tags" id="socialTrendingTags" aria-label="Trending hashtags">Loading hashtags…</div></section>
    <div class="social-tabs"><button data-mode="for-you" class="${mode==="for-you"?"active":""}">For You</button><button data-mode="following" class="${mode==="following"?"active":""}">Following</button><button data-mode="saved" class="${mode==="saved"?"active":""}">Saved</button></div>
    <form class="social-composer" id="socialComposer"><textarea name="body" maxlength="2000" placeholder="What's happening in your galaxy?" required></textarea><label class='social-file-button'>▧ Add photos or video<input type='file' name='media' accept='image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime' multiple></label><small class='social-file-label'>Up to 5 photos or 1 video</small><div><small>Share something positive with the world.</small><button class='primary-button' type='submit'>✦ Publish</button></div><p class="social-feedback" role="status"></p></form><div id="socialPosts">Loading your galaxy…</div></main>
    <aside class="social-aside"><h2>One world.<br><span>Many stories.</span></h2><p>Meet new people, share your perspective and discover what matters around the globe.</p><p>✦ Be part of the conversation</p></aside></div></section>`;
    root.querySelectorAll("[data-mode]").forEach(b=>b.addEventListener("click",()=>{if(b.dataset.mode==="saved"&&!window.galaxyCurrentUser){showAccountForm("login");return;}mode=b.dataset.mode;hashtagView=null;load();}));
    root.querySelector("#socialTagSearch").addEventListener("submit",searchHashtag);
    root.querySelector("#socialTrendingTags").addEventListener("click",e=>{const button=e.target.closest("[data-tag]");if(button)openHashtag(button.dataset.tag);});
    root.querySelector("#socialPosts").addEventListener("click",e=>{const button=e.target.closest("[data-inline-tag]");if(button)openHashtag(button.dataset.inlineTag);});
    root.querySelector("#socialComposer").addEventListener("submit",publish);root.querySelector("#socialComposer").elements.media.addEventListener("change",e=>{root.querySelector(".social-file-label").textContent=[...e.target.files].map(f=>f.name).join(", ")||"Up to 5 photos or 1 video";}); draw();
  }
  function draw(){
    const box=root.querySelector("#socialPosts");if(!box)return;
    if(hashtagView){drawHashtagResults(box);return;}
    if(!posts.length){box.innerHTML='<div class="social-empty"><h2>Your galaxy is quiet… for now.</h2><p>Be the first to start the conversation.</p></div>';return;}
    box.innerHTML=posts.map(p=>`<article class="social-post" data-id="${esc(p.id)}"><header><span class="social-avatar">${esc((p.display_name||p.username||"G")[0].toUpperCase())}</span><div><strong>${esc(p.display_name||p.username)}</strong><small>@${esc(p.username)} · ${ago(p.created_at)}</small></div></header><p class="social-body">${renderHashtags(p.body)}</p>${(p.media||[]).map(m=>m.type==='video'?'<video src="'+esc(window.GalaxyMedia?.videoUrl?.(m.url)||m.url)+'" controls playsinline preload="metadata"></video>':'<img src="'+esc(window.GalaxyMedia?.imageUrl?.(m.url,1200)||m.url)+'" alt="Post photo" loading="lazy" decoding="async">').join('')}<div class="social-stats">${+p.like_count||0} likes · ${+p.comment_count||0} comments · ${+p.repost_count||0} reposts</div><div class="social-actions"><button data-action="like">${p.liked_by_me?"♥ Liked":"♡ Like"}</button><button data-action="comments">Comment</button><button data-action="repost">${p.reposted_by_me?"↻ Reposted":"↻ Repost"}</button><button data-action="save">${p.saved_by_me?"▣ Saved":"▢ Save"}</button></div><section class="social-comments" hidden><div class="comment-list"></div><form><input name="body" maxlength="1000" placeholder="Write a comment…" required><button>Send</button></form></section></article>`).join("");
    box.querySelectorAll(".social-post").forEach(card=>{card.querySelectorAll("[data-action]").forEach(b=>b.addEventListener("click",()=>action(card,b.dataset.action)));card.querySelector("form").addEventListener("submit",e=>comment(e,card));});
  }
  function drawHashtagResults(box){
    const videos=hashtagView.videos;
    box.innerHTML=`<section class="social-hashtag-results"><header><div><small>HASHTAG DISCOVERY</small><h2>#${esc(hashtagView.tag)}</h2></div><button type="button" class="social-back-button" id="socialBackToFeed">Back to feed</button></header>${videos.length?videos.map(v=>{const url=safeVideoUrl(v.video_url);return `<article class="social-hashtag-video">${url?`<video src="${esc(url)}" controls playsinline preload="metadata" aria-label="Video by ${esc(v.display_name||v.username)}"></video>`:'<p class="social-media-unavailable">This video is unavailable.</p>'}<div><strong>${esc(v.display_name||v.username||"Galaxy creator")}</strong><small>@${esc(v.username||"")} · ${ago(v.created_at)}</small><p>${renderHashtags(v.caption||"")}</p><small>${+v.like_count||0} likes · ${+v.comment_count||0} comments</small></div></article>`;}).join(""):'<p class="social-empty">No public videos found for this hashtag yet.</p>'}</section>`;
    box.querySelector("#socialBackToFeed").addEventListener("click",()=>{hashtagView=null;draw();});
  }
  function safeVideoUrl(raw){
    const candidate=window.GalaxyMedia?.videoUrl?.(raw)||raw;
    try{const url=new URL(candidate,window.location.origin);return url.protocol==="https:"||url.origin===window.location.origin?url.href:"";}catch{return"";}
  }
  async function loadTrendingTags(){
    const box=root.querySelector("#socialTrendingTags");if(!box)return;
    box.textContent="Loading hashtags…";
    try{const r=await apiRequest("/api/search/trending-tags?limit=12");const tags=r.tags||[];box.innerHTML=tags.length?tags.map(t=>`<button type="button" data-tag="${esc(t.tag)}" aria-label="#${esc(t.tag)}, ${+t.count||0} videos">#${esc(t.tag)} <small>${+t.count||0}</small></button>`).join(""):'<span class="social-tag-empty">No trending hashtags yet.</span>';}
    catch{box.innerHTML='<span class="social-tag-empty">Could not load trending hashtags.</span>';}
  }
  async function searchHashtag(e){
    e.preventDefault();
    const field=e.currentTarget.elements.tag,status=root.querySelector("#socialTagStatus");
    const tag=field.value.trim().replace(/^#+/,"");
    if(!/^[\p{L}\p{N}_]{2,40}$/u.test(tag)){status.textContent="Enter a hashtag with 2–40 letters, numbers or underscores.";field.focus();return;}
    await openHashtag(tag);
  }
  async function openHashtag(rawTag){
    const tag=String(rawTag).replace(/^#+/,"");
    if(!/^[\p{L}\p{N}_]{2,40}$/u.test(tag))return;
    const status=root.querySelector("#socialTagStatus");status.textContent=`Loading videos for #${tag}…`;
    const box=root.querySelector("#socialPosts");if(box)box.textContent=`Loading #${tag}…`;
    try{const r=await apiRequest("/api/search?q="+encodeURIComponent("#"+tag)+"&type=videos&limit=24");hashtagView={tag,videos:r.videos||[]};status.textContent=`${hashtagView.videos.length} public videos for #${tag}.`;draw();}
    catch(e){status.textContent=`Could not search #${tag}: ${e.message}`;if(box)box.innerHTML='<p class="social-empty">Could not load hashtag results. Try again.</p>';}
  }
  async function load(){
    if(loading)return;loading=true;const box=root.querySelector("#socialPosts");if(box)box.textContent="Loading your galaxy…";
    try{const r=await apiRequest("/api/social-feed?mode="+mode);posts=r.posts||[];draw();}
    catch(e){if(box)box.innerHTML='<p class="social-empty">Could not load the feed. <button id="socialRetry">Try again</button></p>';root.querySelector("#socialRetry")?.addEventListener("click",load);}
    finally{loading=false;}
  }
  async function publish(e){
    e.preventDefault();if(!window.galaxyCurrentUser){showAccountForm("login");return;}
    const form=e.currentTarget,field=form.elements.body,files=form.elements.media.files,button=form.querySelector("button[type=submit]"),feedback=form.querySelector(".social-feedback");button.disabled=true;
    try{let r;if(files.length){if(files.length>5||([...files].some(f=>f.type.startsWith("video/"))&&files.length!==1))throw new Error("Choose one video or up to five photos.");const data=new FormData();data.append("body",field.value.trim());[...files].forEach(f=>data.append("media",f));const response=await fetch("/api/social-feed/media",{method:"POST",credentials:"include",body:data});r=await response.json();if(!response.ok)throw new Error(r.error||"Upload failed.");}else{r=await apiRequest("/api/social-feed",{method:"POST",body:JSON.stringify({body:field.value.trim()})});}posts.unshift(r.post);form.reset();root.querySelector(".social-file-label").textContent="Up to 5 photos or 1 video";draw();root.querySelector(".social-feedback").textContent="Your post is live in Galaxy.";}
    catch(err){feedback.textContent=err.message;}finally{button.disabled=false;}
  }
  async function action(card,type){
    if(!window.galaxyCurrentUser){showAccountForm("login");return;}const id=card.dataset.id,p=posts.find(x=>x.id===id);if(!p)return;
    try{
      if(type==="comments"){const panel=card.querySelector(".social-comments");panel.hidden=!panel.hidden;if(!panel.hidden)await comments(card);return;}
      const r=await apiRequest(`/api/social-feed/${id}/${type}`,{method:"POST",body:"{}"});
      if(type==="like"){p.liked_by_me=r.liked;p.like_count=r.like_count;}else if(type==="repost"){p.reposted_by_me=r.reposted;p.repost_count=r.repost_count;}else{p.saved_by_me=r.saved;if(mode==="saved"&&!r.saved)posts=posts.filter(x=>x.id!==id);}draw();
    }catch(e){alert(e.message);}
  }
  async function comments(card){
    const list=card.querySelector(".comment-list");list.textContent="Loading…";
    try{const r=await apiRequest("/api/social-feed/"+card.dataset.id+"/comments");list.innerHTML=(r.comments||[]).map(c=>`<p><b>${esc(c.display_name||c.username)}</b> ${esc(c.body)}</p>`).join("")||"<small>No comments yet.</small>";}catch(e){list.textContent=e.message;}
  }
  async function comment(e,card){
    e.preventDefault();if(!window.galaxyCurrentUser){showAccountForm("login");return;}const f=e.currentTarget,b=f.querySelector("button");b.disabled=true;
    try{await apiRequest("/api/social-feed/"+card.dataset.id+"/comments",{method:"POST",body:JSON.stringify({body:f.elements.body.value.trim()})});f.reset();const p=posts.find(x=>x.id===card.dataset.id);if(p)p.comment_count++;await comments(card);const stat=card.querySelector(".social-stats");if(stat)stat.textContent=`${p.like_count} likes · ${p.comment_count} comments · ${p.repost_count} reposts`;}catch(e){alert(e.message);}finally{b.disabled=false;}
  }
  window.showSocialFeed=async()=>{document.body.classList.remove("video-mode");if(!window.galaxyCurrentUser&&typeof restoreGalaxySession==="function"&&navigator.onLine)await restoreGalaxySession();window.galaxyCurrentUser=typeof currentUser!=="undefined"?currentUser:null;hashtagView=null;render();document.dispatchEvent(new Event("galaxy:feed-rendered"));await window.mountGalaxyStories?.();loadTrendingTags();await load();};
})();
