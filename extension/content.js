(() => {
  if (window.__visualScraperInstalled) return;
  window.__visualScraperInstalled = true;

  const STATE = { active: false, hovered: null, selected: [] };
  const host = document.createElement("div");
  host.id = "__visual_scraper_host";
  const shadow = host.attachShadow({mode: "open"});
  shadow.innerHTML = `
    <style>
      #outline{position:fixed;z-index:2147483645;pointer-events:none;border:2px solid #ff681f;background:rgba(255,104,31,.10);border-radius:3px;display:none}
      #tip{position:fixed;z-index:2147483647;pointer-events:none;background:#171717;color:white;padding:7px 9px;border-radius:6px;font:12px/1.4 system-ui;max-width:340px;box-shadow:0 3px 14px #0005;display:none;overflow-wrap:anywhere}
      #tip b{color:#ffb27f} #tip small{color:#ddd;display:block;margin-top:3px}
    </style><div id="outline"></div><div id="tip"></div>`;
  document.documentElement.appendChild(host);
  const outline = shadow.getElementById("outline"), tip = shadow.getElementById("tip");

  function clean(s, max=140) { return String(s || "").replace(/\s+/g," ").trim().slice(0,max); }
  function fieldName(el) {
    const label = el.labels?.[0]?.innerText || el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") || el.getAttribute("title") ||
      el.getAttribute("name") || el.id || "";
    let name = clean(label).toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"");
    if (!name) name = (el.tagName.toLowerCase() + "_" + Math.random().toString(36).slice(2,7));
    return name.slice(0,50);
  }
  function valueOf(el, mode="auto") {
    if (mode === "value" || (mode === "auto" && ["INPUT","TEXTAREA","SELECT"].includes(el.tagName))) {
      if (el.type === "password") return "[password field not captured]";
      return clean(el.value, 1000);
    }
    if (mode === "href") return el.href || el.getAttribute("href") || "";
    if (mode === "src") return el.currentSrc || el.src || "";
    if (mode === "alt") return el.alt || "";
    if (mode === "html") return clean(el.innerHTML, 1000);
    return clean(el.innerText || el.textContent || "", 1000);
  }
  function cssEscape(v){return CSS.escape(String(v));}
  function cssPath(el) {
    if (el.id) return "#" + cssEscape(el.id);
    for (const attr of ["data-testid","data-test","name","aria-label"]) {
      const v = el.getAttribute(attr);
      if (v) {
        const s = `${el.tagName.toLowerCase()}[${attr}="${String(v).replace(/\\/g,"\\\\").replace(/"/g,'\\"')}"]`;
        try { if (document.querySelectorAll(s).length === 1) return s; } catch {}
      }
    }
    const parts=[]; let node=el;
    while(node && node.nodeType===1 && node!==document.documentElement) {
      let part=node.tagName.toLowerCase();
      if(node.id){part += "#"+cssEscape(node.id);parts.unshift(part);break;}
      const parent=node.parentElement;
      if(parent){
        const same=[...parent.children].filter(x=>x.tagName===node.tagName);
        if(same.length>1) part += `:nth-of-type(${same.indexOf(node)+1})`;
      }
      parts.unshift(part); node=parent;
    }
    return parts.join(" > ");
  }
  const py = s => JSON.stringify(String(s));
  function uniq(sel){try{return document.querySelectorAll(sel).length===1;}catch{return false;}}
  function attrSel(tag,attr,v){return `${tag}[${attr}="${String(v).replace(/\\/g,"\\\\").replace(/"/g,'\\"')}"]`;}
  // Returns a Playwright (Python) locator expression, preferring user-facing locators like codegen.
  function locator(el) {
    const tag=el.tagName.toLowerCase();
    const tid=el.getAttribute("data-testid");
    if(tid && uniq(attrSel(tag,"data-testid",tid))) return {expr:`page.get_by_test_id(${py(tid)})`,count:1};
    const ph=el.getAttribute("placeholder");
    if(ph && uniq(attrSel(tag,"placeholder",ph))) return {expr:`page.get_by_placeholder(${py(ph)}, exact=True)`,count:1};
    if(tag==="button" || (tag==="a" && el.hasAttribute("href"))) {
      const name=clean(el.getAttribute("aria-label") || el.innerText, 60);
      if(name) {
        const same=[...document.querySelectorAll(tag)].filter(x=>clean(x.getAttribute("aria-label") || x.innerText, 60)===name);
        if(same.length===1) return {expr:`page.get_by_role(${py(tag==="a"?"link":"button")}, name=${py(name)}, exact=True)`,count:1};
      }
    }
    const leafTags=["li","span","td","th","label","option","div","p","h1","h2","h3","h4","strong","b"];
    if(leafTags.includes(tag) && el.children.length===0) {
      const name=clean(el.innerText, 40);
      if(name && name.length<=40) {
        const same=[...document.querySelectorAll(tag)].filter(x=>x.children.length===0 && clean(x.innerText,40)===name);
        if(same.length===1) return {expr:`page.get_by_text(${py(name)}, exact=True)`,count:1};
      }
    }
    const css=cssPath(el);
    let count=0; try{count=document.querySelectorAll(css).length;}catch{}
    return {expr:`page.locator(${py(css)})`,count};
  }
  function inspect(el) {
    const selector=cssPath(el);
    const loc=locator(el);
    const count=loc.count;
    const mode = ["INPUT","TEXTAREA","SELECT"].includes(el.tagName) ? "value" :
      el.tagName==="A" ? "text" : el.tagName==="IMG" ? "alt" : "text";
    return {selector, loc:loc.expr, matchCount:count, tag:el.tagName.toLowerCase(),
      fieldName:fieldName(el), value:valueOf(el,mode), extraction:mode,
      role:el.getAttribute("role") || "", accessibleName:clean(el.getAttribute("aria-label") || el.innerText || el.value || el.alt || "")};
  }
  function ignored(el){return !el || host.contains(el) || el.closest?.("#__visual_scraper_host");}
  function onMove(e) {
    if(!STATE.active) return;
    const el=document.elementFromPoint(e.clientX,e.clientY);
    if(ignored(el)) return;
    STATE.hovered=el;
    const r=el.getBoundingClientRect();
    outline.style.display="block";
    outline.style.left=r.left+"px"; outline.style.top=r.top+"px";
    outline.style.width=r.width+"px"; outline.style.height=r.height+"px";
    const x=Math.min(e.clientX+14,innerWidth-350), y=Math.min(e.clientY+14,innerHeight-100);
    const info=inspect(el);
    tip.innerHTML=`<b>${info.tag}</b> · ${info.fieldName}<div>${escapeHtml(info.value || "(empty value)")}</div><small>${escapeHtml(info.selector)} · ${info.matchCount} match(es)</small>`;
    tip.style.display="block"; tip.style.left=Math.max(4,x)+"px"; tip.style.top=Math.max(4,y)+"px";
  }
  function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}

  let mode = "off";
  const lastFilled = new WeakMap();
  const TEXT_TYPES = ["text","search","email","url","tel","number","password","","date","time","datetime-local","month","week"];
  const isText = el => el.tagName==="TEXTAREA" || (el.tagName==="INPUT" && TEXT_TYPES.includes((el.getAttribute("type")||"").toLowerCase()));
  function emit(step) {
    chrome.runtime.sendMessage({type:"VS_STEP", step, url:location.href}).catch(()=>{});
  }
  function flushFill(el) {
    const value = el.value;
    if (lastFilled.get(el) === value || (lastFilled.get(el) === undefined && value === "")) return;
    lastFilled.set(el, value);
    const secret = el.type === "password";
    emit({type:"fill", loc:locator(el).expr, value: secret ? "" : value, secret});
  }
  function clickable(t) {
    return t.closest?.("button,a,input,select,textarea,label,[role=button],[role=link],[role=tab],[role=menuitem],[onclick]") || t;
  }
  function onClick(e) {
    if (mode === "pick") {
      if (ignored(STATE.hovered)) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      emit({type:"extract", ...inspect(STATE.hovered)});
      return;
    }
    if (mode !== "record" || !e.isTrusted || ignored(e.target)) return;
    const el = clickable(e.target);
    if ((isText(el) && !el.readOnly) || el.tagName === "SELECT") return;
    if (el.tagName === "INPUT" && ["checkbox","radio"].includes(el.type)) return;
    if (el.tagName === "LABEL" && el.control) return;
    const anchor = el.closest?.("a[target=_blank]");
    emit({type:"click", loc:locator(el).expr, popup:!!anchor});
  }
  function onKeydown(e) {
    if (mode !== "record" || !e.isTrusted || ignored(e.target)) return;
    if (e.key === "Enter" && e.target.tagName === "INPUT") {
      if (isText(e.target)) flushFill(e.target);
      emit({type:"press", loc:locator(e.target).expr, key:"Enter"});
    }
  }
  function onChange(e) {
    if (mode !== "record" || !e.isTrusted || ignored(e.target)) return;
    const el = e.target;
    if (isText(el)) flushFill(el);
    else if (el.tagName === "SELECT") emit({type:"select", loc:locator(el).expr, value:el.value});
    else if (el.tagName === "INPUT" && ["checkbox","radio"].includes(el.type))
      emit({type:el.checked ? "check" : "uncheck", loc:locator(el).expr});
  }
  function setMode(m) {
    mode = m || "off";
    STATE.active = mode === "pick";
    if (!STATE.active) {outline.style.display="none";tip.style.display="none";STATE.hovered=null;}
    document.documentElement.style.cursor = STATE.active ? "crosshair" : "";
  }
  document.addEventListener("mousemove",onMove,true);
  document.addEventListener("click",onClick,true);
  document.addEventListener("keydown",onKeydown,true);
  document.addEventListener("change",onChange,true);
  chrome.storage.local.get("vsMode").then(r=>setMode(r.vsMode)).catch(()=>{});
  chrome.storage.onChanged.addListener((c,area)=>{ if(area==="local" && c.vsMode) setMode(c.vsMode.newValue); });
})();
