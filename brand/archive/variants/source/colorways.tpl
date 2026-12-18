<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · 20 color schemes</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--edge:var(--border,light-dark(#dddede,#383a3b));--quiet:var(--muted-foreground,light-dark(#62686a,#b2b6b9));--surface:var(--muted,light-dark(#f0f1f1,#26282b));--paper:var(--card,light-dark(#fff,#393b3e));--round:var(--radius,12px);--night:#121417;--focus:var(--ring,#3c76cc);--day:#fff}
body{margin:0 auto;max-width:1060px;color:var(--foreground,light-dark(#202022,#f1f1ef));font:14px/1.35 var(--font-sans,system-ui,sans-serif);font-variant-numeric:tabular-nums}
[hidden]{display:none!important}
button,a,input,select{font:inherit;color:inherit;cursor:pointer;margin:0}
button,a{background:transparent;text-decoration:none;padding:0;border:none}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
h1,h2,p{margin:0}
nav,.group,.seg,.seg button,.pick,.share,.cell,.dots,.title,.controls,.head,.share button,.links,.links a,.codes,.codes button,.alert,.icon,.foot{display:flex;align-items:center}
nav{justify-content:space-between;margin:0 0 10px;gap:12px}
.group{gap:12px}
.seg{background:var(--surface);padding:3px;gap:2px;border-radius:10px}
.seg button{color:var(--quiet);gap:6px;line-height:30px;font-weight:550;font-size:13px;padding:0 11px;border-radius:7px;justify-content:center;white-space:nowrap}
.seg button[aria-pressed=true]{color:inherit;background:var(--paper);box-shadow:0 0 0 1px #0000000a,0 1px 3px #0001}
.seg button:hover,.links a:hover,.icon:hover{color:inherit}
.seg svg,.links svg,.share svg{width:15px;height:15px;flex-shrink:0}
.pick{position:relative}
.pick svg{width:13px;height:13px;position:absolute;right:11px;pointer-events:none}
select{appearance:none;background:transparent;padding:0 33px 0 12px;border:1px solid var(--edge);height:36px;border-radius:9px;font-size:13px;font-weight:550;width:152px}
option{background:var(--background,Canvas);color:var(--foreground,CanvasText)}
.share{justify-content:space-between;gap:9px;margin-bottom:12px}
.share input{width:100%;min-width:0;color:var(--quiet);font-size:13px;border:1px solid var(--edge);border-radius:8px;background:transparent;padding:7px 10px}
.share button{font-weight:550;font-size:13px;gap:7px;flex-shrink:0;padding:7px;border-radius:6px}
.share button:hover,.icon:hover{background:#85858516}
.columns,.row{display:grid;grid-template-columns:var(--left) repeat(var(--count),minmax(0,1fr)) var(--right);align-items:stretch}
main{--left:clamp(124px,19.5vw,163px);--right:34px;--count:3}
main.single{--count:2}
.columns{font-size:12px;color:var(--quiet);font-weight:550}
.columns>*{text-align:center;line-height:31px}
.columns>*:first-child{text-align:left;padding-left:13px}
.collections{border-radius:var(--round);box-shadow:inset 0 0 0 1px #93969947;overflow:hidden}
.collections .row+.row{border-top:1px solid #93969940}
.row{height:clamp(62px,9.65vw,92px);background:#fff;color:#212326;position:relative}
.night .row{background:var(--night);color:#eff1f1}
.single .row{background:var(--day);color:#212326}
.collections{position:relative}
.collections:after{content:'';position:absolute;inset:0;border:1px solid #92969842;pointer-events:none;border-radius:inherit}
.cell,.scheme,.save{cursor:pointer;min-width:0}
.cell{justify-content:center;position:relative;background:var(--day)}
.cell.night{background:var(--night)}
.cell:hover:after,.scheme:hover:after{content:'';position:absolute;inset:0;background:#88888810;box-shadow:inset 0 0 0 1px #92969860}
.cell svg{width:88%;height:90%}
.single .cell svg{width:78%}
.row button:focus-visible{outline-offset:-3px}
.scheme{display:flex;flex-direction:column;justify-content:center;align-items:start;gap:6px;padding:0 0 0 13px;text-align:left;position:relative}
.title{gap:8px;font-size:13px;font-weight:600;white-space:nowrap;letter-spacing:-.012em}
.num{font-size:12px;font-weight:455;opacity:.62;min-width:16px}
.dots{gap:3px;margin-left:24px}
.dots i{width:23px;height:9px;display:inline-block;background:var(--ink);border-radius:3px;box-shadow:inset 0 0 0 1px #80808012}
.icon{justify-content:center;flex-shrink:0;width:31px;height:31px;border-radius:7px}
.icon svg,.save svg{width:17px;height:17px;display:block}
.save{display:grid;place-items:center;color:#74797e}
.night .save,.single .save{background:var(--night);color:#a6a8ad}
.save:hover,.save[aria-pressed=true]{color:#252729}
.night .save:hover,.night .save[aria-pressed=true],.single .save:hover,.single .save[aria-pressed=true]{color:#fbfbfb}
.save svg{margin-right:6px}
button[aria-pressed=true] .ribbon{fill:currentColor}
#refHeading{font-size:13px;font-weight:580;margin:17px 0 8px}
.empty{font-size:14px;text-align:center;padding:32px 16px;color:var(--quiet)}
.foot{justify-content:space-between;gap:12px;font-size:12px;color:var(--quiet);margin-top:11px}
.foot button{text-decoration:underline;text-underline-offset:2px}
dialog{background:var(--background,light-dark(#fbfbfa,#202122));color:inherit;position:fixed;inset:0 auto auto 50%;transform:translateX(-50%);margin:0;width:min(696px,calc(100% - 24px));padding:16px;box-shadow:0 12px 50px #0003;border:1px solid var(--edge);border-radius:calc(var(--round) + 4px);max-height:calc(100% - 18px);overflow:auto}
dialog::backdrop{background:#090b1194}
.head{justify-content:space-between;gap:12px}
.controls{gap:4px}
.head h2{font-size:18px;font-weight:620;letter-spacing:-.02em;display:flex;align-items:center;gap:8px}
.head h2 .num{font-size:14px}
#shapes{margin:14px 0;max-width:100%}
#shapes button{flex:1}
#samples{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-radius:var(--round);overflow:hidden;position:relative}
#samples:after{content:"";position:absolute;inset:0;box-shadow:inset 0 0 0 1px #8f94943b;border-radius:inherit;pointer-events:none}
.sample{min-width:0;padding:17px 13px 10px;color:#303439;background:var(--day);text-align:center}
.sample:last-child{background:var(--night);color:#e1e2e4}
.word,.mark{display:flex;align-items:center;justify-content:center}
.word svg{width:95%;display:block}
.mark svg{width:30%;margin:12px auto}
.codes{gap:12px;justify-content:center;font-size:12px}
.codes button{gap:5px;padding:6px 0;border-radius:4px}
.codes i{display:block;width:12px;height:12px;background:var(--ink);border-radius:50%}
.links{margin-top:9px;padding-top:5px;border-top:1px solid #94959740;font-size:13px;gap:14px;justify-content:center}
.links a{gap:5px;font-weight:500;min-height:32px;border-radius:4px}
.links a:hover,.codes button:hover{text-decoration:underline;text-underline-offset:3px}
.alert{justify-content:center;color:var(--quiet);font-size:12px;margin:12px 0 0;min-height:16px}
@media(min-width:880px){.title,.seg button,select,.columns,#refHeading{font-size:14px}.scheme{padding-left:16px}.cell svg{width:83%}}
@media(max-width:655px){
 nav{gap:7px}.group{gap:6px}.seg button{padding:0 8px;gap:4px;font-size:12px}select{font-size:12px;width:125px;padding:0 23px 0 8px}.pick svg{right:7px}
 main{--left:112px;--right:29px}.title{font-size:12px;gap:5px}.num{font-size:11px;min-width:14px}.dots{margin-left:19px}.dots i{height:8px;width:20px}.scheme,.columns>*:first-child{padding-left:9px}
 .cell svg,.single .cell svg{width:92%}.columns{font-size:11px}
 .save svg{margin-right:2px}
}
@media(max-width:530px){
 nav{flex-wrap:wrap;gap:6px;margin-bottom:6px}.group{flex:1;justify-content:flex-end}
 .seg button{padding:0 7px}.seg svg{width:14px;height:14px}#theme button{width:29px;padding:0}#theme span{display:none}
 #scope svg{display:none}.seg button{line-height:27px}select{height:33px;width:120px}.columns>*:first-child{display:none}
 .columns,.row{grid-template-columns:repeat(var(--count),minmax(0,1fr))}
 .columns{font-size:11px}.columns>*{line-height:25px}
 .row{padding-top:27px;height:clamp(69px,19.6vw,93px)}
 .scheme{position:absolute;inset:0 35px auto 0;height:29px;align-items:center;flex-direction:row;justify-content:flex-start;gap:8px;padding:2px 0 0 10px}
 .save,.night .save,.single .save{position:absolute;right:0;top:0;width:33px;height:30px;background:transparent}
 .single .save{color:#74797e}.single .save[aria-pressed=true],.single .save:hover{color:#212326}
 .save svg{width:15px;height:15px;margin-right:0}
 .dots{margin:0;gap:2px}.dots i{width:16px;height:8px}
 .cell{padding-bottom:4px}.cell svg{width:91%;height:100%}.single .cell svg{width:85%;height:100%}
 .single .row{padding-top:28px;height:clamp(82px,22vw,109px)}
 .single .cell{padding-bottom:0}
 .foot{font-size:11px}.share input,.share button{font-size:12px}.share button{padding:6px 0}
 dialog{padding:12px;width:calc(100% - 14px)}.head h2{font-size:15px;gap:5px}.controls{gap:0}
 #shapes button{font-size:11px;padding:0 4px}.sample{padding:12px 4px 5px}
 .codes,.links{flex-direction:column;gap:0;font-size:11px}.codes button{padding:4px}.codes i{width:10px;height:10px}.links a{min-height:26px}
 .mark svg{width:44%;margin:9px auto}.head h2 .num{font-size:12px}.alert{font-size:11px}
}
@media(max-width:375px){nav{gap:4px}.group{gap:4px}#scope button{padding:0 5px}#scope .count{display:none}select{width:112px}.seg button{font-size:11px}.pick svg{right:5px}#theme button{width:24px}.title{font-size:11px}}
</style>
</head>
<body>
<nav aria-label="Color comparisons">
 <div class="seg" id="scope" role="group" aria-label="Filter colors">
  <button aria-pressed="true">All 20</button>
  <button aria-pressed="false" id="saved">Saved <span class="count">0</span></button>
 </div>
 <div class="group">
  <div class="pick">
   <select aria-label="Compare shapes" id="shape">
    <option value="all">All shapes</option>
   </select>
   <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  </div>
  <div class="seg" role="group" id="theme" aria-label="Background">
   <button aria-label="Light" aria-pressed="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="4"/><path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.6 3.6 5 5m10 10 1.4 1.4m0-12.8L15 5M5 15l-1.4 1.4"/></svg><span>Light</span></button>
   <button aria-label="Dark" aria-pressed="false"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 11.4a8 8 0 1 1-9.3-9.3 7 7 0 0 0 9.3 9.3Z"/></svg><span>Dark</span></button>
  </div>
 </div>
</nav>
<div class="share" hidden>
 <input id="picks" aria-label="Saved color schemes" readonly>
 <button id="copy">Copy picks</button>
</div>
<main>
 <div class="columns"></div>
 <div class="collections" id="list"></div>
 <div class="empty" hidden>Use the bookmark beside a color to save it here.</div>
 <h2 id="refHeading">Your two current colors</h2>
 <div class="collections" id="refs"></div>
</main>
<div class="foot"><span>Choose a logo for both modes, color codes and SVGs.</span><button id="back">Back to top</button></div>
<dialog id="detail" aria-labelledby="name">
 <div class="head">
  <h2 id="name"></h2>
  <div class="controls">
   <button class="icon" id="prev" aria-label="Previous color"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="m12 4-6 6 6 6"/></svg></button>
   <button class="icon" id="next" aria-label="Next color"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="m8 4 6 6-6 6"/></svg></button>
   <button class="icon" id="pin"></button>
   <button class="icon" id="close" aria-label="Close preview"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.7" aria-hidden="true"><path d="m4 4 12 12M4 16 16 4"/></svg></button>
  </div>
 </div>
 <div id="shapes" class="seg" role="group" aria-label="Logo version"></div>
 <div id="samples"></div>
 <div role="status" class="alert" id="status"></div>
</dialog>
<script>
const data=ASSETS_HERE
ENGINE_HERE
const $=id=>document.getElementById(id);
const query=s=>document.querySelector(s);
const bookmark='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" aria-hidden="true"><path class="ribbon" d="M5 2.5h10a1 1 0 0 1 1 1v14l-6-4-6 4v-14a1 1 0 0 1 1-1z"/></svg>';
const download='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1v9m-3.5-3L8 10.5 11.5 7m-10 4v3h13v-3"/></svg>';
const all=[...data.schemes,...data.references];
const key='portless-20-schemes-v1';
const saved=new Set();
try{for(const slug of JSON.parse(localStorage.getItem(key)||'[]'))if(all.includes(slug))saved.add(slug)}catch{}
const dialog=$('detail');
let dark=false,filtered=false,shape=-1,active=null,design=2,restore,steps;
const title=p=>data.colors[p][0];
const number=p=>data.schemes.includes(p)?String(data.schemes.indexOf(p)+1).padStart(2,'0'):'';
const label=p=>[number(p),title(p)].filter(Boolean).join(' ');
const pair=(p,d)=>data.colors[p][d?2:1].split(' ').slice(0,2).map(c=>'#'+c);
const thumb=(p,i,d,icon=false)=>weightArt(data,data.shapes[i].id,p,d,icon,true).svg;
const colors=p=>saved.has(p)?'Remove '+title(p)+' from saved colors':'Save '+title(p);
const current=()=>filtered?all.filter(p=>saved.has(p)):all;
const selected=(e,yes)=>e.setAttribute('aria-pressed',String(yes));
const serial=p=>number(p)?'<span class="num">'+number(p)+'</span>':'';
$('saved').insertAdjacentHTML('afterbegin',bookmark);
$('pin').innerHTML=bookmark;
data.shapes.forEach(({label},i)=>{
 $('shape').add(new Option(label,String(i)));
 const b=document.createElement('button');b.textContent=label;b.onclick=()=>{design=i;inspect()};$('shapes').append(b);
});
function row(p){
 const view=shape<0?data.shapes.map((o,i)=>[i,dark]):[[shape,false],[shape,true]];
 const swatches=pair(p,shape<0&&dark).map(ink=>'<i style="--ink:'+ink+'"></i>').join('');
 const cells=view.map(([i,d])=>'<button class="cell'+(d?' night':'')+'" data-index="'+i+'" aria-label="Inspect '+title(p)+' in '+data.shapes[i].label+(d?', dark':', light')+'">'+thumb(p,i,d)+'</button>').join('');
 return '<div class="row" data-id="'+p+'"><button class="scheme" aria-label="Inspect '+title(p)+'"><span class="title">'+serial(p)+title(p)+'</span><span class="dots">'+swatches+'</span></button>'+cells+'<button class="save" aria-pressed="'+saved.has(p)+'" aria-label="'+colors(p)+'" title="'+colors(p)+'">'+bookmark+'</button></div>';
}
function controls(){
 query('#saved .count').textContent=saved.size;
 $('picks').value=Array.from(saved,label).join(', ');
 query('.share').hidden=!filtered||!saved.size;
 $('copy').textContent='Copy picks';
}
function render(){
 const single=shape>=0, rows=filtered?current():data.schemes;
 query('main').className=single?'single':dark?'night':'';
 $('theme').hidden=single;
 query('.columns').innerHTML='<span>Palette</span>'+(single?['Light','Dark']:data.shapes.map(o=>o.label)).map(s=>'<span>'+s+'</span>').join('');
 $('list').innerHTML=rows.map(row).join('');
 $('refs').hidden=$('refHeading').hidden=filtered;
 $('refs').innerHTML=filtered?'':data.references.map(row).join('');
 query('.empty').hidden=rows.length>0;
 for(const [id,value] of [['theme',dark],['scope',filtered]])Array.from($(id).children).forEach((el,i)=>selected(el,Boolean(i)===value));
 controls();
}
function toggle(p){
 if(saved.has(p))saved.delete(p);else saved.add(p);
 try{localStorage.setItem(key,JSON.stringify([...saved]))}catch{}
 if(filtered)render();else{
  controls();
  const el=query('[data-id="'+p+'"] .save'); selected(el,saved.has(p));el.setAttribute('aria-label',colors(p));el.title=colors(p);
 }
 if(dialog.open) updatePin();
}
function updatePin(){
 selected($('pin'),saved.has(active));$('pin').setAttribute('aria-label',colors(active));$('pin').title=colors(active);
}
function pane(d){
 const mode=d?'dark':'light';
 const codes=pair(active,d).map((hex,i)=>'<button data-hex="'+hex+'" title="Copy '+(i?'accent':'lettering')+' color"><i style="--ink:'+hex+'"></i>'+hex+'</button>').join('');
 const links=[false,true].map(icon=>{
  const {name,svg}=weightArt(data,data.shapes[design].id,active,d,icon,false);
  const caption=icon?'Icon':'Wordmark';
  return '<a href="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg+'\n')+'" download="'+name+'" aria-label="Download '+mode+' '+caption.toLowerCase()+' SVG">'+download+caption+'</a>';
 }).join('');
 return '<div class="sample" role="group" aria-label="'+mode+' background"><div class="word">'+thumb(active,design,d)+'</div><div class="mark">'+thumb(active,design,d,true)+'</div><div class="codes">'+codes+'</div><div class="links">'+links+'</div></div>';
}
function inspect(){
 $('name').innerHTML=serial(active)+title(active);
 $('samples').innerHTML=pane(false)+pane(true);
 $('status').textContent='Select a color code to copy it.';
 $('prev').disabled=$('next').disabled=steps.length<2;
 Array.from($('shapes').children).forEach((el,i)=>selected(el,i===design));
 updatePin();
}
function advance(amount){
 const idx=steps.indexOf(active);
 active=steps[(idx+steps.length+amount)%steps.length];inspect();
}
function locate(y){
 const h=dialog.getBoundingClientRect().height;
 dialog.style.top=Math.max(9,Math.min(innerHeight-h-9,y-h/2))+'px';
}
query('main').onclick=e=>{
 const b=e.target.closest('button');
 if(!b)return;
 const p=b.closest('.row').dataset.id;
 if(b.classList.contains('save'))return toggle(p);
 restore=b;
 active=p;
 design=b.dataset.index!==undefined?Number(b.dataset.index):shape<0?design:shape;
 steps=current();inspect();dialog.showModal();
 const rect=b.getBoundingClientRect();locate(rect.top+rect.height/2);
};
dialog.onclose=()=>{if(restore?.isConnected)restore.focus({preventScroll:true})};
dialog.onclick=e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()}};
dialog.onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();advance(e.key==='ArrowLeft'?-1:1)}};
$('pin').onclick=()=>toggle(active);
$('prev').onclick=()=>advance(-1);
$('next').onclick=()=>advance(1);
$('close').onclick=()=>dialog.close();
$('samples').onclick=async e=>{
 const b=e.target.closest('[data-hex]');if(!b)return;
 try{await navigator.clipboard.writeText(b.dataset.hex);$('status').textContent=b.dataset.hex+' copied'}
 catch{const r=document.createRange();r.selectNodeContents(b);const s=getSelection();s.removeAllRanges();s.addRange(r);$('status').textContent='Color selected for copying.'}
};
$('picks').onclick=()=>{$('picks').select()};
$('copy').onclick=async()=>{
 try{await navigator.clipboard.writeText($('picks').value);$('copy').textContent='Copied'}
 catch{$('picks').select();$('copy').textContent='Text selected'}
};
Array.from($('scope').children).forEach((b,i)=>b.onclick=()=>{filtered=Boolean(i);render()});
Array.from($('theme').children).forEach((b,i)=>b.onclick=()=>{dark=Boolean(i);render()});
$('shape').onchange=()=>{shape=$('shape').value==='all'?-1:Number($('shape').value);render()};
$('back').onclick=()=>query('nav').scrollIntoView({block:'start'});
render();
</script>
</body>
</html>
