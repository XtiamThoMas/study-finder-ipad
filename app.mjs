import * as local from './ipad.mjs';

const $=id=>document.getElementById(id), F=$('form').elements;
let S={topics:[],books:[]}, hits=[], cur=null, finding=null, folder=null, timer, seq=0, shows=0, msgT;
const el=(t,p={},...k)=>{const e=Object.assign(document.createElement(t),p);e.append(...k);return e};
const book=f=>S.books.find(b=>b.file===f);
const label=f=>f.replace(/\.pdf$/i,'').replace(/[-_]+/g,' ');
const source=f=>/^KALIA/i.test(f)?'KALIA':'MRUNAL';  // app.py has the same rule
const places=t=>[t,t.also].filter(p=>p?.book&&book(p.book));  // where this topic can be opened now
const shown=(f,p)=>p+(book(f)?.shift||0);           // PDF page -> page number printed in the book
function say(t,bad){$('msg').textContent=t;$('msg').className=bad?'bad':'';$('msg').hidden=false;clearTimeout(msgT);if(t)msgT=setTimeout(()=>$('msg').hidden=true,bad?7000:3000)}
const api=local.api;
const INK=['#ff9cc0','#ffe04a','#7cc8ff','#ffb05e','#6fe3b0','#c9b0ff','#c8ee62'];
const ink=(kind,v)=>INK[Math.max(0,[...new Set(S.topics.map(t=>t[kind]))].indexOf(v))%7];  // same group, same colour everywhere
const foldInk=f=>INK[([...new Set(S.topics.map(t=>t.folder))].indexOf(f)*3+1)%7];
const ask=(text,ok,value)=>new Promise(done=>{const d=$('ask'),v=$('askV');  // resolves to null on Cancel
 $('askT').textContent=text;$('askOk').textContent=ok;v.hidden=value===undefined;v.value=value??'';
 d.returnValue='';d.onclose=()=>done(d.returnValue==='ok'?v.value:null);d.showModal();if(!v.hidden)v.select()});
const pick=t=>new Promise(done=>{const d=$('pick'),ps=places(t);$('pickT').textContent=t.name;d.returnValue='';
 $('picks').replaceChildren(...ps.map((p,n)=>el('button',{value:n+1,className:source(p.book).toLowerCase()},el('b',{textContent:source(p.book)}),
  el('span',{textContent:label(p.book).replace(/^KALIA /i,'')+', p. '+pages(p)}))));
 d.onclose=()=>done(ps[d.returnValue-1]||null);d.showModal()});
// the clicked folder shrinks into the bar above its topics, and grows back
function go(to){const f=to??folder,find=()=>[...document.querySelectorAll('.folder')].find(b=>b.dataset.f===f);
 const tag=on=>{const b=find();if(b)b.style.viewTransitionName=on?'fold':''};
 const turn=()=>{folder=to;draw(true);$('list').scrollTop=0;if(to===null)tag(true);(to===null?find():$('home'))?.focus({preventScroll:true})};
 if(!document.startViewTransition)return turn();
 if(to!==null)tag(true);const t=document.startViewTransition(turn);t.ready.catch(()=>{});t.finished.finally(()=>tag(false))}
const guard=f=>async(...a)=>{try{await f(...a)}catch(e){say(e.message,true)}};
async function load(enter){S=await api('/api/state');local.welcome();draw(enter===true)}

const pages=p=>shown(p.book,p.page)+(p.end>p.page?'–'+shown(p.book,p.end):'');
function row(name,sub,pg,on,click){
 const b=el('button',{className:'row',onclick:click},el('span',{},name,...(sub?[el('small',{textContent:sub})]:[])),el('span',{className:'pg',textContent:pg}));
 b.setAttribute('aria-current',!!on);return b}
function block(title,colour,...k){const b=el('section',{className:'block'},el('h2',{textContent:title}),...k);if(colour)b.style.setProperty('--c',colour);else b.classList.add('paper');return b}
function card(f,ts){
 const gs=[...new Set(ts.map(t=>t.group))].slice(0,7),b=el('button',{className:'folder',onclick:()=>go(f)},el('span',{className:'back'}),
  ...gs.map((g,k)=>{const s=el('span',{className:'sheet'});s.style.cssText=`--k:${k};--s:${ink('group',g)}`;return s}),
  el('span',{className:'front'},el('b',{textContent:f}),el('span',{textContent:ts.length+(ts.length===1?' topic':' topics')})));
 b.dataset.f=f;b.style.cssText=`--c:${foldInk(f)};--w:${85/gs.length}%`;return b}
