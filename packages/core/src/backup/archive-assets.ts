/**
 * Inline CSS and script for the offline HTML archive. Kept as plain strings so
 * the archive is a single self-contained file that works without a network
 * connection. The script uses only DOM APIs (textContent) to render data.
 */

export const ARCHIVE_STYLE = `
:root{--face:#c0c0c0;--light:#dfdfdf;--shadow:#808080;--hi:#fff;--dark:#000;--navy:#000080;--blue:#1084d0;--teal:#008080}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:var(--teal);font:11px/1.35 Tahoma,"MS Sans Serif","Microsoft Sans Serif",Arial,sans-serif;color:#000;padding:16px}
.win{background:var(--face);max-width:1100px;margin:0 auto;padding:3px;box-shadow:inset -1px -1px var(--dark),inset 1px 1px var(--light),inset -2px -2px var(--shadow),inset 2px 2px var(--hi)}
.title{background:linear-gradient(90deg,var(--navy),var(--blue));color:#fff;font-weight:bold;padding:3px 4px;display:flex;align-items:center;gap:6px;font-size:12px}
.title .ico{width:16px;height:16px;image-rendering:pixelated}
.body{padding:8px}
.notice{background:#ffffe1;border:1px solid #000;padding:6px 8px;margin-bottom:8px}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:8px}
.bar label{display:flex;flex-direction:column;gap:2px}
input,select{font:inherit;background:#fff;border:0;padding:3px 4px;min-height:21px;box-shadow:inset -1px -1px var(--hi),inset 1px 1px var(--shadow),inset -2px -2px var(--light),inset 2px 2px var(--dark)}
button{font:inherit;background:var(--face);border:0;padding:4px 12px;min-height:23px;box-shadow:inset -1px -1px var(--dark),inset 1px 1px var(--hi),inset -2px -2px var(--shadow),inset 2px 2px var(--light);cursor:pointer}
button:active{box-shadow:inset -1px -1px var(--hi),inset 1px 1px var(--dark),inset -2px -2px var(--light),inset 2px 2px var(--shadow)}
button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:1px dotted #000;outline-offset:-4px}
.list{background:#fff;max-height:65vh;overflow:auto;box-shadow:inset -1px -1px var(--hi),inset 1px 1px var(--shadow),inset -2px -2px var(--light),inset 2px 2px var(--dark);padding:2px}
.item{border-bottom:1px dotted var(--shadow);padding:6px 8px}
.item:nth-child(even){background:#f4f4f4}
.meta{color:#333;display:flex;flex-wrap:wrap;gap:4px 12px;margin-bottom:4px}
.meta b{color:var(--navy)}
.text{white-space:pre-wrap;word-break:break-word;font-size:12px}
.title-line{font-weight:bold;font-size:12px;margin-bottom:2px}
.text.unavailable{color:var(--shadow);font-style:italic}
a{color:#0000ee}
.status{display:flex;gap:2px;margin-top:6px}
.status div{flex:1;padding:2px 4px;box-shadow:inset -1px -1px var(--hi),inset 1px 1px var(--shadow)}
.empty{padding:24px;text-align:center;color:var(--shadow)}
.noscript{background:#fff;padding:8px}
@media (max-width:640px){body{padding:4px}.bar label{flex:1 1 45%}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

export const ARCHIVE_SCRIPT = `
(function(){
  "use strict";
  var raw = document.getElementById("ss98-data");
  var data = JSON.parse(raw ? raw.textContent : "{}");
  var items = Array.isArray(data.items) ? data.items : [];
  function el(tag, attrs, kids){
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === "text") n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function(c){ if (c) n.appendChild(c); });
    return n;
  }
  function safe(u){ try { var x = new URL(u); return (x.protocol === "https:" || x.protocol === "http:") ? x.toString() : null; } catch (e) { return null; } }
  function day(iso){ return iso ? iso.slice(0,10) : ""; }
  function uniq(arr){ return arr.filter(function(v,i,a){ return v && a.indexOf(v) === i; }).sort(); }

  document.title = "Social Scrubber 98 Archive";
  var win = el("div", {"class":"win", role:"main"});
  var title = el("div", {"class":"title"});
  title.appendChild(el("span", {text: "Social Scrubber 98 - Archive"}));
  win.appendChild(title);
  var body = el("div", {"class":"body"});
  win.appendChild(body);
  body.appendChild(el("div", {"class":"notice", role:"note", text: data.notice || ""}));
  var typeSel = el("select", {"aria-label":"Type"});
  [["", "Posts and comments"], ["post", "Posts"], ["comment", "Comments and replies"]].forEach(function(o){ typeSel.appendChild(el("option", {value:o[0], text:o[1]})); });
  body.appendChild(el("div", {"class":"meta"}, [
    el("span", {text: "Account: " + (data.accountName || "unknown")}),
    el("span", {text: "Platform: " + (data.platform || "unknown")}),
    el("span", {text: "Created: " + (data.createdAt || "")}),
    el("span", {text: "Label: " + (data.label || "")})
  ]));

  var q = el("input", {type:"search", placeholder:"Search comment text", "aria-label":"Search"});
  var plat = el("select", {"aria-label":"Platform"});
  plat.appendChild(el("option", {value:"", text:"All platforms"}));
  uniq(items.map(function(i){return i.platform;})).forEach(function(p){ plat.appendChild(el("option", {value:p, text:p})); });
  var ctx = el("select", {"aria-label":"Subreddit or channel"});
  ctx.appendChild(el("option", {value:"", text:"All subreddits / channels"}));
  uniq(items.map(function(i){ return i.subreddit ? "r/" + i.subreddit : (i.channel || ""); })).forEach(function(c){ ctx.appendChild(el("option", {value:c, text:c})); });
  var from = el("input", {type:"date", "aria-label":"From date"});
  var to = el("input", {type:"date", "aria-label":"To date"});
  var reset = el("button", {type:"button", text:"Reset"});
  function lab(t, c){ var l = el("label"); l.appendChild(el("span", {text:t})); l.appendChild(c); return l; }
  body.appendChild(el("div", {"class":"bar"}, [lab("Search", q), lab("Platform", plat), lab("Type", typeSel), lab("Subreddit / channel", ctx), lab("From", from), lab("To", to), reset]));

  var list = el("div", {"class":"list", role:"list", "aria-live":"polite"});
  body.appendChild(list);
  var s1 = el("div"), s2 = el("div");
  body.appendChild(el("div", {"class":"status"}, [s1, s2]));
  s2.textContent = items.length + " item(s) archived";

  function render(){
    var term = q.value.trim().toLowerCase();
    var shown = items.filter(function(i){
      if (plat.value && i.platform !== plat.value) return false;
      if (typeSel.value === "post" && i.contentType !== "post") return false;
      if (typeSel.value === "comment" && i.contentType === "post") return false;
      var c = i.subreddit ? "r/" + i.subreddit : (i.channel || "");
      if (ctx.value && c !== ctx.value) return false;
      var d = day(i.createdAt);
      if (from.value && (!d || d < from.value)) return false;
      if (to.value && (!d || d > to.value)) return false;
      if (term && ((i.title || "") + " " + (i.text || "")).toLowerCase().indexOf(term) === -1) return false;
      return true;
    });
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!shown.length) list.appendChild(el("div", {"class":"empty", text:"No comments match."}));
    shown.slice(0, 5000).forEach(function(i){
      var meta = el("div", {"class":"meta"});
      meta.appendChild(el("b", {text: i.createdAt ? i.createdAt.replace("T"," ").slice(0,16) : (i.createdAtLabel || "Date unavailable")}));
      meta.appendChild(el("span", {text: i.contentType === "post" ? "Post" : (i.isReply ? "Reply" : "Comment")}));
      if (i.subreddit) meta.appendChild(el("span", {text: "r/" + i.subreddit}));
      if (i.replyTo) meta.appendChild(el("span", {text: "Replying to " + i.replyTo}));
      if (i.threadTitle) meta.appendChild(el("span", {text: i.threadTitle}));
      if (i.videoTitle) meta.appendChild(el("span", {text: "Video: " + i.videoTitle}));
      if (i.channel) meta.appendChild(el("span", {text: "Channel: " + i.channel}));
      if (typeof i.score === "number") meta.appendChild(el("span", {text: "Score: " + i.score}));
      meta.appendChild(el("span", {text: "Status: " + i.processingStatus}));
      var link = safe(i.permalink);
      if (link) meta.appendChild(el("a", {href: link, target:"_blank", rel:"noopener noreferrer", text:"Open permalink"}));
      var title = i.title ? el("div", {"class":"title-line", text: i.title}) : null;
      var ext = safe(i.linkUrl);
      var linkLine = ext ? el("div", {}, [el("a", {href: ext, target:"_blank", rel:"noopener noreferrer", text: "Link: " + ext})]) : null;
      var text = i.text === null ? el("div", {"class":"text unavailable", text:"Original text was not stored."}) : el("div", {"class":"text", text: i.text});
      list.appendChild(el("div", {"class":"item", role:"listitem"}, [meta, title, linkLine, text]));
    });
    s1.textContent = shown.length + " shown" + (shown.length > 5000 ? " (first 5000 displayed)" : "");
  }
  [q, plat, typeSel, ctx, from, to].forEach(function(n){ n.addEventListener("input", render); });
  reset.addEventListener("click", function(){ q.value = ""; plat.value = ""; typeSel.value = ""; ctx.value = ""; from.value = ""; to.value = ""; render(); });
  document.body.appendChild(win);
  render();
})();
`;
