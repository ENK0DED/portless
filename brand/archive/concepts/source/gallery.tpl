<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · 30 logo studies</title>
<style>
:root{color-scheme:light dark;--paper:#fff;--night:#121316;--ui:var(--foreground,light-dark(#17181b,#f5f5f5));--quiet:var(--muted-foreground,light-dark(#5f646c,#abb0b8));--line:var(--border,light-dark(#dadddf,#42444a));--surface:var(--card,light-dark(#fff,#212226));--wash:var(--secondary,light-dark(#edeff2,#323439));--pick:light-dark(#185cd1,#91bcff);--curve:var(--radius,7px);font:14px/1.35 var(--font-sans,system-ui,sans-serif);color:var(--ui);font-synthesis:none}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1320px;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--ui);padding:0}
button,a{color:inherit;font:inherit;-webkit-tap-highlight-color:transparent;cursor:pointer}
button{border:none;background:none;padding:0}
button:focus-visible,a:focus-visible{outline:2px solid var(--pick);outline-offset:2px}
button:disabled{opacity:.5;cursor:default}
button svg,a svg{display:block}
nav,.segment,.choice,footer,.shelf,.detail-line,.sizes,.detail-head,.controls,.download,.footline,.links{display:flex;align-items:center}
nav{justify-content:space-between;margin:0 0 15px;gap:7px;flex-wrap:wrap}
.controls{gap:10px;justify-content:space-between}
.segment{border-radius:calc(var(--curve) + 1px);background:var(--wash);padding:3px;gap:1px}
.choice{padding:0 11px;height:29px;font-weight:520;letter-spacing:-.01em;justify-content:center;gap:6px;border-radius:calc(var(--curve) - 1px);color:var(--quiet);font-size:13px;white-space:nowrap;line-height:1}
.choice[aria-pressed=true]{color:var(--ui);background:var(--surface);box-shadow:0 1px 3px #0001}
.choice:not(:disabled):hover,.save:hover,.icon-btn:hover{color:var(--pick)}
#logos{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));column-gap:13px;row-gap:10px}
article{min-width:0}
.show{display:block;width:100%;position:relative;border-radius:var(--curve);overflow:hidden}
.show:after,.pair:after{content:'';position:absolute;inset:0;border:1px solid var(--line);border-radius:inherit;pointer-events:none;opacity:.7}
.show:hover:after{border-color:var(--pick);opacity:1}
.field{display:flex;align-items:center;justify-content:center;height:clamp(64px,9.45vw,117px);width:100%;background:var(--paper)}
.field.night,.size.night{background:var(--night);color:#e1e3e7}
.field svg{display:block;width:79%;height:71%;overflow:visible}
.symbol .field svg{height:60%;width:auto;max-width:68%;aspect-ratio:1}
[data-theme=day] article .night,[data-theme=night] article .day{display:none}
[data-theme=day] .field,[data-theme=night] .field{height:clamp(110px,16vw,196px)}
[data-theme=day] .field svg,[data-theme=night] .field svg{width:85%}
footer{justify-content:space-between;gap:2px;padding:0 0 0 2px;height:33px}
.caption{display:flex;gap:8px;align-items:center;font-size:13px;letter-spacing:-.012em;font-weight:540;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;flex:1;align-self:stretch}
.index{color:var(--quiet);font-size:.92em;font-weight:430;font-variant-numeric:tabular-nums}
.save,.icon-btn{width:30px;height:30px;flex:none;display:grid;place-items:center;color:var(--quiet);border-radius:5px}
.save{margin-right:-4px}
.save[aria-pressed=true]{color:var(--pick)}
.save[aria-pressed=true] path{fill:currentColor}
.icon-btn:hover,.save:hover{background:var(--wash)}
.footline{border-top:1px solid var(--line);margin-top:5px;padding:12px 0 3px;justify-content:space-between;font-size:12px;line-height:16px;color:var(--quiet);gap:10px}
.footline button{text-decoration:underline;text-underline-offset:3px}
#help{margin:0}
dialog{background:var(--surface);color:var(--ui);border:none;outline:none;border-radius:12px;padding:20px;position:fixed;width:min(648px,calc(100% - 24px));max-width:100%;max-height:calc(100% - 20px);margin:0 auto;box-shadow:0 14px 80px #0003}
dialog::backdrop{background:rgb(8 10 19/.52)}
.detail-head,.detail-line{justify-content:space-between;gap:8px}
.detail-head h2{margin:0;display:flex;align-items:baseline;gap:12px;letter-spacing:-.035em;font-size:23px;font-weight:610;flex:1}
.detail-head .index{font-size:16px;letter-spacing:0}
#idea{margin:9px 0 18px;font-size:14px;color:var(--quiet);max-width:62ch;line-height:1.55}
.pair{position:relative;overflow:hidden;border-radius:var(--curve)}
.pair .field{height:118px}
.pair .field svg{width:66%;height:72%}
.size{background:var(--paper);color:#202124;display:flex;align-items:center;justify-content:space-evenly;padding:0 8px 18px}
.size svg{display:block;flex:none}
.size span{display:flex;align-items:center;gap:6px;font-size:11px;font-variant-numeric:tabular-nums}
.detail-line{margin-top:15px;flex-wrap:wrap}
.links{gap:7px;flex-wrap:wrap}
.download{padding:8px 10px 8px 9px;border:1px solid var(--line);border-radius:var(--curve);text-decoration:none;font-size:12px;gap:6px;white-space:nowrap}
.download:hover{background:var(--wash)}
.shelf{gap:4px}
.shelf .save{margin:0}
#empty{grid-column:1 / -1;text-align:center;padding:35px 0}
[hidden]{display:none!important}
@media(min-width:950px){body{max-width:1260px}nav{margin:16px 0 22px}.field{height:clamp(92px,9.7vw,138px)}#logos{gap:19px 21px}footer{height:40px}.caption,.choice{font-size:14px}.caption{gap:11px}}
@media(max-width:634px){#logos{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 9px}.field{height:clamp(42px,11vw,61px)}.field svg{width:85%;height:78%}footer{height:30px;padding:0 0 0 1px}.caption{font-size:12px;gap:5px}.save{width:27px}.choice{height:28px;padding:0 8px;font-size:12px}nav{margin-bottom:10px;gap:7px}.controls{gap:6px}.pair .field{height:89px}.pair .field svg{width:80%}.detail-head h2{font-size:20px;gap:8px}.detail-head .index{font-size:13px}dialog{padding:14px}.links{display:grid;grid-template-columns:1fr 1fr;width:100%}.download{justify-content:center}.detail-line .shelf{width:100%;justify-content:space-between}.footline{font-size:11px}.size{padding:0 0 12px}.size span{gap:4px}}
@media(max-width:505px){.controls{width:100%}.filter{width:100%;justify-content:stretch}.filter button,.controls button{flex:1}.controls .segment{flex-grow:1}.caption{font-size:clamp(10.5px,3.12vw,12px)}}
@media(max-width:355px){.choice{font-size:11px;padding-inline:5px}.caption{font-size:10px;gap:3px}.save{width:22px}.size span{font-size:10px}.detail-head h2{font-size:16px}.field{height:42px}}
@media print{nav,.save,.footline,dialog{display:none!important}#logos{grid-template-columns:repeat(3,1fr);gap:3mm}article{break-inside:avoid}.field.day,.field.night{display:flex!important;height:19mm!important;print-color-adjust:exact;-webkit-print-color-adjust:exact}footer{height:7mm}.caption,.index{color:#111;font-size:10pt}}
</style>
</head>
<body>
<nav aria-label="Logo options">
 <div role="group" aria-label="Selection" class="segment filter"><button class="choice" data-filter="all" aria-pressed="true">All 30</button><button class="choice" data-filter="saved" aria-pressed="false">Saved <span id="count">0</span></button></div>
 <div class="controls">
  <div role="group" class="segment" aria-label="Artwork"><button class="choice" data-form="lock" aria-pressed="true">Logos</button><button class="choice" data-form="mark" aria-pressed="false">Icons</button></div>
  <div role="group" class="segment" aria-label="Background"><button class="choice" data-theme="both" aria-pressed="true">Both</button><button class="choice" data-theme="day" aria-pressed="false">Light</button><button class="choice" data-theme="night" aria-pressed="false">Dark</button></div>
 </div>
</nav>
<main id="logos" aria-label="Portless logo proposals"></main>
<div class="footline"><p id="help">Open a design to examine it at different sizes and get its SVGs.</p><button id="reset" hidden>Clear saved</button></div>
<dialog id="detail" aria-labelledby="heading" aria-describedby="idea">
 <div class="detail-head"><h2 id="heading"></h2><button class="save" id="keep"></button><button class="icon-btn" id="close" aria-label="Close design"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 5L19 19M19 5L5 19"/></svg></button></div>
 <p id="idea"></p>
 <div class="pair" id="pair"></div>
 <div class="detail-line"><div class="links" id="files"></div><div class="shelf"><button class="icon-btn" id="prev" aria-label="Previous design"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 5L8 12L15 19"/></svg></button><button class="icon-btn" id="next" aria-label="Next design"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 5L16 12L9 19"/></svg></button></div></div>
</dialog>
<script>
const data=ARTWORK_DATA
const q=s=>document.querySelector(s)
const storageKey='portless-identity-saved-1'
const bookmark='<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"><path d="M5 2.8h10a1 1 0 0 1 1 1v13.6l-6-3.8-6 3.8V3.8a1 1 0 0 1 1-1z"/></svg>'
const arrow='<svg width="13" height="13" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.5" fill="none"><path d="M8 1V11M4 7L8 11L12 7M2 12V14.5H14V12"/></svg>'
let saved=new Set()
try{saved=new Set(JSON.parse(localStorage.getItem(storageKey)||'[]').filter(v=>data.some(d=>d.id===v)))}catch{}
const state={filter:'all',form:'lock',theme:'both'}
const pane=q('#detail'),board=q('#logos')
let active,focusId
const visible=()=>data.filter(d=>state.filter==='all'||saved.has(d.id))
function art(d,night,small,inline=true){
 const s=(small?d.mark:d.lock).replaceAll('INK',d.inks[+night]).replaceAll('HUE',d.inks[2+Number(night)]).replaceAll('TONE',d.inks[4+Number(night)])
 return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+(small?'0 0 64 64':d.box.join(' '))+'" '+(inline?'aria-hidden="true"':'role="img" aria-label="portless"')+'>'+(inline?'':'<title>portless · '+d.name+'</title>')+s+'</svg>'
}
const title=d=>'<span class="index">'+d.id+'</span>'+d.name
const field=(d,i,small)=>'<div class="field '+(i?'night':'day')+'">'+art(d,i,small)+'</div>'
function draw(){
 const list=visible()
 board.dataset.theme=state.theme
 board.className=state.form==='mark'?'symbol':''
 board.innerHTML=list.map(d=>'<article data-id="'+d.id+'"><button class="show" aria-label="Open '+d.id+' '+d.name+'">'+field(d,0,state.form==='mark')+field(d,1,state.form==='mark')+'</button><footer><button class="caption">'+title(d)+'</button><button class="save"></button></footer></article>').join('')||'<p id="empty">Use the bookmark beside a name to compare designs here.</p>'
 for(const el of board.querySelectorAll('article')){
  const d=data.find(x=>x.id===el.dataset.id)
  for(const btn of el.querySelectorAll('button:not(.save)'))btn.onclick=()=>openDesign(d,btn)
  updateButton(el.querySelector('.save'),d)
 }
 for(const key in state)for(const btn of document.querySelectorAll('button[data-'+key+']')){
   btn.setAttribute('aria-pressed',btn.dataset[key]===state[key])
   btn.onclick=()=>{state[key]=btn.dataset[key];draw()}
 }
 q('#count').textContent=saved.size
 q('#reset').hidden=!saved.size||state.filter!=='saved'
}
function updateButton(btn,d){
 const isSaved=saved.has(d.id)
 btn.setAttribute('aria-pressed',isSaved)
 btn.title=(isSaved?'Remove from saved':'Save')+' · '+d.id+' '+d.name
 btn.setAttribute('aria-label',btn.title)
 btn.innerHTML=bookmark
 btn.onclick=()=>{
  if(isSaved)saved.delete(d.id);else saved.add(d.id)
  try{localStorage.setItem(storageKey,JSON.stringify([...saved]))}catch{}
  const visibleInGrid=btn!==q('#keep')
  if(!visibleInGrid)updateButton(btn,d)
  if(state.filter==='saved'&&visibleInGrid)draw()
  else{
   const sibling=q('article[data-id="'+d.id+'"] .save')
   if(sibling)updateButton(sibling,d)
   q('#count').textContent=saved.size
  }
  updateArrows()
 }
}
q('#reset').onclick=()=>{saved.clear();try{localStorage.removeItem(storageKey)}catch{}state.filter='all';draw()}
function updateArrows(){
 const count=visible().length
 q('#prev').disabled=q('#next').disabled=!count||(count===1&&visible()[0]===active)
}
function inspect(d){
 active=d
 q('#heading').innerHTML=title(d)
 q('#idea').textContent=d.idea
 q('#pair').innerHTML=[0,1].map(i=>field(d,i,false)+'<div class="size '+(i?'night':'day')+'">'+[16,24,32,48].map(sz=>'<span>'+art(d,i,true).replace('<svg ','<svg width="'+sz+'" height="'+sz+'" ') +sz+' px</span>').join('')+'</div>').join('')
 q('#files').innerHTML=['Logo light','Logo dark','Icon light','Icon dark'].map((name,i)=>'<a class="download" href="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(art(d,i%2,i>1,false))+'" download="portless-'+d.slug+'-'+name.toLowerCase().replace(' ','-')+'.svg">'+arrow+name+'</a>').join('')
 updateButton(q('#keep'),d)
 updateArrows()
}
function place(){
 if(!pane.open)return
 const h=pane.offsetHeight
 pane.style.top=Math.max(9,Math.min(innerHeight-h-9,anchor-h/2))+'px'
}
let anchor
function openDesign(d,el){
 focusId=d.id
 const rect=el.getBoundingClientRect()
 anchor=innerHeight>1050?rect.top+rect.height/2:innerHeight/2
 inspect(d)
 pane.showModal()
 place()
}
function move(step){
 const list=visible()
 if(!list.length)return
 const start=list.indexOf(active)
 inspect(start<0?list[0]:list[(start+step+list.length)%list.length])
 place()
}
q('#prev').onclick=()=>move(-1)
q('#next').onclick=()=>move(1)
q('#close').onclick=()=>pane.close()
pane.addEventListener('keydown',e=>{if(e.key==='ArrowRight')move(1);if(e.key==='ArrowLeft')move(-1)})
pane.addEventListener('click',e=>{if(e.target!==pane)return;const box=pane.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)pane.close()})
pane.addEventListener('close',()=>{if(state.filter==='saved'){draw();(q('article[data-id="'+focusId+'"] .show')||q('button[data-filter="saved"]')).focus({preventScroll:true})}})
addEventListener('resize',place)
draw()
</script>
</body></html>