let marked='';
function draw(enter){
 const q=$('q').value.trim(), ql=q.toLowerCase(), L=$('list'), out=[], groups=new Map(), hadFocus=L.contains(document.activeElement);
 if(!S.topics.some(t=>t.folder===folder))folder=null;
 $('top').classList.toggle('busy',!!q&&hits===null);
 $('crumb').hidden=!!q||folder===null;if(folder!==null){$('fname').textContent=folder;$('crumb').style.setProperty('--c',foldInk(folder))}
 if(!q&&folder===null)for(const f of new Set(S.topics.map(t=>t.folder)))out.push(card(f,S.topics.filter(t=>t.folder===f)));
 // a search looks through every folder, so its headings say which folder each topic is in
 for(const t of S.topics)if(q?finding===null&&(t.name+' '+t.group+' '+t.folder).toLowerCase().includes(ql):t.folder===folder){const g=q?t.folder+' › '+t.group:t.group;if(!groups.has(g))groups.set(g,[]);groups.get(g).push(t)}
 for(const[g,ts]of finding===null?groups:[])out.push(block(g,ink('group',ts[0].group),...ts.map(t=>{const ps=places(t),p=ps[0];
   return row(t.name,ps[1]?ps.map(p=>source(p.book)+' p. '+pages(p)).join(' · '):p?label(p.book):t.book?label(t.book)+' (book missing)':'',ps[1]?'2 books':p?'p. '+pages(p):'Find',cur?.id===t.id,p?()=>openTopic(t):()=>find(t))})));
 if(q){const B=block(finding?`Pick the page for “${finding.name}”`:'Found in your books');out.push(B);
  const note=t=>B.append(el('p',{className:'none',textContent:t}));
  if(hits===null)note('Searching…');
  else if(!hits.length)note('Not found in your books. Add another PDF, or save the topic for later.');
  else{if(!hits[0].all)note('No page has all these words. Closest pages:');
   for(const h of hits)B.append(row(h.heading||h.snippet,label(h.book)+(h.heading?' · '+h.snippet:''),'p. '+shown(h.book,h.page),cur&&!cur.id&&cur.book===h.book&&cur.page===h.page,()=>openHit(h)))}
  if(!finding)B.append(el('button',{className:'later',textContent:'Save this topic for later, without a page',onclick:()=>edit({name:q,book:''})}))}
 else if(!S.topics.length)out.push(el('p',{className:'none',textContent:'No topics yet. Type one above.'}));
 out.forEach((e,n)=>e.style.setProperty('--n',n));
 const y=L.scrollTop;L.classList.toggle('enter',!!enter);L.replaceChildren(...out);L.scrollTop=y;
 // the marker stroke plays once per pick, not on every redraw
 const on=L.querySelector('[aria-current=true]'),key=cur?(cur.id||cur.book+cur.page):'';
 if(on&&key!==marked)on.classList.add('swipe');marked=key;
 if(hadFocus&&!enter)(on||L.querySelector('button'))?.focus({preventScroll:true})}
const rename=guard(async()=>{const n=await ask('Folder name','Rename',folder);if(n===null)return;
 const r=await api('/api/rename-folder',{old:folder,new:n});folder=r.folder;await load()});
function search(){
 clearTimeout(timer);const q=$('q').value.trim(),n=++seq;hits=null;draw();
 if(q)timer=setTimeout(guard(async()=>{const r=await api('/api/search?q='+encodeURIComponent(q));if(n===seq){hits=r;draw(true)}}),250)}
const show=guard(async(f,p,find)=>{const n=++shows,v=$('view'),done=()=>{if(n===shows)v.classList.remove('busy')};
 v.classList.add('busy');try{await local.open(f,p,find)}finally{done()}});
function head(){$('form').hidden=true;$('bar').hidden=!cur;if(!cur)return;
 const T=$('title');T.textContent=cur.name||cur.heading||'Page';T.classList.remove('swap');void T.offsetWidth;T.classList.add('swap');
 $('where').textContent=label(cur.book)+', p. '+shown(cur.book,cur.page);
 document.querySelector('main').style.setProperty('--c',cur.id?ink('group',cur.group):INK[1]);
 $('edit').textContent=cur.id?'Edit':'Save topic';$('edit').className=cur.id?'':'main'}
