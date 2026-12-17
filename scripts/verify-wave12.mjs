#!/usr/bin/env node
// Test desktop actions with a real daemon, SQLite and Chromium. No external API or user profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-w12-'));
const dataDir = path.join(root,'data');
const workspaceDir = path.join(root,'workspace');
const shots = process.env.OMNIKERNEL_WAVE12_SCREENSHOT_DIR;
for (const dir of [dataDir,workspaceDir,shots].filter(Boolean)) fs.mkdirSync(dir,{ recursive:true });
const model = 'gpt-5.4-mini';
const token = randomUUID();
const errors = [], remote = [], calls = [];
const localServer = http.createServer(async (req,res) => {
  if (req.headers.authorization !== 'Bearer ' + token || req.url !== '/v1/chat/completions') {
    res.writeHead(401); return res.end('{}');
  }
  const bytes = [];
  for await (const part of req) bytes.push(part);
  const body = JSON.parse(Buffer.concat(bytes).toString());
  calls.push(body);
  res.writeHead(200, { 'Content-Type':'application/json' });
  res.end(JSON.stringify({ model, choices: [{ message: { role:'assistant', content: '本机测试完成。' }, finish_reason:'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 6 } }));
});
let daemon, base, browser, page;
async function start() {
  daemon = createDaemonServer({ host:'127.0.0.1', port:0, dataDir, workspaceDir, defaultApiKey:'', defaultGatewayUrl:endpoint() });
  const address = await daemon.start();
  base = 'http://127.0.0.1:' + address.port;
}
async function api(url, body, expected=200, method=body === undefined ? 'GET' : 'POST') {
  const res = await fetch(base + url, { method, headers: { Authorization:'Bearer ' + daemon.token, 'Content-Type':'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  assert.equal(res.status, expected, method + ' ' + url + ' returned ' + res.status);
  const value = await res.json();
  assert.ok(!JSON.stringify(value).includes(token), 'API key leaked from ' + url);
  return value;
}
const settings = () => api('/api/settings');
const put = (url, body, code=200) => api(url,body,code,'PUT');
const patch = (id, body, code=200) => api('/api/sessions/' + id, body, code, 'PATCH');
const wait = async (condition, label) => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(40);
  }
  throw new Error('Timeout: ' + label);
};
const id = name => page.getByTestId(name);
const input = () => id('message-composer');
const dialog = () => page.locator('.settings-dialog');
const desktop = name => dialog().locator('[data-desktop=' + name + ']');
const pageTab = name => dialog().locator('[data-settings-tab=' + name + '],[data-page=' + name + ']').click();
const open = async (name='safety') => {
  await id('open-settings').click();
  await pageTab(name);
};
const save = async () => {
  await dialog().locator('button[type=submit]').click();
  await dialog().waitFor({ state:'hidden' });
};
const reload = async () => {
  await page.reload({ waitUntil:'networkidle' });
  await input().waitFor();
};
async function snapshot(name) {
  if (!shots) return;
  await page.screenshot({ path:path.join(shots, name + '.png'), animations:'disabled' });
}
const large = { width:1440,height:900 };
const endpoint = () => 'http://127.0.0.1:' + localServer.address().port + '/v1';
const close = async () => {
  await dialog().locator('.settings-back').click();
  await dialog().waitFor({state:'hidden'});
};
const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
async function layout(name, anchor) {
  for (const width of [600,768,959,960,1120,1280,1440]) {
    await page.setViewportSize({ width, height: width === 600 ? 540 : width < 1100 ? 760 : 900 });
    await frame();
    if (anchor) await anchor.evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }));
    await frame();
    const overflow = await page.evaluate(() => [document.body,document.documentElement,
      ...document.querySelectorAll('.settings-dialog,.settings-rail,.settings-body,.settings-scroll,.setting-row,.setting-value,fieldset,.archive-candidates,.theme-transfer,.chat-titlebar,.chat-sidebar,[data-testid=composer-toolbar]')]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map(el => [el.className || el.tagName, el.scrollWidth - el.clientWidth]));
    assert.deepEqual(overflow,[],name + ' overflow at ' + width + ': ' + overflow);
    if (width === 600 || width === 1440) await snapshot(name + '-' + width);
  }
}

const batch = '/api/desktop/archive-batch';
const activeId = 'default-session', spaceId = 'default-space';
const preview = () => api(batch,{action:'preview',activeId});
const commit = (items, expected=200, extra={}) => api(batch,{ action:'archive', activeId, items, confirmed:true, ...extra },expected);
const create = (title,space=spaceId) => daemon.db.createSession({spaceId:space, title});
const chat = key => daemon.db.getSession(key);
const ref = key => ({id:key,updatedAt:chat(key).updated_at});

async function backend() {
  const cold = await api('/api/metrics/cold-start');
  assert.ok(cold.totalTokens > 0 && cold.totalTokens < 1400 && !cold.lazyToolsTokens);
  assert.equal((await settings()).telemetry,false);
  for (const [headers,status] of [[{},401],[{ Origin:'https://example.invalid', Authorization:'Bearer ' + daemon.token },403]]) {
    const res = await fetch(base + batch, { method:'POST', headers, body:'{}' });
    assert.equal(res.status, status);
  }
  for (const desktop of [{followLanguage:1},{sendKey:true},{sendKey:'always'},{shortcuts:{attach:'Ctrl+N'}},{shortcuts:{attach:'Enter'}}])
    await put('/api/settings',{desktop},400);
  await put('/api/gateways',{gateways:[{ id:'local',name:'Local', baseUrl:endpoint(), apiKeys:[token], protocol:'openai',models:[model],enabled:true }]});
  await put('/api/routing',{chat:{gatewayId:'local',modelId:model}});
  await put('/api/settings',{ themeMode:'light',locale:'zh-CN', desktop:{ localName:'读者', readingSpeed:140, fileLocation:'manager', homeSuggestions:true } });
  console.log('PASS 12.1 Auth, Origin, invalid bindings and preferences, telemetry off,',cold.totalTokens,'cold tokens');

  const a = create('一月书单').id;
  const b = create('整理课堂笔记').id;
  const pin = create('置顶书签').id;
  await patch(pin,{pinned:true});
  const pending = create('等待确认').id;
  daemon.db.createApproval({sessionId:pending, toolName:'write_file', argsJson:'{}', riskReason:'fixture'});
  const queued = create('排队中').id;
  daemon.db.createDurableRun({sessionId:queued,spaceId,status:'queued'});
  const running = create('正在处理').id;
  daemon.db.updateSession(running,{status:'running'});
  const planned = create('每日计划').id;
  daemon.db.createSchedule({sessionId:planned,spaceId, name:'fixture',recipeId:'fixture',templateHash:'fixture',
    scheduleKind:'daily',timezone:'UTC',dailyTime:'08:00',nextRunUtc:Date.now()+86400000,nextLocalSlotKey:'tomorrow'});
  const first = await preview();
  assert.deepEqual(first.candidates.map(c => c.id).sort(), [a,b].sort());
  assert.equal(first.skipped,6);
  const later = create('稍后创建').id;
  for (const key of [activeId,pin,pending,queued,running,planned]) await commit([ref(a),ref(key)],409);
  for (const items of [[], [null], [ref(a),ref(a)], [{id:a}], [ref(a),{id:b,updatedAt:1.2}],
    Array.from({length:501},(_,n)=>({id:'chat'+n,updatedAt:1}))]) await commit(items,400);
  await commit([ref(a)],400,{confirmed:false});
  await commit([ref(a)],409,{activeId:'no-such-chat'});
  await commit([ref(a)],400,{action:'undo'});
  await commit([ref(a)],400,{action:'delete'});
  await delay(5);
  daemon.db.updateSession(b,{title:'整理课堂笔记（更新）'});
  const fromList = key => first.candidates.find(c => c.id === key);
  await commit([fromList(a),fromList(b)],409);
  assert.deepEqual(ref(a),{id:a,updatedAt:fromList(a).updatedAt},'roll back even the first write');
  assert.ok(!chat(a).archived_at && !chat(b).archived_at);
  const done = await commit([fromList(a),ref(b)]);
  assert.ok(chat(a).archived_at && chat(b).archived_at && !chat(later).archived_at);
  await commit(done.changed,409,{action:'undo',archivedAt:done.archivedAt+1});
  await commit(done.changed,200,{action:'undo',archivedAt:done.archivedAt});
  await commit(done.changed,409,{action:'undo',archivedAt:done.archivedAt});
  assert.ok(!chat(a).archived_at && !chat(b).archived_at);
  const lateQueue = create('新任务').id;
  const seen = (await preview()).candidates.find(c => c.id === lateQueue);
  daemon.db.createDurableRun({sessionId:lateQueue,spaceId,status:'waiting_input'});
  await commit([ref(a),seen],409);
  assert.ok(!chat(a).archived_at);
  console.log('PASS 12.2 Active chat, pin, approval, queue, schedule, running and stale lists, transaction rollback and undo');
  // Leave only ordinary chats in the UI. None of these isolated fixtures has an executable action.
  for (const key of [pending,planned,queued,running,lateQueue]) daemon.db.deleteSession(key);
  const folder = path.join(workspaceDir,'notes');
  fs.mkdirSync(folder);
  const project = daemon.db.createSpace({id:randomUUID(), name:'读书笔记',workspacePath:folder});
  const one = create('阅读计划',project.id).id;
  const two = create('章节摘要',project.id).id;
  return {one,two,a,pin,project:project.id};
}

async function archiveUi({one,two,a,pin,project}) {
  await open();
  await desktop('localName').fill('尚未保存');
  await pageTab('data');
  const show = () => id('archive-preview').click();
  const choice = key => page.locator('[data-archive-id="' + key + '"]');
  await show();
  await id('archive-list').waitFor();
  assert.equal(await choice(activeId).count(),0);
  assert.equal(await choice(pin).count(),0);
  assert.equal(await id('archive-confirm').isDisabled(),true);
  await id('archive-all').check();
  await id('archive-project').selectOption(project);
  assert.ok(await id('archive-confirm').isDisabled());
  assert.equal(await choice(a).count(),0);
  await id('archive-all').check();
  await choice(two).uncheck();
  assert.equal(await id('archive-all').isChecked(),false);
  await layout('32-archive-selection',id('archive-project'));
  await id('archive-cancel').click();
  assert.ok(!chat(one).archived_at && !chat(two).archived_at);
  await show();
  await id('archive-project').selectOption(project);
  await id('archive-all').check();
  await delay(10);
  daemon.db.updateSession(two,{title:'章节摘要与索引'});
  await id('archive-confirm').click();
  await dialog().getByRole('alert').filter({hasText:'重新预览'}).waitFor();
  assert.ok(!chat(one).archived_at && !chat(two).archived_at);
  await show();
  await choice(two).locator('..').getByText(/章节摘要与索引/).waitFor();
  await id('archive-project').selectOption(project);
  await id('archive-all').check();
  await id('archive-confirm').click();
  await id('archive-undo').waitFor();
  await page.locator('[data-chat-id="'+one+'"]').first().waitFor({state:'detached'});
  assert.ok(chat(one).archived_at && chat(two).archived_at && !chat(a).archived_at);
  await layout('33-undo-archive',id('archive-undo'));
  await id('archive-undo').click();
  await dialog().getByRole('status').filter({hasText:'已撤销'}).waitFor();
  assert.ok(!chat(one).archived_at && !chat(two).archived_at);
  await show();
  await choice(two).check();
  await id('archive-confirm').click();
  await id('archive-undo').waitFor();
  await pageTab('archived');
  await id('restore-chat').click();
  await id('restore-chat').waitFor({state:'detached'});
  assert.ok(!chat(two).archived_at && chat(two).space_id === project);
  await pageTab('safety');
  assert.equal(await desktop('localName').inputValue(),'尚未保存');
  await close();
  assert.equal((await settings()).desktop.localName,'读者');
  assert.equal(calls.length,0);
  console.log('PASS 12.3 Preview, scope, select one or all, cancel, conflict, confirm, undo, restore and other unsaved edits');
}

async function sections() {
  await open();
  const panel = dialog().locator('.settings-scroll');
  for (const [first,second,key] of [['desktop','notifications','[data-desktop=notifyApproval]'],
    ['conversation','configuration','[data-pref=reasoningEffort]']]) {
    await pageTab(first);
    const handle = await dialog().locator(key).elementHandle();
    assert.ok(handle);
    await pageTab(second);
    for (const width of [600,960,1440]) {
      await page.setViewportSize({width,height:width === 600 ? 540 : 900});
      await frame();
      assert.equal(await panel.getAttribute('aria-labelledby'),'settings-tab-' + second);
      const offset = await dialog().locator('[data-section=' + second + '] h2').evaluate(el =>
        el.getBoundingClientRect().top - el.closest('.settings-scroll').getBoundingClientRect().top);
      assert.ok(offset >= 0 && offset < 80,second + ' title offset at ' + width + ': ' + offset);
      assert.equal(await dialog().locator(key).count(),1);
      assert.equal(await handle.evaluate(el => el.isConnected),true,'same element across navigation');
    }
    await panel.evaluate(el => el.scrollTop = 0);
    await wait(async () => await panel.getAttribute('aria-labelledby') === 'settings-tab-' + first,'return to '+first);
    await panel.evaluate(el => el.scrollTop = el.scrollHeight);
    await wait(async () => await panel.getAttribute('aria-labelledby') === 'settings-tab-' + second,'scroll to '+second);
  }
  for (const [name,target] of [['归档所有聊天','archive-preview'],['复制主题','theme-copy'],['导入主题','theme-import']]) {
    await id('settings-search').fill(name);
    await id('settings-search').press('Enter');
    await wait(() => id(target).evaluate(el => el === document.activeElement),'search '+name);
  }
  await close();
  console.log('PASS 12.4 One set of controls per section, scrolling, resizing, search and keyboard focus');
}

async function themes() {
  // Simulate clipboard grant and denial at this origin without overwriting the user's clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText: async text => { window.testCopy = text; },
    }});
  });
  await open('desktop');
  await id('theme-copy').click();
  const source = await page.evaluate(() => window.testCopy);
  assert.ok(source && !source.includes('读者') && !source.includes(token) && !source.includes(workspaceDir));
  const data = JSON.parse(source);
  assert.equal(data.format,'omnikernel.theme.v1');
  assert.deepEqual(Object.keys(data.settings).sort(),['chatFontSize','codeFont','codeSize','contentFont','contrast','darkColors',
    'darkFonts','highContrast','interfaceFont','interfaceSize','interfaceWeight','lightColors','lightFonts','splitPalette','translucentSidebar']);
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await id('theme-copy').click();
  const area = id('theme-json');
  assert.equal(await area.inputValue(),source);
  assert.equal(await area.isEditable(),false);
  await id('theme-import').click();
  const load = async text => { await area.fill(text); await id('theme-apply').click(); };
  for (const bad of ['{', 'null', '{"format":"other"}',JSON.stringify({...data, token:'fake'}),
    ...[{fileLocation:'app'}, {interfaceSize:'17'}, {darkFonts:{codeSize:100}}, {lightFonts:{codeFont:'url(file)'}},
      {lightColors:{background:'url(test)'}}, {darkColors:{background:'#111111',foreground:'#111111'}},
      {lightColors:{foreground:'#222222',unknown:'x'}}, {darkFonts:[]}].map(change => JSON.stringify({...data,settings:{...data.settings,...change}}))]) {
    await load(bad);
    await dialog().getByRole('alert').filter({hasText:'无法导入'}).waitFor();
  }
  const custom = JSON.stringify({...data,settings:{...data.settings, interfaceSize:17,chatFontSize:18,
    contentFont:'serif',lightColors:{accent:'#217346',background:'#f5f9f7',foreground:'#15372c'}}},null,2);
  await area.fill(custom);
  await layout('34-import-theme',area);
  await id('theme-apply').click();
  assert.equal(await desktop('interfaceSize').inputValue(),'17');
  assert.equal(await dialog().locator('.palette-preview').evaluate(el => getComputedStyle(el).backgroundColor),'rgb(245, 249, 247)');
  await layout('35-theme-preview',dialog().locator('.palette-preview'));
  await close();
  assert.equal((await settings()).desktop.interfaceSize,14);
  await open('desktop');
  await id('theme-import').click();
  await load(custom);
  await desktop('notifyApproval').check();
  await save();
  await reload();
  const workbench = () => page.locator('.omni-workbench').evaluate(el => getComputedStyle(el).fontSize);
  assert.equal(await workbench(),'17px');
  assert.equal((await settings()).desktop.lightColors.accent,'#217346');
  await open('desktop');
  await id('desktop-reset').click();
  await save();
  await reload();
  const prefs = (await settings()).desktop;
  assert.equal(await workbench(),'14px');
  assert.equal(prefs.notifyApproval,false);
  assert.deepEqual(prefs.lightColors,{});
  assert.equal(prefs.readingSpeed,140);
  assert.equal(prefs.homeSuggestions,true);
  assert.equal(prefs.fileLocation,'manager');
  assert.equal(prefs.localName,'读者');
  assert.equal(calls.length,0);
  console.log('PASS 12.5 Theme-only export, denied clipboard, invalid imports, preview, discard, saved CSS and scoped reset');
}

