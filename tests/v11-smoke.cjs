const { _electron: electron } = require('playwright-core'); const path=require('path'), fs=require('fs'), os=require('os');
(async()=>{
 const root=path.join(__dirname,'..'); const userData=fs.mkdtempSync(path.join(os.tmpdir(),'omni-v11-'));
 const app=await electron.launch({executablePath:path.join(root,'node_modules','electron','dist','electron.exe'),args:['.'],cwd:root,env:{...process.env,OMNI_E2E:'1',OMNI_USER_DATA:userData},timeout:60000});
 app.process().stderr.on('data',d=>{const s=String(d); if(/TypeError|ReferenceError|Uncaught|is not defined|Cannot find/.test(s)) process.stderr.write('[main] '+s.slice(0,600));});
 const win=await app.firstWindow({timeout:30000}); win.on('console',m=>{if(m.type()==='error') console.log('[renderer:error]',m.text().slice(0,400));}); win.on('pageerror',e=>console.log('[pageerror]',e.stack?.slice(0,600)||e.message));
 const shot=async n=>win.screenshot({path:path.join(__dirname,'shots',n)});
 await win.waitForSelector('.app',{timeout:20000}); await win.waitForTimeout(600);
 console.log('home ok, theme:', await win.locator('.app').getAttribute('data-theme'));
 await shot('v11-01-home-light.png');
 await win.locator('.nav-item',{hasText:'设置'}).click(); await win.waitForSelector('.theme-card'); await win.waitForTimeout(400);
 await shot('v11-02-settings-themes.png');
 console.log('theme cards:', await win.locator('.theme-card').count(), await win.locator('.theme-card-name').allInnerTexts());
 // cycle themes and screenshot home + settings top
 for (const name of ['深色玻璃','纸白极简','几何蓝墨','暖灰哑光']) {
   await win.locator('.theme-card',{hasText:name}).click(); await win.waitForTimeout(400);
   await shot('v11-theme-settings-'+name+'.png');
   await win.locator('.nav-item',{hasText:'转换'}).click(); await win.waitForTimeout(350); await shot('v11-theme-home-'+name+'.png');
   await win.locator('.nav-item',{hasText:'设置'}).click(); await win.waitForSelector('.theme-card'); await win.waitForTimeout(200);
 }
 // check persisted theme is warm-matte, then restore light? leave temp
 console.log('final theme:', await win.locator('.app').getAttribute('data-theme'));
 await win.locator('.theme-card',{hasText:'浅色玻璃'}).click(); await win.waitForTimeout(200);
 await win.locator('.nav-item',{hasText:'歌曲管理'}).click(); await win.waitForSelector('.library-page'); await win.waitForTimeout(400);
 await shot('v11-03-library-empty.png');
 console.log('library heading:', await win.locator('.page-head h1').innerText(), '| empty:', await win.locator('.lib-empty h3').innerText().catch(()=>'none'));
 await app.close(); console.log('v11 smoke OK');
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
