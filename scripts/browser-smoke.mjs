import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getNextBarraArrivals, getStationServiceHours } from '../src/lib/timetable.js';
import { getStationArrivals } from '../src/lib/arrivals.js';
import { stations } from '../src/lib/data.js';

const binary = process.env.BROWSER_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].find(existsSync);
assert.ok(binary, 'Set BROWSER_PATH to an installed Chromium browser.');
assert.ok(existsSync('dist/index.html'), 'Run npm run build first.');
const profile = await mkdtemp(join(tmpdir(), 'lrt-browser-'));
const browser = spawn(binary, [
  '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking',
  '--disable-crash-reporter', '--remote-debugging-pipe', '--user-data-dir=' + profile,
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let serial = 0;
let buffer = '';
let stderr = '';
const pending = new Map();
const handlers = new Set();
browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
browser.on('error', error => { for (const item of pending.values()) item.reject(error); });
browser.on('exit', code => {
  for (const item of pending.values()) item.reject(new Error('Browser exited (' + code + '): ' + stderr));
  pending.clear();
});
function command(method, params = {}, sessionId) {
  return new Promise((resolveCommand, reject) => {
    const id = ++serial;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 8000);
    pending.set(id, { resolve: result => { clearTimeout(timeout); resolveCommand(result); }, reject: error => { clearTimeout(timeout); reject(error); } });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
browser.stdio[4].on('data', chunk => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\0')) >= 0) {
    const message = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    if (message.id) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item?.reject(new Error(JSON.stringify(message.error)));
      else item?.resolve(message.result);
    } else for (const handler of handlers) handler(message);
  }
});

try {
  await command('Browser.getVersion');
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => command(method, params, sessionId);
  const exceptions = [];
  const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
  handlers.add(message => {
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text + ': ' + message.params.exceptionDetails.exception?.description);
    if (message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    let relative = decodeURIComponent(url.pathname).replace(/^\/lrt-web-app\//, '');
    let filename = resolve('dist', relative);
    if (!filename.startsWith(resolve('dist') + '/') && !filename.startsWith(resolve('dist') + '\\')) filename = resolve('dist/index.html');
    if (url.hostname === 'unpkg.com' || url.hostname.endsWith('tile.openstreetmap.org')) {
      cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      return;
    }
    // Photo content is irrelevant to these interaction tests; use a small local image.
    if (extname(filename) === '.jpg' || (url.hostname === 'mlm.com.mo' && extname(filename) === '.png')) filename = resolve('dist/logo.png');
    if (!existsSync(filename) || !extname(filename)) filename = resolve('dist/index.html');
    cdp('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: contentTypes[extname(filename)] || 'application/octet-stream' }],
      body: readFileSync(filename).toString('base64'),
    }).catch(error => exceptions.push(error.message));
  });
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  const initial = Date.parse('2026-09-07T08:01:00+08:00');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: [
    'window.__testNow=' + initial + ';',
    'const NativeDate=Date;window.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[window.__testNow]));}static now(){return window.__testNow;}};',
    "if(!localStorage.getItem('macao-lrt-language'))localStorage.setItem('macao-lrt-language','en');",
    'window.__alerts=[];window.alert=message=>window.__alerts.push(message);',
    'window.__notifications=[];window.__permissionRequests=0;window.Notification=class {static permission="default";static requestPermission(){window.__permissionRequests++;if(window.__permissionDelay)return new Promise(resolve=>{window.__resolvePermission=value=>{this.permission=value;resolve(value);};});this.permission="granted";return Promise.resolve("granted");}constructor(title,options){window.__notifications.push({title,...options});}};',
    'window.__geoFail=false;window.__geoDelay=0;Object.defineProperty(navigator,"geolocation",{value:{getCurrentPosition(success,failure){setTimeout(()=>window.__geoFail?failure({code:1}):success({coords:window.__geoCoords||{latitude:22.183645,longitude:113.529448,accuracy:10}}),window.__geoDelay);}}});',
    `window.__maps=[];window.L={map(){const map={center:null,zoom:15,markers:[],setView(center,zoom){this.center=center;this.zoom=zoom;return this;},getZoom(){return this.zoom;},remove(){this.removed=true;}};window.__maps.push(map);return map;},tileLayer(){return{addTo(){return this;}};},circleMarker(coords,options){return{addTo(map){map.markers.push({coords,...options});return this;},bindTooltip(){return this;},on(){return this;}};},circle(){return{addTo(){return this;}};}};`,
  ].join('\n') });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  async function waitFor(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate('Boolean(' + expression + ')')) return; await delay(50); }
    throw new Error('UI timeout: ' + expression);
  }
  const go = async path => {
    await cdp('Page.navigate', { url: 'http://lrt.test/lrt-web-app/' + path });
    await waitFor("document.getElementById('root')?.textContent.length>20");
  };
  const changeSelect = (index, value) => evaluate("(()=>{const el=document.querySelectorAll('select')[" + index + "];el.value=" + JSON.stringify(value) + ";el.dispatchEvent(new Event('change',{bubbles:true}));})()");
  const click = selector => evaluate("(()=>{const el=document.querySelector(" + JSON.stringify(selector) + ");if(!el)throw new Error('Missing '+ " + JSON.stringify(selector) + ");el.focus();el.click();})()");
  const body = () => evaluate('document.body.textContent');
  const escape = async () => {
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  };

  await go('route');
  await changeSelect(1, '12'); await changeSelect(3, '9'); await changeSelect(4, 'single');
  assert.ok((await body()).includes('MOP 6'));
  await changeSelect(1, '9'); await changeSelect(3, '12');
  assert.ok((await body()).includes('MOP 6'));
  await changeSelect(1, '12');
  assert.ok((await body()).includes('MOP 0'));
  console.log('PASS route fares: Airport directions and same-station journey');

  await go('station/1');
  await waitFor("document.querySelector('[role=tabpanel]')");
  const before = await evaluate("document.querySelector('[role=tabpanel]').textContent");
  await evaluate('window.__testNow+=60000');
  await delay(1200);
  assert.notEqual(await evaluate("document.querySelector('[role=tabpanel]').textContent"), before);
  assert.equal(await evaluate("document.querySelector('nav a[aria-current=page]').getAttribute('href')"), '/lrt-web-app/station');
  await click('button[aria-label="Save station"]');
  await click('[role=tabpanel] button');
  await waitFor('document.querySelector("dialog")?.open');
  await evaluate("(()=>{const el=document.querySelector('dialog');const r=el.getBoundingClientRect();el.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+3,clientY:r.top+3}));})()");
  assert.ok(await evaluate('document.querySelector("dialog")?.open'));
  await changeSelect(0, '5'); await changeSelect(1, 'weekdays');
  await click('dialog button[type=submit]');
  await waitFor('!document.querySelector("dialog")');
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('lrt-reminders'))[0].leadMinutes"), 5);
  console.log('PASS station countdown refresh, nested navigation, favorite and reminder dialog');

  await go('my');
  assert.ok((await body()).includes('Barra'));
  assert.equal(await evaluate('document.querySelectorAll("li").length'), 2);
  await changeSelect(0, 'pt'); await changeSelect(1, 'dark');
  await cdp('Page.reload');
  await waitFor("document.documentElement.lang==='pt' && document.documentElement.dataset.theme==='dark'");
  assert.notEqual(await evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(243, 244, 246)');
  await changeSelect(0, 'en'); await changeSelect(1, 'light');
  await click('button[aria-label^="Cancel reminder"]');
  await waitFor("JSON.parse(localStorage.getItem('lrt-reminders')).length===0");
  console.log('PASS settings, language/theme persistence and reminder cancellation');

  await go('');
  await waitFor("Array.from(document.querySelectorAll('button')).some(el=>el.ariaLabel==='Locating...'&&!el.disabled)");
  const untilTrain = getNextBarraArrivals(1, initial)[0];
  await evaluate('window.__testNow=' + (initial + Math.max(0, untilTrain - 1) * 60_000));
  await delay(1200);
  assert.equal(await evaluate('window.__notifications.length'), 0);
  assert.equal(await evaluate('window.__permissionRequests'), 0);
  assert.equal(await evaluate('window.__alerts.length'), 0);
  await click('button[aria-label="Set reminder"]');
  await waitFor('window.__notifications.length===1');
  await delay(1200);
  assert.equal(await evaluate('window.__notifications.length'), 1);
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("lrt-reminders")).length'), 0);
  await evaluate('window.__geoDelay=500');
  await click('button[aria-label="Locating..."]');
  await changeSelect(0, 'Hengqin'); await changeSelect(1, '15');
  await delay(700);
  assert.equal(await evaluate("document.querySelectorAll('select')[1].value"), '15');
  await evaluate('window.__geoDelay=0');
  await changeSelect(0, 'Hengqin'); await changeSelect(1, '15');
  await evaluate('window.__geoFail=true');
  await click('button[aria-label="Locating..."]');
  await waitFor("document.querySelectorAll('select')[0].value==='Taipa' && document.querySelectorAll('select')[1].value==='1'");
  console.log('PASS reminders only when enabled, exactly-once delivery and geolocation fallback');

  // Saving inside the lead window must wait for the user's permission answer.
  await evaluate('Notification.permission="default";window.__permissionDelay=true;window.__notifications=[]');
  await click('button[aria-label="Set reminder"]');
  await waitFor('typeof window.__resolvePermission==="function"');
  await delay(1300);
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("lrt-reminders")).length'), 1);
  assert.equal(await evaluate('window.__notifications.length'), 0);
  await evaluate('window.__resolvePermission("granted")');
  await waitFor('window.__notifications.length===1');
  await waitFor('JSON.parse(localStorage.getItem("lrt-reminders")).length===0');
  await delay(1100);
  assert.equal(await evaluate('window.__notifications.length'), 1);
  console.log('PASS delayed notification permission retains and delivers a due reminder once');

  // Manual station choice must move the map, independently of the blue GPS marker.
  await waitFor('window.__maps.length>0');
  await changeSelect(0, 'Hengqin'); await changeSelect(1, '15');
  await waitFor('JSON.stringify(window.__maps.at(-1).center)===' + JSON.stringify(JSON.stringify([stations[14].coords.lat, stations[14].coords.lon])));
  await evaluate('window.__geoFail=false;window.__geoCoords={latitude:38.72,longitude:-9.14,accuracy:10}');
  await click('button[aria-label="Locating..."]');
  await waitFor('window.__maps.at(-1).markers.some(marker=>marker.fillColor==="#2563eb" && marker.coords[0]===38.72)');
  assert.deepEqual(await evaluate('window.__maps.at(-1).center'), [22.183645, 113.529448]);
  console.log('PASS station selection and outside-Macau fallback recenter the map correctly');

  const simultaneous = getStationArrivals('2', 3, initial).map(entry => ({
    id: '2:' + entry.id, stationId: '2', directionId: entry.id, leadMinutes: 15,
    repeat: 'once', createdAt: initial, targetDeparture: entry.departures[0], lastDeparture: null,
  }));
  await go('station/2');
  await evaluate('Notification.permission="denied"');
  await evaluate('localStorage.setItem("lrt-reminders",' + JSON.stringify(JSON.stringify(simultaneous)) + ')');
  await waitFor('JSON.parse(localStorage.getItem("lrt-reminders")).length===0');
  await waitFor('document.querySelector("[role=status]")?.textContent.includes("Ocean:")');
  const combinedNotice = await evaluate('document.querySelector("[role=status]").textContent');
  assert.equal(combinedNotice.split('Ocean:').length, 3);
  assert.equal(await evaluate('window.__notifications.length'), 0);
  console.log('PASS simultaneous reminders remain visible when OS notifications are denied');

  await go('station');
  await click('button[aria-label^="Barra:"]');
  await waitFor("document.querySelector('[role=dialog] img')?.naturalWidth>0");
  await click('button[aria-label="Zoom in"]');
  await waitFor("document.querySelector('[role=dialog] img').style.transform.includes('scale(1.5)')");
  const bounds = await evaluate("(()=>{const r=document.querySelector('[role=dialog] img').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()");
  const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, ...extra });
  await mouse('mousePressed', bounds.x, bounds.y, {button:'left',clickCount:1});
  await mouse('mouseMoved', bounds.x+40, bounds.y+20, {button:'left',buttons:1});
  await mouse('mouseReleased', bounds.x+40, bounds.y+20, {button:'left',clickCount:1});
  await waitFor(`!document.querySelector('[role=dialog] img').style.transform.includes('translate(0px, 0px)')`);
  const transform = await evaluate("document.querySelector('[role=dialog] img').style.transform");
  assert.ok(!transform.includes('translate(0px, 0px)'), JSON.stringify({bounds, transform, viewport: await evaluate('({width:innerWidth,height:innerHeight,image:document.querySelector("[role=dialog] img").getBoundingClientRect().toJSON(),iw:document.querySelector("[role=dialog] img").clientWidth,ih:document.querySelector("[role=dialog] img").clientHeight,container:document.querySelector("[role=dialog] img").parentElement.getBoundingClientRect().toJSON()})') }));
  await click('button[aria-label="Reset zoom"]');
  for (let i=0;i<2;i++) {
    await mouse('mousePressed', bounds.x, bounds.y, {button:'left',clickCount:1});
    await mouse('mouseReleased', bounds.x, bounds.y, {button:'left',clickCount:1});
  }
  await waitFor("document.querySelector('[role=dialog] img').style.transform.includes('scale(2.5)')");
  await cdp('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:bounds.x,y:bounds.y,id:1},{x:bounds.x,y:bounds.y,id:2}]});
  await cdp('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:bounds.x-10,y:bounds.y,id:1},{x:bounds.x+10,y:bounds.y,id:2}]});
  await cdp('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  assert.ok(!/NaN|Infinity/.test(await evaluate("document.querySelector('[role=dialog] img').style.transform")));
  await escape();
  await waitFor("!document.querySelector('[role=dialog]')");
  assert.ok(await evaluate('document.activeElement.tagName==="BUTTON"'));
  // Page navigation must dismiss an image opened on the previous route.
  await click('button[aria-label^="Barra:"]');
  await waitFor("document.querySelector('[role=dialog] img')");
  await evaluate('window.dispatchEvent(new PopStateEvent("popstate",{state:history.state}))');
  await waitFor("!document.querySelector('[role=dialog]')");

  // Failed remote images must offer a localized retry instead of an empty viewer.
  await go('station/1');
  await click('button[aria-label^="Barra:"]');
  await waitFor("document.querySelector('[role=dialog] img')");
  await evaluate("document.querySelector('[role=dialog] img').dispatchEvent(new Event('error'))");
  await waitFor("document.querySelector('[role=dialog] [role=alert]')");
  await click('[role=dialog] [role=alert] button');
  await waitFor("document.querySelector('[role=dialog] img')?.naturalWidth>0");
  await escape();
  await waitFor("!document.querySelector('[role=dialog]')");
  console.log('PASS image navigation cleanup and load-failure retry');

  // A storage update from another tab must refresh Settings without overwriting it.
  await go('my');
  const externalRules = ['1', '2'].map(stationId => {
    const entry = getStationArrivals(stationId, 3, initial)[0];
    return { id: stationId+':'+entry.id, stationId, directionId: entry.id, leadMinutes: 1,
      repeat: 'weekdays', createdAt: initial, targetDeparture: entry.departures[0], lastDeparture: null };
  });
  await evaluate('(()=>{const raw='+JSON.stringify(JSON.stringify(externalRules))+';localStorage.setItem("lrt-reminders",raw);window.dispatchEvent(new StorageEvent("storage",{key:"lrt-reminders",newValue:raw,storageArea:localStorage}));})()');
  await waitFor(`document.querySelectorAll('button[aria-label^="Cancel reminder"]').length===2`);
  await click('button[aria-label^="Cancel reminder"]');
  await waitFor('JSON.parse(localStorage.getItem("lrt-reminders")).length===1');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("lrt-reminders"))[0].stationId'), '2');
  console.log('PASS cross-tab reminder refresh and cancellation preserve unrelated rules');

  // The last train can leave while the reminder form is open.
  await go('station/1');
  const lastTrain = Date.parse('2026-09-07T' + getStationServiceHours('1').mon_thu.last + ':00+08:00');
  await evaluate('window.__testNow=' + (lastTrain - 120000));
  await delay(1100);
  assert.ok(!(await evaluate("document.querySelector('[role=tabpanel]').textContent")).includes('Next: -'));
  await click('[role=tabpanel] button');
  await waitFor('document.querySelector("dialog")?.open');
  await evaluate('window.__testNow=' + (lastTrain + 60000));
  await click('dialog button[type=submit]');
  await waitFor('document.querySelector("dialog [role=alert]")');
  assert.ok(await evaluate('document.querySelector("dialog").open'));
  await escape();
  await waitFor('!document.querySelector("dialog")');
  console.log('PASS last-train display and visible in-dialog reminder failure');

  // Both the hero and surrounding map must be keyboard operable.
  await go('station/1');
  await evaluate(`document.querySelector('button[aria-label^="Barra:"]').focus()`);
  assert.equal(await evaluate('document.activeElement.tagName'), 'BUTTON');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await waitFor(`document.querySelector('[role=dialog] img')?.src.endsWith('Barra.jpg')`);
  await escape();
  await waitFor("!document.querySelector('[role=dialog]')");
  await evaluate(`Array.from(document.querySelectorAll('[role=tab]')).find(el=>el.textContent==='Area').click()`);
  await evaluate(`document.querySelector('button[aria-label^="Barra Street Map:"]').focus()`);
  assert.equal(await evaluate('document.activeElement.tagName'), 'BUTTON');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await waitFor(`document.querySelector('[role=dialog] img')?.src.includes('station_ST12.png')`);
  await escape();
  await waitFor("!document.querySelector('[role=dialog]')");
  console.log('PASS keyboard activation opens the correct hero and surrounding photo');

  await evaluate('localStorage.setItem("macao-lrt-language","pt")');
  for (const viewport of [{width:390,height:844}, {width:820,height:1180}, {width:1440,height:900}]) {
    await cdp('Emulation.setDeviceMetricsOverride', {...viewport,deviceScaleFactor:1,mobile:viewport.width<1000});
    for (const path of ['', 'route', 'fare', 'station', 'station/1', 'my']) {
      await go(path);
      const overflow = await evaluate(`Array.from(document.querySelectorAll('nav a,select,input,[role=tab]')).filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&(r.left < -1 || r.right>innerWidth+1);}).map(el=>({tag:el.tagName,label:el.textContent.slice(0,80),left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,width:innerWidth}))`);
      assert.deepEqual(overflow, [], 'Controls must fit: '+path+' at '+viewport.width);
    }
  }
  await cdp('Emulation.clearDeviceMetricsOverride');
  await evaluate('localStorage.setItem("macao-lrt-language","en")');
  console.log('PASS Portuguese controls fit phone, tablet and desktop viewports');

  await go('station/not-a-station');
  await waitFor("location.pathname==='/lrt-web-app/station'");
  await evaluate('localStorage.setItem("macao-lrt-language","invalid")');
  await cdp('Page.reload');
  await waitFor("document.documentElement.lang==='zh-Hant'");
  assert.deepEqual(exceptions, []);
  console.log('PASS image zoom/pan/double-tap/pinch/Escape/focus, invalid language and station fallback');
  console.log('All browser smoke checks passed.');
} finally {
  try { await command('Browser.close'); } catch { browser.kill(); }
  await delay(300);
  if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith('lrt-browser-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
