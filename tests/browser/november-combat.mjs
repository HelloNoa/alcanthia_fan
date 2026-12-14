import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base=process.env.SIM_TEST_URL || 'http://127.0.0.1:8891';
const browser=await chromium.launch();
try {
 const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${base}/calc/adv/`);await page.locator('#adv-run').waitFor();
 const checks=await page.evaluate(async()=>{
 const gd=await(await fetch('/data/gamedata.json')).json();const n=await(await fetch('/data/names.json')).json();
 const codes=['opal','pearl','dia_crown','dia_gauntlet','dia_veil','dia_sword','cushion_potion','nap_potion','aftershock_potion','leap_potion','requiem_potion'];
 const results=[];
 for(const code of codes){const sk=n.itemSprites[code];const src=`https://game.alcanthia.com/assets/${n.itemFolders[sk]}/${sk}.png`;
 const okay=await new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image.naturalWidth>0);image.onerror=()=>resolve(false);image.src=src});results.push({code,src,okay})}
 localStorage.setItem('alc_adv_sim_v1',JSON.stringify({party:[{id:'sorin',equip:'dia_crown',equipEnh:5,engraved:[null,{itemCode:'opal',enhancement:3}]},{id:'kai',equip:'dia_sword',equipEnh:5,engraved:[]}],pots:[{code:'red_essence',enh:2}],zoneId:'beginner_forest',nightmare:1}));return results;
 });
 await page.reload();await page.locator('#adv-run').click();await page.locator('.adv-sample').waitFor();
 const text=await page.locator('#adv-result').innerText();assert.match(text,/행동/);assert.doesNotMatch(text,/시뮬 오류|NaN|undefined/);
 if(process.env.SCREENSHOT_PATH) await page.screenshot({path:process.env.SCREENSHOT_PATH,fullPage:true});
 assert.ok(checks.every(x=>x.okay),JSON.stringify(checks));assert.deepEqual(errors,[]);
 console.log(JSON.stringify({images:checks,result:text.slice(0,250),errors}));
}finally{await browser.close()}
