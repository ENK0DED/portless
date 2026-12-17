<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · 29C Rounded</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--edge:var(--border,light-dark(#dcdfdf,#383a3b));--quiet:var(--muted-foreground,light-dark(#5f6669,#b2b6b9));--surface:var(--muted,light-dark(#f0f1f1,#26282b));--paper:var(--card,light-dark(#fff,#393b3e));--round:var(--radius,12px);--night:#121417}
body{margin:0 auto;max-width:980px;color:var(--foreground,light-dark(#202022,#f1f1ef));font:14px/1.35 var(--font-sans,system-ui,sans-serif);font-variant-numeric:tabular-nums}
button,a,input{font:inherit;color:inherit;cursor:pointer;margin:0}
button,a{background:transparent;text-decoration:none;padding:0;border:none}
button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid var(--ring,#326bd4);outline-offset:3px}
h1,h2,figure{margin:0}
h1,h2{font-size:16px;letter-spacing:-.02em;font-weight:625}
h1{font-size:17px}
nav,.heading,.bar,.sizes,.actions,.toggle,.toggle button,.side,.name,.number{display:flex;align-items:center}
nav,.heading,.bar{justify-content:space-between;gap:12px}
nav{margin-bottom:13px}
.toggle{background:var(--surface);padding:3px;gap:2px;border-radius:10px}
.toggle button{color:var(--quiet);gap:7px;line-height:30px;font-weight:550;font-size:13px;padding:0 12px;border-radius:7px;justify-content:center}
.toggle button[aria-pressed=true]{color:inherit;background:var(--paper);box-shadow:0 0 0 1px #0000000a,0 1px 3px #0001}
.toggle button:hover,.actions a:hover{color:inherit}
i{display:inline-block;width:10px;height:10px;border-radius:50%;box-shadow:inset 0 0 0 1px #00000013;background:var(--spot)}
.red{--spot:#D33E11}.green{--spot:#258137}
.side{flex-direction:column;justify-content:space-between;min-width:0;padding:24px 12px 12px;color:#444a4c}
.side:last-child{background:var(--night);color:#c1c5cb}
.side:first-child{background:#fff}
#hero,.pair,.specimens{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
#hero,.pair{overflow:hidden;position:relative;border-radius:var(--round)}
#hero:after,.pair:after{content:'';position:absolute;inset:0;border-radius:inherit;border:1px solid #93969947;pointer-events:none}
.logo{width:93%}
.logo svg,.sizes svg,.specimens svg{display:block;width:100%;height:auto}
.sizes{justify-content:center;gap:19px;margin:10px 0 17px}
.sizes svg{flex:none}
.actions{font-size:12px;gap:18px;justify-content:center;width:92%;border-top:1px solid #95989c42;padding-top:10px}
.actions a{display:flex;align-items:center;color:inherit;gap:5px;font-weight:530;min-height:24px;opacity:.9;border-radius:3px}
.actions a:hover{opacity:1;text-decoration:underline;text-underline-offset:3px}
.actions svg,.toggle svg{width:15px;height:15px}
.bar{margin:14px 0 0;gap:17px}
.bar label{font-size:13px;font-weight:550;white-space:nowrap}
input[type=range]{appearance:none;background:none;min-width:0;height:30px;flex:auto;accent-color:var(--accent-ink);border-radius:8px;touch-action:pan-y}
input::-webkit-slider-runnable-track{background:linear-gradient(to right,var(--accent-ink) 0% var(--ratio),var(--edge) var(--ratio) 100%);height:5px;border-radius:4px}
input::-moz-range-track{height:5px;border-radius:4px;background:var(--edge)}
input::-moz-range-progress{height:5px;border-radius:4px;background:var(--accent-ink)}
input::-webkit-slider-thumb{appearance:none;background:var(--accent-ink);border:2px solid var(--background,#fff);border-radius:50%;width:18px;height:18px;margin-top:-6.5px;box-shadow:0 0 0 1px #8883}
input::-moz-range-thumb{background:var(--accent-ink);border:2px solid var(--background,#fff);border-radius:50%;width:15px;height:15px}
output{min-width:58px;border:1px solid var(--edge);text-align:center;line-height:28px;border-radius:7px;font-size:13px;font-weight:600}
.heading{margin:24px 0 11px}
.heading .toggle button{line-height:28px;height:28px;font-size:12px}
.grid{display:grid;gap:13px}
.name{font-size:13px;font-weight:590;gap:7px;margin-bottom:5px;letter-spacing:-.005em}
.number,.note{color:var(--quiet);font-weight:425;font-size:13px}
.number{gap:6px}
#weights .name{display:flex}
.pair{background:#fff}
.dark .pair{background:var(--night)}
.pair>*{width:100%;min-width:0;display:grid;place-items:center;padding:0 16px;height:clamp(62px,13vw,132px);position:relative}
.pair>*+*{border-left:1px solid #96989c3d}
.pair button:focus-visible{outline-offset:-3px}
.pair button:hover{background:#8881}
.pair button[aria-pressed=true]:after{content:"";position:absolute;inset:0;border:2px solid var(--spot);border-radius:inherit}
.pair button:first-child{border-radius:var(--round) 0 0 var(--round)}
.pair button:last-child{border-radius:0 var(--round) var(--round) 0}
.pair svg{display:block;width:85%;max-height:85%;overflow:visible}
.dark .red{--spot:#ff5900}.dark .green{--spot:#96ed4d}
.pick{display:inline-block;position:absolute;right:9px;top:8px;width:15px;height:15px;border-radius:50%;background:var(--spot);color:#fff}
.dark .pick{color:#121417}
.pick svg{width:100%;height:100%;max-height:none}
[aria-pressed=false] .pick{display:none}
#others,.sampleBlock{border-top:1px solid var(--edge);margin-top:22px;padding-top:16px}
#others .heading{margin:0 0 12px}
#others h2,.sampleBlock h2{font-size:15px}
.specimens{gap:14px 24px;margin-top:12px}
.specimens figure{min-width:0}
.specimens figcaption{font-size:12px;color:var(--quiet);font-weight:510}
.specimens svg{width:74%;max-width:234px;margin-top:3px}
@media(min-width:850px){.name,.bar label,output,.toggle button,.actions a,.specimens figcaption,.note,.number{font-size:14px}.logo{width:88%}}
@media(max-width:550px){
 nav{margin-bottom:10px;gap:5px}h1{font-size:15px}.toggle button{font-size:12px;padding:0 9px;gap:5px;line-height:28px}.toggle i{width:8px;height:8px}
 .side{padding:16px 6px 7px}.logo{width:96%}.sizes{gap:8px;margin:8px 0}
 .sizes svg:last-child{max-width:48px}
 .actions{gap:11px;width:95%;padding-top:5px}.actions a{font-size:11px;gap:3px}.actions svg{width:12px;height:12px}
 .bar{margin-top:10px;gap:12px}.bar label,output{font-size:12px}output{min-width:49px;line-height:26px}
 .heading{margin:16px 0 10px}.heading .toggle button{padding:0 8px;gap:4px;font-size:12px}
 h2,#others h2,.sampleBlock h2{font-size:14px}.name,.note,.number{font-size:12px}.name{margin-bottom:4px}
 .grid{gap:10px}.pair>*{padding:0 8px;height:18vw;min-height:54px}.pair svg{width:94%;max-height:90%}
 .pick{right:4px;top:4px;width:11px;height:11px}#others,.sampleBlock{margin-top:18px;padding-top:14px}
 .specimens{gap:12px}.specimens figcaption{font-size:11px}.specimens svg{width:95%}
}
@media(max-width:359px){.toggle button{padding:0 6px}.actions a{font-size:10px}.actions{gap:8px}.side{padding-left:3px;padding-right:3px}.heading{gap:6px}.sizes svg:first-child{display:none}.note{font-size:11px}}
</style>
</head>
<body>
<nav aria-label="29C lettering">
 <h1>29C Rounded</h1>
 <div class="toggle" role="group" aria-label="Preview palette" id="colors">
  <button class="red" data-tone="vermilion" aria-pressed="true"><i></i>Vermilion</button>
  <button class="green" data-tone="clover" aria-pressed="false"><i></i>Clover</button>
 </div>
</nav>
<main>
 <div id="hero"></div>
 <div class="bar">
  <label for="slider">Stroke width</label>
  <input id="slider" type="range" min="0" max="60" step="1" value="30">
  <output for="slider" id="value">+30%</output>
 </div>
 <section id="chart">
  <div class="heading">
   <h2>Compare weights</h2>
   <div id="theme" class="toggle" role="group" aria-label="Comparison background">
    <button aria-pressed="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="4"/><path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.6 3.6 5 5m10 10 1.4 1.4m0-12.8L15 5M5 15l-1.4 1.4"/></svg>Light</button>
    <button aria-pressed="false"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 11.4a8 8 0 1 1-9.3-9.3 7 7 0 0 0 9.3 9.3Z"/></svg>Dark</button>
   </div>
  </div>
  <div id="weights" class="grid"></div>
  <div id="others">
   <div class="heading"><h2>Other favorites</h2><span class="note">Original lettering</span></div>
   <div id="refs" class="grid"></div>
  </div>
 </section>
 <section class="sampleBlock">
  <h2>Font samples</h2>
  <div class="specimens">
   FONT_SAMPLES_HERE
  </div>
 </section>
</main>
<script>
const data=WEIGHTS_HERE
ARTWORK_HERE
const $=id=>document.getElementById(id);
const palettes=Object.keys(data.colors);
const names={0:"Original",15:"Medium",30:"Bold",45:"Extra Bold",60:"Heavy",pinpoint:"26 Pinpoint",crossover:"29 Crossover"};
const arrow='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1v9m-3.5-3L8 10.5 11.5 7m-10 4v3h13v-3"/></svg>';
const tick='<span class="pick"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 8.3 7 10.6l4.6-5.2"/></svg></span>';
let tone='vermilion',dark=false;
const slider=$('slider');
function preview(n,p,d,icon=false){return weightArt(data,n,p,d,icon,true).svg}
function renderSide(n,d){
 const mode=d?'dark':'light';
 const word=preview(n,tone,d);
 const icon=preview(n,tone,d,true);
 const sizes=[16,32,64].map(w=>icon.replace('<svg ','<svg style="width:'+w+'px" ')).join('');
 const downloads=[false,true].map(symbol=>{
  const {name,svg}=weightArt(data,n,tone,d,symbol,false);
  const title='Download '+mode+' '+(symbol?'icon':'wordmark')+' SVG';
  return '<a download="'+name+'" title="'+title+'" aria-label="'+title+'" href="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg+'\n')+'">'+arrow+(symbol?'Icon':'Wordmark')+'</a>';
 }).join('');
 return '<div class="side" role="group" aria-label="'+mode+' background"><div class="logo">'+word+'</div><div class="sizes">'+sizes+'</div><div class="actions">'+downloads+'</div></div>';
}
function choose(){
 const n=Number(slider.value);
 $('hero').innerHTML=renderSide(n,false)+renderSide(n,true);
 $('value').textContent=n?'+'+n+'%':'0%';
 slider.setAttribute('aria-valuetext',n?n+' percent heavier':'Original');
 slider.style.setProperty('--ratio',n/60*100+'%');
 const ink=matchMedia('(prefers-color-scheme:dark)').matches?2:1;
 slider.style.setProperty('--accent-ink','#'+data.colors[tone][ink].split(' ')[1]);
 for(const el of document.querySelectorAll('button[data-tone]')){
  el.setAttribute('aria-pressed',String(tone===el.dataset.tone&&(!el.hasAttribute('data-n')||n===Number(el.dataset.n))));
 }
}
function pair(n){
 const isWeight=typeof n==='number',caption=names[n];
 const title=caption+(isWeight&&n?'<span class="number">+'+n+'%</span>':'');
 const duo=palettes.map((p,i)=>{
  const label=caption+' '+data.colors[p][0],shape=preview(n,p,dark);
  return isWeight?'<button class="'+(i?'green':'red')+'" data-n="'+n+'" data-tone="'+p+'" aria-label="Preview '+label+'">'+shape+tick+'</button>':'<div role="img" aria-label="'+label+'">'+shape+'</div>';
 }).join('');
 return '<div><div class="name">'+title+'</div><div class="pair">'+duo+'</div></div>';
}
function render(){
 $('chart').classList.toggle('dark',dark);
 $('weights').innerHTML=[0,15,30,45,60].map(pair).join('');
 $('refs').innerHTML=['pinpoint','crossover'].map(pair).join('');
 Array.from($('theme').children).forEach((el,i)=>{
  el.setAttribute('aria-pressed',String(i===Number(dark)));
  el.onclick=()=>{dark=Boolean(i);render()};
 });
 choose();
}
$('colors').onclick=event=>{
 const button=event.target.closest('button');
 if(!button)return;
 tone=button.dataset.tone;
 choose();
};
$('weights').onclick=event=>{
 const button=event.target.closest('button');
 if(!button)return;
 tone=button.dataset.tone;slider.value=button.dataset.n;choose();
 slider.focus({preventScroll:true});
 document.querySelector('nav').scrollIntoView({block:'start'});
};
slider.addEventListener('input',choose);
render();
</script>
</body>
</html>