async function editor() {
  await open();
  await id('settings-locale-select').selectOption('auto');
  await id('settings-modified-enter').check();
  await id('send-key-scope').selectOption('multiline');
  await layout('36-send-key',id('send-key-scope'));
  await pageTab('shortcuts');
  assert.equal(await id('send-key-shortcuts').inputValue(),'multiline');
  const attach = dialog().locator('[data-shortcut=attach]');
  assert.equal(await attach.inputValue(),'Ctrl+U');
  await save();
  await reload();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.evaluate(() => {
    Object.defineProperty(navigator,'languages',{configurable:true,value:['ja','zh-CN','en']});
    window.dispatchEvent(new Event('languagechange'));
  });
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
  await open();
  await id('settings-locale-select').selectOption('zh-CN');
  await save();
  await reload();
  assert.equal(await page.evaluate(() => document.documentElement.lang),'zh-CN');
  const pick = async key => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),input().press(key)]);
    await chooser.setFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('local test')});
    const chip = id('attachment-chip');
    await chip.waitFor();
    assert.match(await chip.innerText(),/notes\.txt/);
    await chip.locator('button').last().click();
    await chip.waitFor({state:'detached'});
  };
  await pick('Control+u');
  await open('shortcuts');
  await attach.selectOption('Alt+5');
  await save();
  await reload();
  await pick('Alt+5');
  assert.equal(calls.length,0);
  await input().fill('第一段\n第二段');
  await input().press('Control+End');
  await input().press('Enter');
  assert.equal(await input().inputValue(),'第一段\n第二段\n');
  assert.equal(calls.length,0);
  await input().press('Control+Enter');
  await wait(() => calls.length === 1 && !daemon.agentLoop.isRunning(activeId),'multiline send');
  await input().fill('单行');
  await input().press('Enter');
  await wait(() => calls.length === 2 && !daemon.agentLoop.isRunning(activeId),'single line send');
  assert.equal(calls.length,2);
  console.log('PASS 12.6 Language detection and manual override, file chooser, remapping and multiline send');
}

