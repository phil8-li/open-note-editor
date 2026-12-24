// Keep GoatCounter "ignore query strings" OFF.
export const GOATCOUNTER_SITE_CODE=""
const R="/phil8-li/open-note-editor",D="#playground,#cap-switcher",U=["utm_source","utm_medium","utm_campaign","utm_content"],d=document,w=window,n=navigator,l=location,P=URLSearchParams,S=new Set,q=[],st=setTimeout,
A=(e,f,t=d,o={capture:!0,passive:!0})=>t.addEventListener(e,f,o),B=(e,f,t=d)=>t.removeEventListener(e,f,!0),Q=s=>d.querySelector(s),T=(f,r)=>{try{return f()}catch{return r}},
Z=()=>[n.doNotTrack,w.doNotTrack,n.msDoNotTrack].includes("1")||n.globalPrivacyControl===!0,
M=v=>(v||"").toLowerCase().replace(/^\s*(www\.)?/,"").replace(/[^a-z0-9._-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,32),
K=p=>T(()=>{let[b,x]=`${p||l.pathname}`.split("?"),s=new P(l.search||x),o=new P,v;U.map(k=>(v=s.get(k))&&o.set(k,v));return b+(o+""?"?"+o:"")},p),
H=()=>(w.goatcounter??={}).path=K,
G=k=>T(()=>w.goatcounter?.count?.call&&(w.goatcounter.count({path:k,title:k,event:!0}),1)),
F=t=>T(()=>{for(;q.length&&G(q[0]);)q.shift();q.length&&t>0&&st(F,250,t-1)}),
E=k=>k&&!G(k)&&C&&q.length<32&&q.push(k)<2&&st(F,250,11),
O=k=>k&&!S.has(k)&&(S.add(k),E(k))
let C="",up
export const injectGoatCounter=(c=GOATCOUNTER_SITE_CODE)=>T(()=>{if(Z()||!/^[a-z0-9-]+$/i.test(c=(c||"").trim())||Q("script[data-goatcounter]"))return!1;C=c;H();let s=d.createElement("script");s.defer=s.async=!0;s.src="https://gc.zgo.at/count.js";s.dataset.goatcounter=`https://${c}.goatcounter.com/count`;s.onload=F;s.onerror=T;d.head.append(s);return!0},!1)
export const initTracking=(o={})=>T(()=>{if(up||Z())return!1;up=1;H();injectGoatCounter(o.siteCode);let p=new P(l.search),h,r=p.get(U[0])||T(()=>(h=new URL(d.referrer).hostname)!=l.hostname?h:"");O("source:"+(M(r)||"direct"));(r=M(p.get(U[2])))&&O("campaign:"+r);A("click",e=>T(()=>{let a=e.target?.closest?.("[data-copy],[data-copy-text],a[href]");if(!a)return;if(!a.href){let t=(a.ariaLabel||"")+(a.dataset.copyText||"");return E("copy:"+(/install/i.test(t)?"install-commands":/clone|setup|test|command/i.test(t)?"clone-commands":"snippet"))}let r=a.pathname.toLowerCase().replace(/\/+(index\.html)?$/,""),m=r.match(/\.(dmg|zip|tar\.gz|tgz)$/);if(m)return E("download:"+(m[1][0]=="t"?"tarball":m[1]));let k=a.host=="github.com"?r==R&&!a.hash?"github-repo":r.startsWith(R+"/releases")?"releases":"":a.origin==l.origin?r.endsWith("/compare")?"compare":/((setup|index)\.md|llms(-full)?\.txt|\/demo)$/.test(r)?"docs":"":"";k&&E("click:"+k)}));let W=["pointerdown","keydown"],i=e=>T(()=>{e.target?.closest?.(D)&&(O("demo:interaction"),W.map(t=>B(t,i)))});W.map(t=>A(t,i));let s=()=>T(()=>{let y=(scrollY+innerHeight)/(d.documentElement.scrollHeight||1);y>=.5&&O("scroll:50");y>=.9&&(O("scroll:90"),B("scroll",s,w))});A("scroll",s,w);let x=+o.engageMs||3e4,v=0,m,V="visibilitychange",N=Date.now,j=()=>{B(V,k);O("engaged:30s")},k=()=>{clearTimeout(m);if(d.hidden)v&&(x-=N()-v,v=0);else{v=N();x>0?m=st(j,x):j()}};A(V,k);k();return!0},!1)
T(()=>Q('script[src*="track.js"]')&&(d.readyState[0]=="c"?initTracking():A("load",initTracking,w,{once:!0})))
