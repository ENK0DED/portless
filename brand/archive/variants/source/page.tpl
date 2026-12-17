<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · Lettering and color studies</title>
<style>
:root{
 color-scheme:light dark;
 --ui:var(--foreground,light-dark(#17181b,#f5f5f6));--soft:var(--muted-foreground,light-dark(#5f646c,#acaeb5));
 --line:var(--border,light-dark(#dadddf,#42444a));--surface:var(--card,light-dark(#fff,#212226));
 --wash:var(--secondary,light-dark(#edeff2,#323439));--pick:light-dark(#185cd1,#91bcff);
 --curve:var(--radius,7px);--night:#121316;
}
*{box-sizing:border-box}
body{margin:0 auto;padding:0;max-width:1260px;font:14px/1.35 var(--font-sans,system-ui,sans-serif);color:var(--ui);font-synthesis:none}
button,select,a,input{font:inherit;color:inherit}
button,select,a{cursor:pointer;-webkit-tap-highlight-color:transparent}
button,a{background:none;border:none;padding:0}
button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--pick);outline-offset:2px}
button:disabled{opacity:.45;cursor:default}
button:hover:not(:disabled),a:hover{color:var(--pick)}
button svg,a svg{display:block}
[hidden]{display:none!important}
nav,.tabs,.bar,.original,.label,.tag,.square,.detailHead,.detailTools,.links,.links a,.ink,.palette,.swatch,.samples,.sample,.foot,.share,.share button,.history{display:flex;align-items:center}
nav,.detailHead,.detailTools,.foot{justify-content:space-between}
nav{flex-wrap:wrap;gap:7px;margin-bottom:3px}
.tabs{border-radius:calc(var(--curve) + 1px);background:var(--wash);padding:3px;gap:1px}
.tabs button,select,.share button{height:30px;font-weight:520;letter-spacing:-.012em;border-radius:calc(var(--curve) - 1px);font-size:13px;white-space:nowrap;line-height:1}
.tabs button{padding:0 12px;color:var(--soft)}
.tabs button[aria-pressed=true]{color:var(--ui);background:var(--surface);box-shadow:0 1px 3px #0001}
#count{font-variant-numeric:tabular-nums;margin-left:4px}
.bar{gap:9px}
select{appearance:none;min-width:132px;border:1px solid var(--line);border-radius:var(--curve);background:none;width:100%;height:35px;padding:0 29px 0 11px}
option{background:var(--surface)}
.selectbox{position:relative}
.selectbox svg{position:absolute;right:9px;top:10px;pointer-events:none}
.share{gap:6px;padding:8px 0 5px}
.share input{background:transparent;flex:1;min-width:50px;border:1px solid var(--line);border-radius:var(--curve);padding:6px 9px;font-size:12px}
.share button{justify-content:center;gap:5px;padding:0 8px;background:var(--wash)}
section{padding-bottom:3px}.shortlist{margin-top:13px}.shortlist .ink{display:none}.shortlist .tag{font-size:12px;gap:6px}
header{height:44px;display:flex;align-items:center;gap:12px}
h2{display:flex;align-items:baseline;gap:8px;font-size:16px;letter-spacing:-.025em;font-weight:610;margin:0}
.idx{font-size:13px;font-variant-numeric:tabular-nums;font-weight:450;color:var(--soft);letter-spacing:0}
header:before{content:"";height:1px;background:var(--line);order:1;flex:1}
.original{order:2;gap:9px;color:var(--soft);font-size:12px;height:100%}
.original svg{width:85px;height:21px}
.original .original-dark{display:none}
@media (prefers-color-scheme:dark){.original .original-dark{display:block}.original .original-light{display:none}}
.rows{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px 12px}
article{min-width:0}
.art,.panel{width:100%;position:relative;display:block;overflow:hidden;border-radius:var(--curve)}
.art:after,.panel:after{content:'';position:absolute;inset:0;border:1px solid var(--line);border-radius:inherit;pointer-events:none;opacity:.76}
.art:hover:after{border-color:var(--pick);opacity:1}
.light{background:#fff;color:#161719}
.dark{background:var(--night);color:#e8e9eb}
.print{width:100%;display:flex;align-items:center;justify-content:center;height:clamp(58px,8.5vw,117px)}
.print svg{width:81%;height:73%;display:block}
main[data-mode=light] article .dark,main[data-mode=dark] article .light{display:none}
main:not([data-mode=both]) .print{height:clamp(100px,14.4vw,210px)}
.label{height:32px;gap:4px}
.tag{gap:8px;flex:1;height:100%;font-size:12.5px;font-weight:520;letter-spacing:-.01em;white-space:nowrap}
.tag b{font-weight:630;letter-spacing:0;font-size:12px;font-variant-numeric:tabular-nums}
.tag span{color:var(--soft)}
.square{justify-content:center;flex:none;width:29px;height:29px;border-radius:5px;color:var(--soft)}
.square:hover:not(:disabled){background:var(--wash)}
.label .square{margin-right:-4px}
.save[aria-pressed=true]{color:var(--pick)}
.save[aria-pressed=true] path{fill:currentColor}
.ink{width:23px;height:32px;position:relative}
.ink:before,.ink:after{content:"";position:absolute;top:10px;left:1px;width:12px;height:12px;border-radius:50%;background:var(--primary-ink);box-shadow:0 0 0 1px #9993}
.ink:after{left:10px;background:var(--contrast-ink)}
.ink:hover:after,.ink:hover:before{outline:1px solid var(--ui)}
.foot{border-top:1px solid var(--line);padding:10px 0 0;margin-top:8px;gap:8px;color:var(--soft);font-size:12px}
.foot button{text-decoration:underline;text-underline-offset:3px}
dialog{background:var(--surface);color:var(--ui);border:none;outline:none;border-radius:12px;padding:19px;position:fixed;width:min(670px,calc(100% - 24px));max-width:100%;max-height:calc(100% - 16px);margin:0 auto;box-shadow:0 12px 64px #0004}
dialog::backdrop{background:rgb(8 10 19/.52)}
.detailHead{gap:7px;margin-bottom:12px}
.detailHead h2{flex:1;font-size:19px;gap:9px}
.history{gap:2px}
.sample{padding:20px;flex-direction:column;justify-content:center;gap:15px}
.sample>.full{height:81px;display:flex;justify-content:center;width:100%}
.full svg{max-width:80%;height:100%;width:410px}
.samples{gap:30px;justify-content:center}
.samples span{display:flex;align-items:center;gap:8px;font-size:11px;font-variant-numeric:tabular-nums}
#types{margin-top:16px}
#types button{flex:1;padding:0 7px;font-size:12.5px}
#types button[aria-pressed=true]{color:var(--pick);font-weight:620}
.palette{gap:8px;flex-wrap:wrap;margin:15px 0}
.swatch{width:31px;height:31px;justify-content:center;border-radius:50%;position:relative}
.swatch:before{content:"";width:25px;height:25px;border-radius:50%;background:linear-gradient(135deg,var(--primary-ink) 49%,var(--contrast-ink) 50%);box-shadow:inset 0 0 0 1px #7772}
.swatch[aria-pressed=true]{box-shadow:0 0 0 1.5px var(--ui)}
.swatch:hover{background:var(--wash)}
#colorname{margin-left:auto;font-size:13px;font-weight:520}
.detailTools{border-top:1px solid var(--line);padding-top:13px;gap:10px}
.links{gap:7px;flex-wrap:wrap}
.links a{justify-content:center;gap:6px;font-size:12px;border:1px solid var(--line);border-radius:var(--curve);text-decoration:none;padding:8px 10px}
.links a:hover{background:var(--wash)}
#saveDetail{display:flex;align-items:center;gap:6px;font-size:13px;justify-content:center;padding:8px}
#empty{text-align:center;padding:30px 0;color:var(--soft)}
@media(prefers-color-scheme:dark){.ink,.swatch{--primary-ink:var(--primary-night)!important;--contrast-ink:var(--contrast-night)!important}}
@media(min-width:940px){nav{margin:12px 0}header{height:58px}.rows{gap:12px 20px}.tag,.tag b{font-size:14px}.label{height:38px}.original svg{width:109px;height:27px}}
@media(max-width:640px){
 .rows{grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 10px}
 header{height:37px;gap:8px}h2{font-size:14px}.idx,.original{font-size:11px}.original svg{width:70px;height:19px}
 .print{height:clamp(38px,10vw,62px)}.print svg{width:84%;height:78%}
 .label{height:28px;gap:2px}.tag{gap:5px;font-size:11px}.tag b{font-size:11px}.shortlist .tag{font-size:11px}.label .square{width:25px;height:25px}
 .tabs button{padding:0 8px;font-size:12px}.bar{gap:6px}select{font-size:12px;min-width:110px}
 .detailTools{flex-wrap:wrap}.links{display:grid;grid-template-columns:1fr 1fr;width:100%}#saveDetail{width:100%;min-height:32px}
 .detailHead h2{font-size:16px;gap:5px}dialog{padding:13px}.sample{gap:12px;padding:14px 9px}.sample>.full{height:60px}.full svg{max-width:88%}.samples{gap:14px}
 .palette{gap:5px;justify-content:space-between}.swatch{width:26px;height:26px}.swatch:before{height:21px;width:21px}#colorname{width:100%;text-align:center;margin:3px auto 0}
 #types{display:grid;grid-template-columns:repeat(4,1fr);margin-top:10px}#types button{font-size:11.5px;padding:0 3px}#types button:first-child{grid-row:span 2;height:100%}
 .foot{font-size:11px}.square{width:26px;height:26px}
}
@media(max-width:500px){
 nav{gap:6px}.bar,.scope{width:100%}.selectbox,.bar .tabs,.tabs button{flex:1}
 .detailHead{gap:3px}.detailHead .idx{font-size:12px}
}
@media(max-width:390px){.palette{display:grid;grid-template-columns:repeat(6,1fr);justify-items:center}#colorname{grid-column:span 6}}
@media(max-width:360px){.label .ink{display:none}.shortlist .tag{font-size:10px;gap:4px}.samples{gap:8px}.samples span{gap:4px}.tag{font-size:10px}.detailHead h2{font-size:14px}}
@media print{nav,.save,.foot,dialog,.share{display:none!important}.rows{grid-template-columns:repeat(3,1fr)}section{break-inside:avoid}.print.light,.print.dark{display:flex!important;height:16mm!important;print-color-adjust:exact;-webkit-print-color-adjust:exact}header{height:9mm}.label{height:7mm}.tag,.tag b,.idx{color:#111;font-size:9pt}}
</style>
</head>
<body>
<nav aria-label="Comparison options">
<div class="tabs scope" role="group" aria-label="Shortlist"><button data-scope="all" aria-pressed="true">All 30</button><button data-scope="saved" aria-pressed="false">Saved <span id="count">0</span></button></div>
<div class="bar">
<div class="selectbox"><select id="palettes" aria-label="Compare all designs in one palette"><option value="">Curated colors</option></select><svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4.5 7L10 12.5L15.5 7"/></svg></div>
<div class="tabs" role="group" aria-label="Background"><button data-mode="both" aria-pressed="true">Both</button><button data-mode="light" aria-pressed="false">Light</button><button data-mode="dark" aria-pressed="false">Dark</button></div>
</div>
</nav>
<div class="share" hidden><input readonly aria-label="Saved variants" id="codes"><button id="copy">Copy picks</button></div>
<main data-mode="both" aria-label="Type and color variations"></main>
<div class="foot"><span>Open any design to mix lettering and colors or download SVGs.</span><button hidden id="showall">Show all</button></div>
<dialog id="detail" aria-labelledby="heading">
 <div class="detailHead"><h2 id="heading"></h2><div class="history"><button class="square" id="prev" aria-label="Previous logo"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M13 4L7 10L13 16"/></svg></button><button class="square" id="next" aria-label="Next logo"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 4L13 10L7 16"/></svg></button></div><button class="square" id="close" aria-label="Close design"><svg width="19" height="19" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.7"><path d="M4 4L16 16M16 4L4 16"/></svg></button></div>
 <div class="panel" id="panel"></div>
 <div class="tabs" id="types" role="group" aria-label="Lettering"></div>
 <div class="palette" id="palette" role="group" aria-label="Color pair"><span id="colorname"></span></div>
 <div class="detailTools"><div class="links" id="downloads"></div><button id="saveDetail" class="save"></button></div>
</dialog>
<script>
const data=ASSETS_HERE
ENGINE_HERE

const q=s=>document.querySelector(s)
const all=s=>Array.from(document.querySelectorAll(s))
const board=q('main'), dialog=q('#detail'), types=q('#types'), palette=q('#palette')
const bookmark='<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"><path d="M5 2.8h10a1 1 0 0 1 1 1v13.6l-6-3.8-6 3.8V3.8a1 1 0 0 1 1-1z"/></svg>'
const arrow='<svg width="13" height="13" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.5" fill="none"><path d="M8 1V11M4 7L8 11L12 7M2 12V14.5H14V12"/></svg>'
const faceNames={O:{title:'Original',info:'Keep the original lettering'},...data.faces}
const colorName=k=>k==='original'?'Original colors':data.colors[k][0]
const caption=v=>v.letter==='O'?v.id+' Original':v.id+v.letter
const storageKey='portless-identity-type-picks-v1'
let saved=new Set(), scope='all',mode='both',anchor,active,sourceKey
const entry=id=>data.list.find(o=>o.id===id)
const makeKey=v=>v.id+v.letter+'/'+v.palette
function fromKey(key){
 const [prefix,palette]=key.split('/'),id=prefix.slice(0,2),letter=prefix.slice(2)
 if(!entry(id)||!Object.hasOwn(faceNames,letter)||(palette!=='original'&&!Object.hasOwn(data.colors,palette)))return
 return {id,letter,palette}
}
try{saved=new Set(JSON.parse(localStorage.getItem(storageKey)||'[]').filter(k=>typeof k==='string'&&fromKey(k)))}catch{}
const makeArt=(v,night,small=false,inline=true)=>artwork(data,v.id,v.letter,v.palette,night,small,inline)
const nameOf=v=>caption(v)+' '+colorName(v.palette)
const inks=(pal,id)=>{
 const orig=entry(id)?.inks
 const [,day,night]=pal==='original'?['',[orig[0],orig[2]].join(' ').replaceAll('#',''),[orig[1],orig[3]].join(' ').replaceAll('#','')]:data.colors[pal]
 const [c,d]=day.split(' '),[e,f]=night.split(' ')
 return '--primary-ink:#'+c+';--contrast-ink:#'+d+';--primary-night:#'+e+';--contrast-night:#'+f
}
const original=id=>({id,letter:'O',palette:'original'})
function allVariations(){
 if(scope==='saved')return [...saved].map(fromKey)
 return data.list.flatMap(o=>Object.entries(o.styles).map(([letter,s])=>({id:o.id,letter,palette:q('#palettes').value||s.palette})))
}
function renderCard(v){
 const key=makeKey(v), title=nameOf(v)
 const prints=[false,true].map(n=>'<div class="print '+(n?'dark':'light')+'">'+makeArt(v,n)+'</div>').join('')
 const savedView=scope==='saved'
 const code=savedView?caption(v):v.id+v.letter
 const subtitle=savedView?(v.palette==='original'?'Initial':colorName(v.palette)):faceNames[v.letter].title
 const tag='<button class="tag" data-open="'+key+'"><b>'+code+'</b><span>'+subtitle+'</span></button>'
 const color='<button class="ink" style="'+inks(v.palette,v.id)+'" title="'+colorName(v.palette)+'" aria-label="Change colors for '+title+'" data-open="'+key+'"></button>'
 return '<article><button class="art" data-open="'+key+'" aria-label="View '+title+'">'+prints+'</button><div class="label">'+tag+color+'<button class="square save" data-save="'+key+'">'+bookmark+'</button></div></article>'
}
function draw(){
 const shown=allVariations()
 let markup=''
 if(scope==='saved' && shown.length)markup='<div class="rows shortlist">'+shown.map(renderCard).join('')+'</div>'
 else for(const brand of data.list){
   const inGroup=shown.filter(v=>v.id===brand.id)
   if(!inGroup.length)continue
   const ref=original(brand.id)
   const reference='<button class="original" data-reference="'+brand.id+'">Original<span class="original-light">'+makeArt(ref,false)+'</span><span class="original-dark">'+makeArt(ref,true)+'</span></button>'
   markup+='<section><header><h2><span class="idx">'+brand.id+'</span>'+brand.name+'</h2>'+reference+'</header><div class="rows">'+inGroup.map(renderCard).join('')+'</div></section>'
 }
 board.innerHTML=markup||'<p id="empty">Use the bookmark beside any design to save a lettering and color combination.</p>'
 board.dataset.mode=mode
 q('.selectbox').hidden=scope==='saved'
 q('#showall').hidden=scope==='all'
 for(const el of all('[data-scope]'))el.setAttribute('aria-pressed',el.dataset.scope===scope)
 for(const el of all('button[data-mode]'))el.setAttribute('aria-pressed',el.dataset.mode===mode)
 updateSaved()
}
function updateSaved(){
 const names=[...saved].map(k=>nameOf(fromKey(k))).join(', ')
 q('#count').textContent=saved.size
 q('.share').hidden=!saved.size
 q('#codes').value=names
 q('#copy').textContent='Copy picks'
 for(const btn of all('[data-save]')){
  const on=saved.has(btn.dataset.save)
  btn.setAttribute('aria-pressed',on)
  const label=(on?'Remove from saved':'Save')+' '+nameOf(fromKey(btn.dataset.save))
  btn.setAttribute('aria-label',label)
  btn.title=label
 }
}
function toggle(k){
 saved.has(k)?saved.delete(k):saved.add(k)
 try{localStorage.setItem(storageKey,JSON.stringify([...saved]))}catch{}
 if(scope==='saved'&&!dialog.open)draw()
 else updateSaved()
 if(dialog.open)showSelection()
}
q('#codes').onclick=e=>e.target.select()
q('#copy').onclick=async()=>{
 const input=q('#codes'),btn=q('#copy')
 input.select()
 try{await navigator.clipboard.writeText(input.value);btn.textContent='Copied'}
 catch{try{btn.textContent=document.execCommand('copy')?'Copied':'Text selected'}catch{btn.textContent='Text selected'}}
}
for(const button of all('[data-scope]'))button.onclick=()=>{scope=button.dataset.scope;draw()}
q('#showall').onclick=()=>{scope='all';draw()}
for(const button of all('button[data-mode]'))button.onclick=()=>{
 mode=button.dataset.mode
 board.dataset.mode=mode
 for(const el of all('button[data-mode]'))el.setAttribute('aria-pressed',el.dataset.mode===mode)
}
for(const [id,pal] of Object.entries({original:['Original colors'],...data.colors})){
 q('#palettes').add(new Option(pal[0],id))
 const btn=document.createElement('button')
 btn.className='swatch';btn.style.cssText=inks(id,'01');btn.title=pal[0];btn.dataset.pal=id
 btn.setAttribute('aria-label',pal[0]);btn.onclick=()=>{active.palette=id;showSelection()}
 palette.insertBefore(btn,q('#colorname'))
}
q('#palettes').onchange=draw
for(const [k,face] of Object.entries(faceNames)){
 const btn=document.createElement('button')
 btn.dataset.letter=k;btn.textContent=face.title;btn.title=face.info
 btn.onclick=()=>{active.letter=k;showSelection()}
 types.append(btn)
}
function showSelection(){
 const v=active,ref=v.letter==='O',on=saved.has(makeKey(v))
 const idLabel=ref?v.id+' Original':v.id+v.letter
 q('#heading').innerHTML='<span class="idx">'+idLabel+'</span>'+entry(v.id).name
 q('#panel').innerHTML=[false,true].map(n=>{
   const sizes=[16,24,32,48].map(px=>'<span>'+makeArt(v,n,true).replace('<svg ','<svg width="'+px+'" height="'+px+'" ')+px+' px</span>').join('')
   return '<div class="sample '+(n?'dark':'light')+'"><div class="full">'+makeArt(v,n)+'</div><div class="samples">'+sizes+'</div></div>'
 }).join('')
 q('[data-pal="original"]').style.cssText=inks('original',v.id)
   q('#colorname').textContent=colorName(v.palette)
   for(const btn of all('[data-pal]'))btn.setAttribute('aria-pressed',btn.dataset.pal===v.palette)
   for(const btn of all('[data-letter]'))btn.setAttribute('aria-pressed',btn.dataset.letter===v.letter)
   q('#saveDetail').setAttribute('aria-pressed',on)
   q('#saveDetail').innerHTML=bookmark+(on?'Saved':'Save')
 q('#downloads').innerHTML=['Logo light','Logo dark','Icon light','Icon dark'].map((name,i)=>{
  const args=[data,v.id,v.letter,v.palette,!!(i%2),i>1]
  return '<a download="'+filename(...args)+'" href="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(artwork(...args))+'">'+arrow+name+'</a>'
 }).join('')
 place()
}
function place(){
 if(dialog.open)dialog.style.top=Math.max(8,Math.min(innerHeight-dialog.offsetHeight-8,anchor-dialog.offsetHeight/2))+'px'
}
function openDesign(v,btn){
 active={...v};sourceKey=makeKey(v)
 const rect=btn.getBoundingClientRect()
 anchor=innerHeight>1000?rect.top+rect.height/2:innerHeight/2
 showSelection()
 dialog.showModal();place()
}
function move(step){
 const i=data.list.findIndex(d=>d.id===active.id)
 active.id=data.list[(i+step+data.list.length)%data.list.length].id
 showSelection()
}
board.onclick=e=>{
 const btn=e.target.closest('button')
 if(!btn)return
 if(btn.dataset.open)openDesign(fromKey(btn.dataset.open),btn)
 else if(btn.dataset.reference)openDesign(original(btn.dataset.reference),btn)
 else if(btn.dataset.save)toggle(btn.dataset.save)
}
q('#prev').onclick=()=>move(-1)
q('#next').onclick=()=>move(1)
q('#saveDetail').onclick=()=>toggle(makeKey(active))
q('#close').onclick=()=>dialog.close()
dialog.addEventListener('keydown',e=>{if(e.key==='ArrowRight')move(1);if(e.key==='ArrowLeft')move(-1)})
dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const b=dialog.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dialog.close()})
dialog.addEventListener('close',()=>{if(scope==='saved'){draw();(q('[data-open="'+sourceKey+'"]')||q('[data-scope="saved"]')).focus({preventScroll:true})}})
addEventListener('resize',place)
draw()
</script>
</body></html>