try {
  await new Promise(resolve => localServer.listen(0,'127.0.0.1',resolve));
  await start();
  const fixtures = await backend();
  browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || chromium.executablePath(),headless:true });
  page = await browser.newPage({viewport:large,colorScheme:'light',locale:'en-US'});
  page.setDefaultTimeout(12000);
  page.on('pageerror',err => errors.push(err.message));
  page.on('request',r => { if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== base) remote.push(new URL(r.url()).origin); });
  await page.goto(base + '/?token=' + encodeURIComponent(daemon.token),{waitUntil:'networkidle'});
  await input().waitFor();
  await archiveUi(fixtures);
  await sections();
  await themes();
  await editor();
  assert.deepEqual(errors,[]);
  assert.deepEqual(remote,[]);
  await page.close();
  await daemon.stop();
  await start();
  const prefs = (await settings()).desktop;
  assert.equal(prefs.sendKey,'multiline');
  assert.equal(prefs.followLanguage,false);
  assert.equal(prefs.shortcuts.attach,'Alt+5');
  assert.ok(!chat(fixtures.two).archived_at);
  console.log('Wave 12 verified');
} catch (err) {
  if (page && !page.isClosed()) await snapshot('error').catch(() => {});
  console.error('Wave 12 failed',String(err.stack ?? err).replaceAll(token,'[test]').replaceAll(daemon?.token ?? 'n/a','[local]'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await daemon?.stop();
  localServer.closeAllConnections(); localServer.close();
  await fs.promises.rm(root,{recursive:true,force:true,maxRetries:5});
}
