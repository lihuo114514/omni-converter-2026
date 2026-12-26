const { _electron: electron } = require('playwright-core'); const path=require('path'), fs=require('fs'), os=require('os');
(async()=>{
 const root=path.join(__dirname,'..'); const userData=fs.mkdtempSync(path.join(os.tmpdir(),'omni-v11-nt-'));
 const app=await electron.launch({executablePath:path.join(root,'node_modules','electron','dist','electron.exe'),args:['.'],cwd:root,env:{...process.env,OMNI_E2E:'1',OMNI_USER_DATA:userData,OMNI_E2E_PICK_DIRS:'[]'},timeout:60000});
 app.process().stderr.on('data',d=>{const s=String(d); if(/TypeError|ReferenceError|Uncaught|is not defined/.test(s)) process.stderr.write('[main] '+s.slice(0,500));});
 const win=await app.firstWindow({timeout:30000}); win.on('console',m=>{if(m.type()==='error') console.log('[renderer:error]',m.text().slice(0,300));}); win.on('pageerror',e=>console.log('[pageerror]',(e.stack||e.message).slice(0,500)));
 const shot=async n=>win.screenshot({path:path.join(__dirname,'shots',n)});
 await win.waitForSelector('.app',{timeout:20000});
 // prepare local library quietly through real IPC
 const libSrc=path.join(__dirname,'fixtures','e2e-src');
 await win.evaluate((src)=>window.omni.library.addSources({roots:[src],label:'E2E本地曲库'}), libSrc);
 await win.waitForFunction(async()=>{const s=await window.omni.library.state();return s.status==='idle'&&s.tracks.length>=6},null,{timeout:30000});
 console.log('library ready', (await win.evaluate(()=>window.omni.library.state())).tracks.length);
 await win.locator('.nav-item',{hasText:'网易云音乐'}).click(); await win.waitForSelector('.netease-page'); await win.waitForTimeout(800);
 console.log('netease page ready; scope=',await win.locator('.search-scope').inputValue());
 // song search + local badges
 await win.locator('.search-input').fill('Night Breeze jinsang'); await win.locator('.search-submit').click();
 await win.waitForSelector('.nt-row',{timeout:30000}); await win.waitForTimeout(1600);
 let rowsw=await win.locator('.nt-row').count(); console.log('song rows=',rowsw,'| nm-count=', (await win.locator('.nm-count').innerText()).replace(/\n/g,' '));
 const localTexts=await win.locator('.nt-row .nt-local').allInnerTexts(); console.log('local badge texts (first 5)=',localTexts.slice(0,5).map(x=>x.replace(/\n/g,' ')));
 console.log('local summary=', await win.locator('.nm-local-stat').allInnerTexts());
 if(await win.locator('.local-pill').count()) { await win.locator('.local-pill').first().hover(); await win.waitForTimeout(200); }
 await shot('v11-12-netease-local-badge.png');
 // user id search
 await win.locator('.search-scope').selectOption('user'); await win.locator('.search-input').fill('1'); await win.locator('.search-submit').click();
 await win.waitForSelector('.user-view .user-hero-name',{timeout:30000}); await win.waitForTimeout(300);
 console.log('user view:', (await win.locator('.user-hero-name').innerText()).replace(/\n/g,' / '), '| playlists=', await win.locator('.user-playlist-card').count());
 console.log('user signature=', (await win.locator('.user-hero-sign').innerText()).slice(0,50));
 await shot('v11-13-netease-user.png');
 const cards=win.locator('.user-playlist-card'); console.log('first cards:', (await cards.allInnerTexts()).slice(0,4).map(x=>x.replace(/\n/g,' | ').slice(0,60)));
 // open a smaller public playlist
 let chosen=cards.filter({hasText:'这就是张杰'}); if(!(await chosen.count())) chosen=cards.first(); await chosen.first().click();
 await win.waitForSelector('.nm-title'); await win.waitForFunction(()=>document.querySelectorAll('.nt-row').length>0,null,{timeout:30000}); await win.waitForFunction(()=>!document.querySelector('.list-loading'),null,{timeout:30000});
 let title=await win.locator('.nm-title').innerText(); let countText=(await win.locator('.nm-count').innerText()).replace(/\n/g,' '); console.log('opened playlist:',title,'|',countText,'| rows=',await win.locator('.nt-row').count(),'| has playlist search=',await win.locator('.playlist-search').count());
 let names=await win.locator('.nt-name').allInnerTexts(); console.log('first song names:',names.slice(0,3).map(x=>x.replace(/\n/g,' ').slice(0,50)));
 // playlist local search (current playlist only)
 const raw=names[0].replace(/\u00a0/g,' ').trim(); const q=raw.slice(0,Math.min(3,Math.max(1,raw.length)));
 await win.locator('.playlist-search input').fill(q); await win.waitForTimeout(900);
 let filteredCount=(await win.locator('.nm-count').innerText()).replace(/\n/g,' '); let rowsAfter=await win.locator('.nt-row').count();
 console.log('playlist search q=',JSON.stringify(q),'| count=',filteredCount,'| rows=',rowsAfter,'| select text=',await win.locator('.nm-select-all').innerText());
 await shot('v11-14-netease-playlist-search.png');
 await win.locator('.playlist-search button').click(); await win.waitForTimeout(400);
 console.log('cleared playlist search rows=',await win.locator('.nt-row').count());
 // back to user overview
 await win.locator('.nm-back-link').click(); await win.waitForSelector('.user-view .user-hero-name',{timeout:10000}); await win.waitForTimeout(300);
 console.log('back to user view; playlist cards=',await win.locator('.user-playlist-card').count());
 // large playlist full-load search
 const first=cards.first(); await first.click(); await win.waitForFunction(()=>document.querySelectorAll('.nt-row').length>=100,null,{timeout:30000});
 const bigCount=(await win.locator('.nm-count').innerText()).replace(/\n/g,' '); console.log('large playlist initial:',bigCount,'rows=',await win.locator('.nt-row').count());
 let firstName=(await win.locator('.nt-name').first().innerText()).replace(/\u00a0/g,' ').trim(); let q2=firstName.slice(0,Math.min(3,Math.max(1,firstName.length)));
 const t0=Date.now(); await win.locator('.playlist-search input').fill(q2);
 await win.waitForFunction(()=>{const e=document.querySelector('.nm-count');return e&&e.textContent.includes('匹配')&&!e.textContent.includes('正在加载')},null,{timeout:60000});
 await win.waitForTimeout(300);
 console.log('large playlist search after',Math.round((Date.now()-t0)/1000),'s: q=',q2,'| count=',(await win.locator('.nm-count').innerText()).replace(/\n/g,' '),'| rows=',await win.locator('.nt-row').count());
 await shot('v11-15-netease-large-playlist-search.png');
 console.log('V11 NETEASE E2E OK');
 await app.close();
})().catch(e=>{console.error('V11 NETEASE FAIL',e&&e.stack||e);process.exit(1)});
