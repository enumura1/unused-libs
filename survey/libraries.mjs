// How well does the tool do on libraries it was not written for?
// Takes 700 libraries drawn at random from cdnjs, puts each on a page of its own,
// and checks it unused, used in three ways, and used only in dead code.
// The names come from what the author declares. No library code is run.
// Usage: node survey/libraries.mjs [folder for downloads] [result.json]
import fs from 'node:fs';import path from 'node:path';
import os from 'node:os';import {execFileSync} from 'node:child_process';import {analyze} from '../dist/index.js';
const [store='/tmp/libraries',out='libraries-result.json']=process.argv.slice(2);
const P=JSON.parse(fs.readFileSync(new URL('libraries.json',import.meta.url),'utf8'));
const get=(x,i)=>{const d=path.resolve(store,String(i));if(!fs.existsSync(d)){fs.mkdirSync(d+'/x',{recursive:true});try{execFileSync('npm',['pack',x.npm,'--silent','--ignore-scripts','--pack-destination',d],{stdio:'ignore',timeout:60_000});
const t=fs.readdirSync(d).find(f=>f.endsWith('.tgz'));execFileSync('tar',['xzf',path.join(d,t),'-C',d+'/x'])}catch{/* counted below */}}return d+'/x'};
const walk=(d,a=[])=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.name==='node_modules')continue;
const p=d+'/'+e.name;if(e.isDirectory())walk(p,a);else if(e.isFile())a.push(p)}return a};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'page-'));
const why={};
const R=[];
const declared=(code,files)=>{ // what the author says, read as text
 for(const f of files)if(/\.d\.ts$/.test(f)){const m=/^\s*export\s+as\s+namespace\s+([\w$]+)/m.exec(fs.readFileSync(f,'utf8'));if(m&&code.includes(m[1]))return m[1]}
 const head=code.slice(0,6000);
 const a=/define\.amd\b[\s\S]{0,420}?(?:\b[\w$]+(?:\|\|self)?\)?\s*(?:\.([A-Za-z_$][\w$]*)|\[\s*["']([A-Za-z_$][\w$]*)["']\s*\])\s*=(?!=))/.exec(head);
 const n=a&&(a[1]||a[2]);return n&&!/^(exports|amd|default|prototype|module|__esModule|__proto__|length|enumerable|type|_\w*|\w)$/.test(n)?n:null};
for(const[i,x]of P.entries()){const d=get(x,i);
let files=[];try{files=walk(d)}catch{}
 const b=path.basename(x.file),m=b.replace(/(\.min)?\.js$/,'.min.js');
 const score=f=>(f.endsWith('/'+m)?-10:0)+(/umd|dist|browser/.test(f)?-5:0)+(/cjs|esm|\/es\/|src\/|lib\//.test(f)?3:0)+f.split('/').length*.1;
 const f=files.filter(f=>['/'+m,'/'+b].some(e=>f.endsWith(e))&&fs.statSync(f).size>0).sort((a,b)=>score(a)-score(b))[0];
 const no=k=>{why[k]=(why[k]||0)+1};
 if(!f){no('file not in the npm package');continue}
 const code=fs.readFileSync(f,'utf8');
 if(code.length>3e6){no('larger than 3 MB');continue}
 if(/^\s*(import|export)\s*[\w{*"']/m.test(code)&&!/define\.amd/.test(code)){no('ES module, not for a plain script tag');continue}
 if(/\b(module\.exports|exports\.\w+)\s*=/.test(code)&&!/define\.amd|\bwindow\b|\bself\b|globalThis|typeof exports|typeof module/.test(code)){no('Node module, not for a plain script tag');continue}
 const scan=async body=>{fs.writeFileSync(dir+'/a.html',`<!doctype html><html><body>\n<script src="https://cdnjs.cloudflare.com/ajax/libs/${x.name}/1.0.0/${b}"></script>\n<script>document.title = 'x';</script>\n${body}</body></html>`);try{const r=await analyze([dir],{cwd:dir,fetchScript:async()=>code});
const l=r.pages[0].libraries[0];return[l.verdict,l.reasons.join(' ; ')]}catch(e){return['ERR',String(e)]}};
 const g=declared(code,files);
const r={name:x.name,g,unused:await scan('')};
 if(g)Object.assign(r,{dead:await scan(`<script>function zz() { ${g}.go(); }</script>`),call:await scan(`<script>${g}.go();</script>`),neu:await scan(`<script>document.addEventListener('click', () => { const a = new ${g}(); a.run(); });</script>`),alias:await scan(`<script>(function (w) { var Q = w['${g}']; Q.go(); })(window);</script>`)});
 R.push(r)}
fs.writeFileSync(out,JSON.stringify(R));
const pc=(a,b)=>`${a}/${b} ${(100*a/b).toFixed(1)}%`;
const F=v=>v[0]==='unused'||v[0]==='likely';
const G=R.filter(r=>r.g);
console.log('left out',why);console.log('tested',R.length,'author declares a global',G.length);
console.log('unused found, all',pc(R.filter(r=>F(r.unused)).length,R.length),'| with declared global',pc(G.filter(r=>F(r.unused)).length,G.length),'| only in dead code',pc(G.filter(r=>F(r.dead)).length,G.length));
for(const k of['call','neu','alias'])console.log('used',k,pc(G.filter(r=>r[k][0]==='used').length,G.length),'wrongly unused',G.filter(r=>F(r[k])).length);
const c={};for(const r of R)if(!F(r.unused)){const q=r.unused[0]+': '+r.unused[1].replace(/`[^`]*`/g,'`x`').slice(0,100);(c[q]??=[]).push(r.name)}
for(const[q,n]of Object.entries(c).sort((a,b)=>b[1].length-a[1].length).slice(0,16))console.log(n.length,q,'|',n.slice(0,6).join(', '));
for(const k of['call','neu','alias'])for(const r of G)if(F(r[k]))console.log('WRONG',k,r.name,r.g,r[k].join(' ').slice(0,150));
