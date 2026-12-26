const { _electron: electron } = require('playwright-core'); const path=require('path'); const fs=require('fs'); const os=require('os');
(async()=>{
 const exe=path.join(__dirname,'..','install-test','OmniConverter2026.exe');
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'omni-installed-'));
 const app=await electron.launch({executablePath:exe,args:[],cwd:path.dirname(exe),env:{...process.env,OMNI_E2E:'1',OMNI_USER_DATA:userData},timeout:60000});
 const win=await app.firstWindow({timeout:30000}); win.on('pageerror',e=>console.log('[pageerror]',e.message));
 await win.waitForSelector('.app',{timeout:20000});
 await win.waitForTimeout(700);
 console.log('installed app title:',await win.title(),'| hero:',await win.locator('.hero-title').innerText());
 await win.screenshot({path:path.join(__dirname,'shots','20-installed-app.png')});
 await win.locator('.nav-item',{hasText:'设置'}).click(); await win.waitForSelector('.settings-card');
 console.log('installed about version:', (await win.locator('.about-ver').innerText()));
 await app.close(); console.log('INSTALLED APP OK');
})().catch(e=>{console.error(e);process.exit(1);});
