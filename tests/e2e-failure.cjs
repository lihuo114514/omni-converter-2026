const { _electron: electron } = require('playwright-core'); const path=require('path'); const fs=require('fs'); const os=require('os');
(async()=>{
 const root=path.join(__dirname,'..'); const src=fs.mkdtempSync(path.join(os.tmpdir(),'omni-fail-src-')); const out=path.join(__dirname,'fixtures','e2e-fail-out'); fs.rmSync(out,{recursive:true,force:true}); fs.mkdirSync(out,{recursive:true});
 const name='Seto - luv u 2.ncm'; const source=path.join(src,name); fs.copyFileSync(path.join(__dirname,'fixtures','e2e-src',name),source);
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'omni-e2e-fail-'));
 const app=await electron.launch({executablePath:path.join(root,'node_modules','electron','dist','electron.exe'),args:['.'],cwd:root,env:{...process.env,OMNI_E2E:'1',OMNI_USER_DATA:userData,OMNI_E2E_PICK_DIRS:JSON.stringify([src,out])},timeout:60000});
 const win=await app.firstWindow({timeout:30000}); win.on('pageerror',e=>console.log('[pageerror]',e.message)); win.on('console',m=>{if(m.type()==='error')console.log('[renderer:error]',m.text().slice(0,200));});
 const shot=async n=>win.screenshot({path:path.join(__dirname,'shots',n)});
 await win.waitForSelector('.app'); await win.waitForTimeout(400);
 console.log('safeStorage available:', await app.evaluate(({safeStorage})=>safeStorage.isEncryptionAvailable()));
 await win.getByRole('button',{name:/选择音乐文件夹/}).click(); await win.waitForSelector('.track-row'); await win.waitForTimeout(300);
 // remove source behind the UI's back to produce a failure
 fs.unlinkSync(source);
 await win.locator('.settings-panel .segmented-item',{hasText:'自定义'}).click(); await win.locator('.settings-panel .path-picker').click();
 await win.waitForFunction(()=>document.querySelector('.settings-panel .path-picker')?.textContent.includes('e2e-fail-out'));
 await win.locator('.btn-start').click(); await win.waitForSelector('.job-strip.is-done',{timeout:30000}); await win.waitForTimeout(600);
 console.log('failed strip:', (await win.locator('.job-strip.is-done').innerText()).replace(/\n/g,' | '));
 await shot('25-failed-strip.png');
 await win.locator('.track-row.is-failed .col-main').click(); await win.waitForSelector('.detail-modal'); await win.waitForTimeout(300);
 console.log('detail error:', (await win.locator('.detail-error').innerText()).replace(/\n/g,' | ')); await shot('26-failed-detail.png');
 await win.locator('.detail-modal .modal-close').click(); await win.waitForSelector('.detail-modal',{state:'detached'});
 // restore source and retry via the job strip button
 fs.copyFileSync(path.join(__dirname,'fixtures','e2e-src',name),source);
 await win.locator('.job-strip .btn',{hasText:'重试失败'}).click(); await win.waitForSelector('.job-strip.is-done',{timeout:60000}); await win.waitForTimeout(600);
 console.log('after retry:', (await win.locator('.job-strip.is-done').innerText()).replace(/\n/g,' | '));
 console.log('out files:',fs.readdirSync(out).join(' | '));
 // history should show failure reason, then we can filter failed
 await win.locator('.nav-item',{hasText:'历史记录'}).click(); await win.waitForSelector('.history-row'); await win.waitForTimeout(300);
 const rows=await win.locator('.history-row').allInnerTexts(); console.log('history entries:', rows.length, '| first has fail reason:', /源文件不存在/.test(rows.join(' ')), '| statuses:', rows.map(x=>x.split('\n').find(y=>['成功','失败'].includes(y))||'?').join(','));
 await shot('27-history-failed.png');
 await app.close(); console.log('FAILURE E2E OK');
})().catch(e=>{console.error('FAILURE E2E FAIL',e);process.exit(1);});