function openAt(t,p){cur={...t,book:p.book,page:p.page};show(p.book,p.page,p.find||t.name);head();draw()}
async function openTopic(t){const ps=places(t),p=ps[1]?await pick(t):ps[0];if(p)openAt(t,p)}
function openHit(h){cur={...h,id:null,find:h.heading||finding?.name||$('q').value.trim()};show(h.book,h.page,cur.find);head();draw()}
function find(t){finding=t;$('q').value=t.name;search()}
function edit(t){
 $('groups').replaceChildren(...[...new Set(S.topics.map(x=>x.group))].map(g=>el('option',{value:g})));
 F.book.replaceChildren(el('option',{value:'',textContent:'None yet'}),...S.books.map(b=>el('option',{value:b.file,textContent:label(b.file)})));
 $('folders').replaceChildren(...[...new Set(S.topics.map(x=>x.folder))].map(f=>el('option',{value:f})));
 $('form').dataset.find=t.find||'';
 // a new topic from search gets its second place by itself: the other teacher's best page
 const other=t.id||!t.book?null:(hits||[]).find(h=>h.all&&source(h.book)!==source(t.book)),a=t.also||(other&&{...other,end:other.page,find:other.heading});
 $('form').dataset.also=a?.find||'';F.book2.replaceChildren(...[...F.book.options].map(o=>o.cloneNode(true)));F.book2.options[0].textContent='No second book';
 const has=a&&book(a.book);F.book2.value=has?a.book:'';F.page2.value=has?shown(a.book,a.page):'';F.end2.value=has?shown(a.book,a.end):'';
 $('form').dataset.id=t.id||finding?.id||'';
 F.name.value=t.name||finding?.name||$('q').value.trim();
 F.folder.value=t.folder||finding?.folder||folder||'';
 F.group.value=t.group||finding?.group||'';
 F.book.value=t.book&&book(t.book)?t.book:'';F.page.value=t.page?shown(t.book,t.page):'';F.end.value=t.end?shown(t.book,t.end):F.page.value;
 $('del').hidden=!$('form').dataset.id;$('form').hidden=false;F.name.focus()}
const full=on=>{document.body.classList.toggle('full',on);$(on?'unfull':'full').focus({preventScroll:true})};
$('full').onclick=()=>full(true);$('unfull').onclick=()=>full(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('full'))full(false)});
$('edit').onclick=()=>edit(S.topics.find(t=>t.id===cur.id)||cur);
$('cancel').onclick=()=>$('form').hidden=true;
$('form').onsubmit=guard(async e=>{e.preventDefault();
 const at=(f,p,e)=>{if(f&&!p)throw Error('Enter the page number.');const s=book(f)?.shift||0;return{book:f,page:f?p-s:null,end:f?(e||p)-s:null}};
 const main=at(F.book.value,F.page.value,F.end.value),also=at(F.book2.value,F.page2.value,F.end2.value),was=cur?.book;
 if(also.book&&!main.book)throw Error('Choose the first book too.');
 const t=await api('/api/save',{id:$('form').dataset.id||null,name:F.name.value,find:$('form').dataset.find,folder:F.folder.value,group:F.group.value,...main,also:also.book?{...also,find:$('form').dataset.also}:null});
 finding=null;$('q').value='';seq++;cur=t.book?t:null;folder=t.folder;await load();
 if(cur){const x=S.topics.find(x=>x.id===t.id),ps=places(x);openAt(x,ps.find(p=>p.book===was)||ps[0])}else head();
 document.querySelector('[aria-current=true]')?.scrollIntoView({block:'center'});say('Saved')});
$('del').onclick=guard(async()=>{if(await ask(`Delete “${F.name.value}” from your topics? The book stays.`,'Delete')===null)return;
 await api('/api/delete',{id:$('form').dataset.id});cur=finding=null;$('q').value='';seq++;head();shows++;$('view').classList.remove('busy');local.close();$('pane').replaceChildren(HELLO);await load();say('Deleted')});
$('q').oninput=()=>{finding=null;search()};
$('add').onclick=()=>$('file').click();
$('file').onchange=guard(async()=>{const fs=[...$('file').files];$('file').value='';$('add').disabled=true;const errs=[];let note='';
 for(const f of fs){$('addT').textContent=`Reading ${f.name}…`;try{const r=await api('/api/upload?name='+encodeURIComponent(f.name),f,true);await load();if(r.note)note=r.note;else if(!book(r.file)?.searchable)errs.push(`${f.name}: added, but it is scanned images, so search cannot read it. You can still save topics by page number.`)}catch(e){errs.push(f.name+': '+e.message)}}
 $('add').disabled=false;$('addT').textContent='Add a book, pack or backup';if($('q').value.trim())search();errs.length?say(errs.join(' '),true):say(note||'Book added')});
$('backup').onclick=guard(async()=>{const m=await local.backup();if(m)say(m)});
$('home').onclick=()=>go(null);$('ren').onclick=rename;
const HELLO=$('hello');
$('pens').innerHTML=INK.map((c,n)=>`<svg viewBox="0 0 60 330" style="--n:${n};--b:${[-14,-6,-11,-2,-9,-4,-13][n]}vh"><path d="M20 34 40 14v26H20z" fill="${c}"/><path d="M14 74 20 38h20l6 36z" fill="#eef2ff"/><rect x="4" y="70" width="52" height="260" rx="9" fill="${c}"/><path d="M4 118h52v92H4z" fill="#14213a"/><path d="M14 142h32M14 160h32M14 178h20" stroke="${c}" stroke-width="6" stroke-linecap="round"/><path d="M13 82v26M13 220v100" stroke="#fff" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"/></svg>`).join('');
guard(load)(true);
