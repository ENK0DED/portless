<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>portless · Vermilion and Clover</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--edge:var(--border,light-dark(#dddede,#383a3b));--quiet:var(--muted-foreground,light-dark(#62686a,#b2b6b9));--surface:var(--muted,light-dark(#f0f1f1,#26282b));--paper:var(--card,light-dark(#fff,#393b3e));--round:var(--radius,12px)}
body{margin:0 auto;max-width:980px;color:var(--foreground,light-dark(#202022,#f1f1ef));font:14px/1.35 var(--font-sans,system-ui,sans-serif);font-variant-numeric:tabular-nums}
nav,.tabs,.swatch,.name,.sample,header{display:flex;align-items:center}
nav{justify-content:space-between;gap:8px;flex-wrap:wrap}
.tabs{background:var(--surface);padding:3px;gap:2px;border-radius:10px}
button{color:var(--quiet);font:inherit;font-weight:550;font-size:13px;border:0;background:transparent;cursor:pointer;line-height:30px;padding:0 12px;border-radius:7px;white-space:nowrap}
button[aria-pressed=true]{color:inherit;background:var(--paper);box-shadow:0 0 0 1px #0000000a,0 1px 3px #0001}
button:hover{color:inherit}
button:focus-visible,a:focus-visible{outline:2px solid var(--ring,#3c76cc);outline-offset:2px}
section{margin-top:19px}
h2{font-size:16px;letter-spacing:-.02em;font-weight:620;margin:0 0 8px}
.board{border-radius:var(--round);overflow:hidden;background:#121417;color:#f5f6f7;position:relative}
.board:after{content:'';position:absolute;inset:0;border:1px solid #92969844;pointer-events:none;border-radius:inherit}
.row{display:grid;grid-template-columns:104px repeat(2,minmax(0,1fr))}
.row+ .row{border-top:1px solid #9195993a}
.row>:last-child{border-left:1px solid #9195993a}
.name{color:#c3c6c9;font-weight:530;font-size:13px;padding:0 0 0 15px}
header{height:45px;gap:13px;justify-content:center;font-size:13px;font-weight:580}
.swatch{gap:6px;color:#bcc0c4;font-weight:450;font-size:12px}
.swatch i{display:block;width:25px;height:13px;background:var(--hue);border-radius:4px}
.light{background:white;color:#1c1e23}
.light .swatch{color:#4b5056}
.sample{min-width:0;height:clamp(72px,13vw,135px);justify-content:center;position:relative}
.sample svg{width:80%;height:78%}
a.sample:hover{box-shadow:inset 0 0 0 2px var(--hue)}
a.sample:focus-visible{outline-offset:-3px}
footer{color:var(--quiet);font-size:12px;margin-top:12px}
@media(max-width:565px){
 .row{grid-template-columns:70px repeat(2,minmax(0,1fr))}
 .name{font-size:11px;padding-left:9px}
 header{height:51px;flex-direction:column;gap:3px;font-size:12px}
 .swatch{font-size:11px}.swatch i{height:10px;width:18px}
 .sample{height:16vw;min-height:50px}.sample svg{width:91%}
 button{font-size:12px;padding:0 8px;line-height:28px}
 nav{gap:5px}.tabs{gap:0}section{margin-top:14px}h2{font-size:14px}
}
@media(max-width:430px){
 button{font-size:11px;padding:0 6px}
 .row{grid-template-columns:repeat(2,minmax(0,1fr))}
 .name{grid-column:span 2;justify-content:center;padding:7px 0 0}
 .row:first-child .name{display:none}
 .sample{height:17vw;min-height:53px}
 .row+.row>:last-child{border:0}
 .row .light{background:#fff}
 .dual .row .name{background:var(--background,light-dark(#fafafa,#202224));color:var(--quiet);padding:4px}
}
@media(max-width:355px){button{padding:0 5px;font-size:10px}}
</style>
</head>
<body>
<nav>
 <div class="tabs" role="group" aria-label="Compare versions" id="mode">
  <button aria-pressed="true">Before &amp; after</button><button aria-pressed="false">Light &amp; dark</button>
 </div>
 <div class="tabs" role="group" aria-label="Asset type" id="asset">
  <button aria-pressed="true">Wordmarks</button><button aria-pressed="false">Icons</button>
 </div>
</nav>
<main></main>
<footer>Select an updated wordmark or icon to download its SVG.</footer>
<script>
const data=WEIGHTS_HERE
ARTWORK_HERE
const previous={vermilion:'#FF8455'};
const shapes=[['26 Original','pinpoint'],['29 Original','crossover'],['29C +30%',30]];
let dual=false,icon=false;
const board=document.querySelector('main');
function column(palette,right,index){
 const light=dual&&!right,old=!dual&&!right;
 const current='#'+data.colors[palette][2].split(' ')[1];
 const accent=old?previous[palette]:light?'#'+data.colors[palette][1].split(' ')[1]:current;
 const title=dual?(light?'Light':'Dark'):(old?'Before':'Updated');
 const attrs='class="'+(index<0?'':'sample ')+(light?'light':'')+'" style="--hue:'+accent+'"';
 if(index<0)return '<header '+attrs+'>'+title+'<span class="swatch"><i></i>'+accent+'</span></header>';
 const [label,shape]=shapes[index];
 const {name,svg}=weightArt(data,shape,palette,!light,icon,false);
 if(old)return '<div '+attrs+'>'+svg.replaceAll(current,accent)+'</div>';
 const hint='Download '+label+' '+data.colors[palette][0]+(light?' light':' dark')+(icon?' icon':' wordmark')+' SVG';
 return '<a '+attrs+' title="'+hint+'" aria-label="'+hint+'" download="'+name+'" href="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg+'\n')+'">'+svg+'</a>';
}
function render(){
 board.className=dual?'dual':'';
 board.innerHTML=Object.keys(dual?data.colors:previous).map(p=>{
  const rows=[-1,0,1,2].map(i=>'<div class="row"><div class="name">'+(i<0?'':shapes[i][0])+'</div>'+column(p,false,i)+column(p,true,i)+'</div>').join('');
  return '<section><h2>'+data.colors[p][0]+'</h2><div class="board">'+rows+'</div></section>';
 }).join('');
}
for(const id of ['mode','asset']){
 const buttons=Array.from(document.getElementById(id).children);
 buttons.forEach((b,i)=>b.onclick=()=>{
  if(id==='mode')dual=Boolean(i);else icon=Boolean(i);
  buttons.forEach(el=>el.setAttribute('aria-pressed',String(el===b)));
  render();
 });
}
render();
</script>
</body>
</html>
