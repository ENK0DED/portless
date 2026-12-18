<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · Crossover</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--edge:var(--border,light-dark(#dddeda,#383938));--soft:var(--muted,light-dark(#f3f3f1,#262725));--label:var(--muted-foreground,light-dark(#666a68,#b2b4b1));--round:var(--radius,12px)}
body{margin:0 auto;max-width:980px;color:var(--foreground,light-dark(#1d201f,#efefed));font:14px/1.35 var(--font-sans,system-ui,sans-serif);font-variant-numeric:tabular-nums}
button,select,a,input{font:inherit;color:inherit;cursor:pointer;margin:0}
button,select,a{border:0;background:transparent;text-decoration:none}
button,select{font-weight:550;padding:0}
button:focus-visible,select:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid var(--ring,#4582d3);outline-offset:3px}
nav,.under,.range,.links,.strip,.toggle,.fields,.flag{display:flex;align-items:center}
nav,.under,.range{justify-content:space-between;gap:12px}
.fields{gap:9px}
.field{position:relative;display:flex;align-items:center}
.field svg,.field i{position:absolute;pointer-events:none}
.field svg{right:11px;width:13px}
.field i{left:12px}
select{appearance:none;padding:0 31px 0 12px;border:1px solid var(--edge);height:36px;border-radius:9px;width:165px;font-size:13px}
#color{width:143px;padding-left:34px}
option{background:var(--background,Canvas);color:var(--foreground,CanvasText)}
i{display:inline-block;width:11px;height:11px;border-radius:50%;background:var(--swatch);box-shadow:inset 0 0 0 1px #0000000c}
.toggle{border-radius:10px;padding:3px;background:var(--soft);gap:2px}
.toggle button{padding:0 13px;color:var(--label);height:30px;font-size:13px;border-radius:7px;white-space:nowrap;display:flex;gap:7px;align-items:center;justify-content:center}
.toggle button[aria-pressed=true]{color:inherit;background:var(--card,light-dark(#fff,#454643));box-shadow:0 1px 3px #0001,0 0 0 1px #00000008}
.toggle svg,.under svg{width:15px;height:15px}
.toggle button:hover,.links a:hover{color:inherit}
#sheet,.prints{border-radius:var(--round);box-shadow:inset 0 0 0 1px #8f949422;overflow:hidden}
#sheet{margin:14px 0 0;padding:16px;background:#fff;color:#626468}
#sheet.night{background:#121417;color:#b9babc}
.compare{display:grid;grid-template-columns:1fr 25px 1fr;align-items:center;gap:8px;margin:6px auto 0;max-width:680px}
figure{margin:0;text-align:center;min-width:0}
figcaption{font-size:13px;letter-spacing:.01em;font-weight:530;line-height:20px}
.large{margin:10px auto 0;width:75%;max-width:222px}
.large svg{display:block;width:100%;height:auto}
.right{width:100%;margin-top:30px;opacity:.63}
#word{border-top:1px solid #93959740;margin-top:20px;padding:22px 0 6px}
#word svg{width:62%;max-width:430px;display:block;margin:auto}
.under{margin-top:9px;font-size:13px}
.flag{gap:8px;cursor:pointer;min-height:32px}
.flag input{accent-color:var(--foreground,#697461);width:15px;height:15px}
.links{gap:18px}
.links a{display:flex;align-items:center;gap:6px;font-weight:530;min-height:32px;color:var(--label)}
.range{margin:22px 0 12px}
.range .toggle button{height:28px;padding:0 11px;font-size:12px}
h2{font-size:16px;letter-spacing:-.02em;font-weight:620;margin:0}
.grid{display:grid;gap:15px}
.row{width:100%;display:block;text-align:left;border-radius:var(--round)}
.caption{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:450;color:var(--label);margin:0 0 6px}
.caption b{font-weight:600;color:var(--foreground,light-dark(#1d201f,#efefed))}
.caption i{width:9px;height:9px;margin-left:4px}
.caption svg{width:15px;margin-left:auto}
.row:not([aria-pressed=true]) .caption svg{display:none}
.prints{display:grid;grid-template-columns:1fr 1fr;position:relative}
.prints:after{content:"";position:absolute;inset:0;border:1px solid #8f949427;border-radius:inherit;pointer-events:none}
.prints>span{display:flex;justify-content:center;align-items:center;width:100%;min-width:0;height:clamp(72px,13.2vw,134px);background:#fff}
.prints>span:last-child{background:#121417}
.prints svg{width:76%;height:80%}
button.row:hover .prints{outline:2px solid var(--edge);outline-offset:2px}
#refs{border-top:1px solid var(--edge);margin-top:22px;padding-top:16px;display:grid;grid-template-columns:1fr 1fr;gap:12px}
#refs h2{grid-column:1/-1;font-size:14px}
#refs h2 span{color:var(--label);font-weight:400;margin-left:5px}
#refs .prints>span{height:clamp(49px,8.5vw,93px)}
#refs .prints svg{width:84%}
@media(min-width:850px){select,.toggle button,.caption,.under,figcaption{font-size:14px}}
@media(max-width:550px){
 nav,.fields,.under{gap:6px}.fields{flex:1}
 .field{flex:1;min-width:0}.field svg{right:6px;width:12px}.field i{left:8px;width:9px;height:9px}
 select,#color{width:100%;padding:0 21px 0 8px;height:34px;font-size:12px}#color{padding-left:22px}
 #mode span{display:none}#mode button{height:28px;width:30px;padding:0}
 #sheet{margin-top:10px}.compare{gap:0;grid-template-columns:1fr 16px 1fr;margin-top:0}
 figcaption{font-size:12px}.large{width:86%;margin-top:7px}
 #word{margin-top:13px;padding:14px 0 0}#word svg{width:80%}
 .under,.range .toggle button,.caption{font-size:12px}.links{gap:11px}.links a,.flag{gap:4px}
 .range{margin:16px 0 12px;gap:5px}.range .toggle button{padding:0 8px}
 .grid{gap:12px}h2{font-size:15px}.prints svg{width:84%}.prints>span{height:17vw;min-height:52px}
 #refs{grid-template-columns:1fr}.caption{margin-bottom:5px}#refs .prints>span{height:17vw}
}
@media(max-width:380px){.under .extra{display:none}.range .toggle button{padding:0 6px}select,#color{font-size:11px}.field svg{right:4px}select{padding-left:6px}.field:first-child{flex:1.13}}
</style>
</head>
<body>
<nav aria-label="Inspect the lettering">
 <div class="fields">
  <div class="field"><select id="style" aria-label="Lettering"></select><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></div>
  <div class="field"><i id="dot"></i><select id="color" aria-label="Palette"></select><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 6 4.5 4 4.5-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></div>
 </div>
 <div id="mode" class="toggle" role="group" aria-label="Background">
  <button aria-pressed="true" aria-label="Light"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="4"/><path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.6 3.6 5 5m10 10 1.4 1.4m0-12.8L15 5M5 15l-1.4 1.4"/></svg><span>Light</span></button>
  <button aria-pressed="false" aria-label="Dark"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 11.4a8 8 0 1 1-9.3-9.3 7 7 0 0 0 9.3 9.3Z"/></svg><span>Dark</span></button>
 </div>
</nav>
<main>
 <div id="sheet">
  <div class="compare">
   <figure><figcaption id="beforeLabel">Before</figcaption><div class="large" id="plain"></div></figure>
   <svg class="right" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h17m-7-7 7 7-7 7"/></svg>
   <figure><figcaption id="caption">With gap</figcaption><div class="large" id="joined"></div></figure>
  </div>
  <div id="word"></div>
 </div>
 <div class="under">
  <label class="flag"><input type="checkbox" id="isolate">Show removed ink</label>
  <div class="links"><a id="logo"></a><a id="icon"></a></div>
 </div>
 <div class="range">
  <h2>29 Crossover</h2>
  <div class="toggle" id="range" role="group" aria-label="Compare designs">
   <button aria-pressed="true">Favorites</button><button aria-pressed="false">All 7 styles</button>
  </div>
 </div>
 <div id="picks" class="grid"></div>
 <aside id="refs"><h2>26 Pinpoint <span>Unchanged</span></h2></aside>
</main>
<script>
const data=ASSETS_HERE
ENGINE_HERE
const $=id=>document.getElementById(id);
// Keep the previous artwork as a reference, separate from the SVG exports.
const previous={...data,list:[{...data.list.find(item=>item.id==='29'),...data.uncut}]};
const styles={O:'Original',...Object.fromEntries(Object.entries(data.faces).map(([k,v])=>[k,v.title]))};
const label=k=>k==='O'?'29 Original':'29'+k+' '+styles[k];
const palettes=['vermilion','clover','cobalt','original',...Object.keys(data.colors).filter(p=>!['vermilion','clover','cobalt'].includes(p))];
const tone=p=>p==='original'?'Original':data.colors[p][0];
const swatch=(p,n=false)=>p==='original'?data.list.find(o=>o.id==='29').inks[2+Number(n)]:'#'+data.colors[p][n?2:1].split(' ')[1];
for(const k in styles)$('style').add(new Option(label(k),k));
for(const p of palettes)$('color').add(new Option(tone(p),p));
const arrow='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1v9m-3.5-3L8 10.5 11.5 7m-10 4v3h13v-3"/></svg>';
const check='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 8l4 4 8-8"/></svg>';
const favs=[['O','vermilion'],['O','clover'],['C','vermilion'],['C','clover']];
let dark=false,all=false;
function control(id,value,fn){
 const buttons=Array.from($(id).children);
 buttons.forEach((b,i)=>{b.setAttribute('aria-pressed',String(i===Number(value))); b.onclick=()=>fn(Boolean(i))});
}
function tile(k,p,id='29'){
 const link=id==='29',row=document.createElement(link?'button':'div');
 row.className='row';
 const name=link?label(k):'26 Original';
 row.innerHTML='<span class="caption"><b>'+name+'</b><i style="--swatch:'+swatch(p)+'"></i>'+tone(p)+(link?check:'')+'</span><span class="prints">'+[false,true].map(n=>'<span>'+artwork(data,id,k,p,n,false,true)+'</span>').join('')+'</span>';
 if(link){
  row.setAttribute('aria-pressed',String($('style').value===k && $('color').value===p));
  row.setAttribute('aria-label','Inspect '+name+' '+tone(p));
  row.onclick=()=>{
   $('style').value=k;$('color').value=p;render();
   $('style').focus({preventScroll:true});document.querySelector('nav').scrollIntoView({block:'start'});
  };
 }
 return row;
}
function render(){
 const k=$('style').value,p=$('color').value,showCuts=$('isolate').checked;
 control('mode',dark,n=>{dark=n;render()});
 control('range',all,n=>{all=n;render()});
 $('sheet').classList.toggle('night',dark);
 $('dot').style.setProperty('--swatch',swatch(p,matchMedia('(prefers-color-scheme:dark)').matches));
 const args=[data,'29',k,p,dark];
 const mark=artwork(...args,true,true).replace('0 0 64 64','0 10 64 44');
 const before=artwork(previous,'29',k,p,dark,true,true).replace('0 0 64 64','0 10 64 44');
 $('plain').innerHTML=before;
 $('joined').innerHTML=mark;
 if(showCuts){
  // Let the uncut letterforms show through the two gaps at reduced opacity.
  // Leave the actual artwork and both downloads untouched.
  const source=$('plain').querySelector('svg>g').cloneNode(true);
  Array.from(source.querySelectorAll('path')).at(-1).remove();
  source.setAttribute('opacity','0.23');
  $('joined').querySelector('svg').prepend(source);
 }
 $('caption').textContent=showCuts?'Removed ink':'With gap';
 $('word').innerHTML=artwork(...args,false,true);
 for(const icon of [false,true]){
  const el=$(icon?'icon':'logo');
  el.href='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(artwork(...args,icon)+'\n');
  el.download=filename(...args,icon);
  el.innerHTML=arrow+(icon?'Icon':'Logo')+'<span class="extra"> SVG</span>';
  el.setAttribute('aria-label','Download '+(dark?'dark':'light')+' '+(icon?'icon':'wordmark')+' SVG');
 }
 $('picks').replaceChildren(...(all?Object.keys(styles).map(key=>[key,p]):favs).map(([a,b])=>tile(a,b)));
}
for(const p of ['vermilion','clover'])$('refs').append(tile('O',p,'26'));
for(const id of ['style','color','isolate'])$(id).onchange=render;
render();
</script>
</body>
</html>
