// How well does the tool do on libraries it was not written for?
// Takes 700 libraries drawn at random from cdnjs, puts each on a page of its own,
// and checks no explicit reference, three reference patterns, and dead code.
// No explicit reference is NOT proof that loading the library has no effect.
// Global candidates come from declarations or a wrapper heuristic. No library code is run.
// Usage: node survey/libraries.mjs [folder for downloads] [result.json] [sample.json]
import {createHash} from 'node:crypto';import {distribution,formatDistribution} from './metrics.mjs';
import fs from 'node:fs';import path from 'node:path';
import os from 'node:os';import {execFileSync} from 'node:child_process';import {analyze} from '../dist/index.js';
const [store='/tmp/libraries',out='libraries-result.json',sample]=process.argv.slice(2);
const sampleBytes=fs.readFileSync(sample??new URL('libraries.json',import.meta.url));
const P=JSON.parse(sampleBytes);
const get=(x,i)=>{const d=path.resolve(store,String(i)+(x.version?'-'+encodeURIComponent(x.npm+'@'+x.version):''));if(!fs.existsSync(d)){fs.mkdirSync(d+'/x',{recursive:true});try{execFileSync('npm',['pack',x.version?x.npm+'@'+x.version:x.npm,'--silent','--ignore-scripts','--pack-destination',d],{stdio:'ignore',timeout:60_000});
const t=fs.readdirSync(d).find(f=>f.endsWith('.tgz'));execFileSync('tar',['xzf',path.join(d,t),'-C',d+'/x'])}catch{return {dir:d+'/x',error:'package download or extraction failed'}}}return {dir:d+'/x'}};
const walk=(d,a=[])=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.name==='node_modules')continue;
const p=d+'/'+e.name;if(e.isDirectory())walk(p,a);else if(e.isFile())a.push(p)}return a};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'page-'));
const why={};
const R=[];
const excluded=[];
const duplicates=[];
const seen=new Map();
const declared=(code,files)=>{ // what the author says, read as text
 for(const f of files)if(/\.d\.ts$/.test(f)){const m=/^\s*export\s+as\s+namespace\s+([\w$]+)/m.exec(fs.readFileSync(f,'utf8'));if(m&&code.includes(m[1]))return m[1]}
 const head=code.slice(0,6000);
 const a=/define\.amd\b[\s\S]{0,420}?(?:\b[\w$]+(?:\|\|self)?\)?\s*(?:\.([A-Za-z_$][\w$]*)|\[\s*["']([A-Za-z_$][\w$]*)["']\s*\])\s*=(?!=))/.exec(head);
 const n=a&&(a[1]||a[2]);return n&&!/^(exports|amd|default|prototype|module|__esModule|__proto__|length|enumerable|type|_\w*|\w)$/.test(n)?n:null};
for(const[i,x]of P.entries()){
 const key=JSON.stringify([x.name,x.npm,x.file,x.version??null]);
 if(seen.has(key))duplicates.push({index:i,firstIndex:seen.get(key),entry:x});else seen.set(key,i);
 let artifact;
 const no=k=>{why[k]=(why[k]||0)+1;excluded.push({index:i,entry:x,reason:k,...(artifact?{artifact}:{})})};
 const {dir:d,error}=get(x,i);
 if(error){no(error);continue}
 let metadata;try{metadata=JSON.parse(fs.readFileSync(path.join(d,'package/package.json'),'utf8'))}catch{no('missing package metadata');continue}
 if(metadata.name!==x.npm||(x.version&&metadata.version!==x.version)){no('cached package name or version mismatch');continue}
 let files=[];try{files=walk(d).sort()}catch{no('could not enumerate package files');continue}
 const b=path.basename(x.file),m=b.replace(/(\.min)?\.js$/,'.min.js');
 const score=f=>(f.endsWith('/'+m)?-10:0)+(/umd|dist|browser/.test(f)?-5:0)+(/cjs|esm|\/es\/|src\/|lib\//.test(f)?3:0)+f.split('/').length*.1;
 const f=files.filter(f=>['/'+m,'/'+b].some(e=>f.endsWith(e))&&fs.statSync(f).size>0).sort((a,b)=>score(a)-score(b)||(a<b?-1:a>b?1:0))[0];
 if(!f){no('file not in the npm package');continue}
 const bytes=fs.readFileSync(f),code=bytes.toString('utf8');
 artifact={npm:metadata.name,version:metadata.version,path:path.relative(d,f),sha256:createHash('sha256').update(bytes).digest('hex')};
 if(code.length>3e6){no('larger than 3 MB');continue}
 if(/^\s*(import|export)\s*[\w{*"']/m.test(code)&&!/define\.amd/.test(code)){no('ES module, not for a plain script tag');continue}
 if(/\b(module\.exports|exports\.\w+)\s*=/.test(code)&&!/define\.amd|\bwindow\b|\bself\b|globalThis|typeof exports|typeof module/.test(code)){no('Node module, not for a plain script tag');continue}
 const scan=async body=>{fs.writeFileSync(dir+'/a.html',`<!doctype html><html><body>\n<script src="https://cdnjs.cloudflare.com/ajax/libs/${x.name}/${metadata.version}/${b}"></script>\n<script>document.title = 'x';</script>\n${body}</body></html>`);try{const r=await analyze([dir],{cwd:dir,fetchScript:async()=>code});
const l=r.pages[0].libraries[0];return[l.verdict,l.reasons.join(' ; ')]}catch(e){return['ERR',String(e)]}};
 const g=declared(code,files);
const r={index:i,name:x.name,g,artifact,unused:await scan('')};
 if(g)Object.assign(r,{dead:await scan(`<script>function zz() { ${g}.go(); }</script>`),call:await scan(`<script>${g}.go();</script>`),neu:await scan(`<script>document.addEventListener('click', () => { const a = new ${g}(); a.run(); });</script>`),alias:await scan(`<script>(function (w) { var Q = w['${g}']; Q.go(); })(window);</script>`)});
 R.push(r)}
fs.writeFileSync(out,JSON.stringify(R));
// Keep the existing result-array format and place the sampling audit beside it.
// Duplicates stay in historical denominators but are explicitly disclosed.
const audit={sampleSha256:createHash('sha256').update(sampleBytes).digest('hex'),requested:P.length,analyzed:R.length,excluded,duplicates};
fs.writeFileSync(out+'.audit.json',JSON.stringify(audit,null,2));
console.log('sample audit:',out+'.audit.json','| requested:',P.length,'| exact duplicate entries:',duplicates.length);
const pc=(a,b)=>b?`${a}/${b} ${(100*a/b).toFixed(1)}%`:'0/0 (n/a)';
const G=R.filter(r=>r.g);
const report=(label,rows,key)=>console.log(label,formatDistribution(distribution(rows,key)));
console.log('left out',why);console.log('tested',R.length,'candidate global from declaration/wrapper',G.length);
report('No explicit reference (not removal ground truth):',R,'unused');
report('No explicit reference, with candidate global:',G,'unused');
report('Reference only in dead function:',G,'dead');
for(const k of ['call','neu','alias']){
 const d=distribution(G,k);
 console.log('Explicit reference',k,formatDistribution(d),'| used:',pc(d.used,G.length),'| inappropriately definite UNUSED:',d.unused,'| uncertain LIKELY:',d.likely);
}
const c={};for(const r of R)if(r.unused[0]!=='unused'&&r.unused[0]!=='likely'){const q=r.unused[0]+': '+r.unused[1].replace(/`[^`]*`/g,'`x`').slice(0,100);(c[q]??=[]).push(r.name)}
for(const[q,n]of Object.entries(c).sort((a,b)=>b[1].length-a[1].length).slice(0,16))console.log(n.length,q,'|',n.slice(0,6).join(', '));
for(const k of ['call','neu','alias'])for(const r of G)if(r[k][0]==='unused'||r[k][0]==='likely')console.log(r[k][0]==='unused'?'WRONG UNUSED':'UNCERTAIN',k,r.name,r.g,r[k].join(' ').slice(0,150));
