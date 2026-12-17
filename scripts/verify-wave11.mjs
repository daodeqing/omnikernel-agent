#!/usr/bin/env node
// Real SQLite, daemon, Chromium, role routing and wire requests. No external API or user profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createDaemonServer } from '../dist/daemon.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-w11-'));
const dataDir = path.join(root,'data');
const workspaceDir = path.join(root,'workspace');
const other = path.join(workspaceDir,'notes');
const shots = process.env.OMNIKERNEL_WAVE11_SCREENSHOT_DIR;
for (const dir of [dataDir,other,shots].filter(Boolean)) fs.mkdirSync(dir,{ recursive:true });
const model = 'gpt-5.4-mini';
const astra = 'gpt-6.3-astra';
const token = randomUUID();
const persistentOutput = [
  {type:'reasoning_deadline',reason:'activated',deadline:new Date(Date.now()+86_400_000).toISOString()},
  {type:'current_time_reminder',time:new Date().toISOString()},
  {type:'clock_call',id:'clock1',call_id:'clock1'}, {type:'clock_call_output',call_id:'clock1',output:new Date().toISOString()},
  {type:'reasoning',encrypted_content:'opaque-provider-only',summary:[]},
  {type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'读取项目文件'}]},
  {type:'function_call',call_id:'file1',status:'completed',name:'read_file',arguments:'{"path":"README.md"}'},
];
const errors = [], remote = [], calls = [];
const localServer = http.createServer(async (req,res) => {
  if (req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(401); return res.end('{}');
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type':'application/json' });
    return res.end(JSON.stringify({data:[{id:'custom-text'}, {id:astra}]}));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (!['/v1/chat/completions','/v1/responses'].includes(req.url)) {
    res.writeHead(404); return res.end('{}');
  }
  calls.push({ path: req.url, body });
  if (body.model === 'retired-model') {
    res.writeHead(404); return res.end('{}');
  }
  const response = '## 阅读计划\n\n本周先读第一章，再整理两条笔记。\n\n```js\nconst chapter = 1;\n```';
  if (req.url.endsWith('/responses')) {
    const summary = { type:'reasoning', summary:[{type:'summary_text',text:'概括阅读目标'}] };
    const result = { model: body.model, status: 'completed', usage: { input_tokens: 60, output_tokens: 10 },
      output: [...(body.reasoning?.summary ? [summary] : []), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: response }] }] };
    if (body.reasoning?.experimental?.persistent && body.input.at(-1)?.role === 'user') {
      const task = body.input.at(-1).content;
      if (task === '读取说明') result.output = persistentOutput;
      if (task === '缺少截止时间') result.output = persistentOutput.slice(1);
      if (task === '已过期') {
        result.output = []; result.status = 'incomplete';
        result.incomplete_details = {reason:'reasoning_deadline_exceeded'};
      }
      res.writeHead(200, { 'Content-Type':'application/json' }); return res.end(JSON.stringify(result));
    }
    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (body.reasoning?.summary) res.write('data: ' + JSON.stringify({ type:'response.reasoning_summary_text.delta', delta:'概括阅读目标' }) + '\n\n');
      res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: response }) + '\n\n');
      return res.end('data: ' + JSON.stringify({ type: 'response.completed', response: result }) + '\n\n');
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(result));
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ model: body.model, choices: [{ message: { role:'assistant', content: response }, finish_reason:'stop' }],
    usage: { prompt_tokens: 60, completion_tokens: 10 } }));
});
let daemon, base, browser, page;
async function start() {
  daemon = createDaemonServer({ host:'127.0.0.1', port:0, dataDir, workspaceDir, defaultApiKey:'', defaultGatewayUrl:'http://127.0.0.1:8317/v1' });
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
const pref = name => dialog().locator('[data-pref=' + name + ']');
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
async function layout(name, widths=[600,768,959,960,1100,1280,1440]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height:width === 600 ? 540 : width < 1100 ? 760 : 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const failed = await page.evaluate(() => [document.documentElement,document.body,
      ...document.querySelectorAll('dialog[open],header,.settings-rail,.settings-scroll,.settings-body,.setting-row,.setting-value,[data-settings-panel],[data-gateway],fieldset,.chat-sidebar,[data-testid=message-composer],[data-testid=composer-toolbar],.session-controls,.chat-titlebar')]
      .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1 && node.tagName !== 'TEXTAREA')
      .map(node => (node.className || node.tagName) + ' ' + (node.scrollWidth - node.clientWidth)));

    assert.deepEqual(failed, [], name + ' overflow at ' + width + ': ' + failed);
    if (width === 600 || width === 1440) await snapshot(name + '-' + width);
    if (shots && width === 1440 && /^\d\d-/.test(name)) {
      const panel = page.locator('.settings-scroll:visible');
      if (!await panel.count()) continue;
      const { height, max, top } = await panel.evaluate(el => ({
        height: el.clientHeight, max: el.scrollHeight - el.clientHeight, top: el.scrollTop,
      }));
      if (height < 1 || max < 1) continue;
      const pages = Math.ceil(max / (height * 0.9));
      for (let i = 1; i <= pages; i++) {
        await panel.evaluate((el, y) => el.scrollTop = y, Math.round(i * max / pages));
        await snapshot(name + '-' + width + '-p' + (i + 1));
      }
      await panel.evaluate((el, y) => el.scrollTop = y, top);
    }
  }
}
async function send(chatId, text) {
  const before = calls.length;
  await input().fill(text);
  await input().press('Enter');
  await wait(() => calls.length === before + 1 && !daemon.agentLoop.isRunning(chatId), 'chat request ' + text);
  await wait(() => daemon.sessionTree.getAncestryChain(chatId).at(-1)?.role === 'assistant','assistant');
  return calls.at(-1);
}

async function backend() {
  const cold = await api('/api/metrics/cold-start');
  assert.ok(cold.totalTokens > 0 && cold.totalTokens < 1400 && !cold.lazyToolsTokens);
  assert.equal((await settings()).telemetry, false);
  assert.equal((await fetch(base + '/api/desktop/storage')).status,401);
  assert.equal((await fetch(base + '/api/desktop/storage', { headers:{ Origin:'https://example.invalid', Authorization:'Bearer ' + daemon.token } })).status,403);
  for (const desktop of [{ chatFontSize:70 },{ codeSize:0 },{ interfaceSize:'15' },{ motion:'snappy' },{ alertVolume:101 },{ startup:'shell' },
    { lightFonts:{chatFontSize:100} },{ darkFonts:{interfaceWeight:'bolder'} },{ lightFonts:{broadcast:false} },
    { darkFonts:{codeFont:'url(file)'} },{ darkFonts:{lightFonts:{}} },{ lightFonts:[] },{ darkFonts:null },
    { fileLocation:'cmd' },{ readingSpeed:10 },{ readAloud:'yes' },{ readingVoice:'a'.repeat(321) },
    { darkColors:{ foreground:'red' } },{ lightColors:{ url:'x' } },{ reasoningLevels:['low','low'] },{ reasoningLevels:['fake'] },
    { autoArchiveDays:1 },{ independentFolder:'relative' },{ terminalShell:'cmd /c exit' },{ predictions:'yes' },{ localName:'x'.repeat(61) }]) {
    await put('/api/settings',{ desktop },400);
  }
  for (const conversation of [{ speed:'fast' },{ speed:{mode:'fast',gatewayId:'fake',modelId:model,price:{input:0,output:6}} },{ persistent:'yes' },{ reasoningSummary:'plain' },{ plannerEffort:'turbo' },{ emoji:'on' },{ verbosity:1 }]) await put('/api/settings',{ conversation },400);
  await api('/api/desktop/projects',{ name:' ' },400);
  await api('/api/desktop/projects',{ name:'Bad path',workspacePath:'relative' },400);
  await api('/api/desktop/import',{ title:'X',spaceId:'default-space',confirmed:true,messages:[{role:'system',content:'skip'}] },400);
  assert.equal(daemon.db.listSpaces().length,1);
  const dir = (await api('/api/desktop/folders',{ path:workspaceDir })).children;
  assert.ok(dir.some(d => d.path === fs.realpathSync(other)));
  const endpoint = 'http://127.0.0.1:' + localServer.address().port + '/v1';
  await put('/api/gateways', { gateways: [
    { id:'local', name:'Local', baseUrl:endpoint, apiKeys:[token], protocol:'openai', models:[model,'custom-text'], enabled:true },
    { id:'agent', name:'Responses', baseUrl:endpoint, apiKeys:[token], protocol:'responses', models:[astra], enabled:true },
  ] });
  await put('/api/routing',{ chat:{ gatewayId:'local', modelId:model } });
  await put('/api/settings',{ themeMode:'light', locale:'zh-CN', conversation:{ reasoningEffort:'medium' } });
  await patch('default-session',{ reasoning_effort:'max' },400);
  await patch('default-session',{ reasoning_effort:'infinite' },400);
  await patch('default-session',{ pinned:1 },400);
  const chat = daemon.db.createSession({spaceId:'default-space', title:'旧聊天'});
  const pin = daemon.db.createSession({spaceId:'default-space', title:'常用笔记'});
  await patch(pin.id,{ pinned:true });
  const working = daemon.db.createSession({spaceId:'default-space', title:'忙碌'});
  daemon.db.updateSession(working.id,{status:'running'});
  await patch(working.id,{ archived:true },409);
  const old = Date.now() - 12 * 86400000;
  daemon.db.getRawDb().prepare('UPDATE sessions SET updated_at=?').run(old);
  await put('/api/settings',{desktop:{ autoArchiveDays:7 }});
  assert.equal((await api('/api/desktop/auto-archive',{ activeId:'default-session' })).archived,1);
  assert.ok(daemon.db.getSession(chat.id).archived_at);
  assert.ok(!daemon.db.getSession(pin.id).archived_at);
  assert.ok(!daemon.db.getSession(working.id).archived_at);
  assert.ok(!daemon.db.getSession('default-session').archived_at);
  await api('/api/sessions/' + chat.id + '/send',{content:'archived'},409);
  await put('/api/settings',{desktop:{ autoArchiveDays:0 }});
  daemon.db.deleteSession(working.id);
  console.log('PASS 11.1 Auth, cold start',cold.totalTokens,'tokens, strict preferences and protected auto-archive');
}
const destinations = [
  ['速度','Speed','[data-pref=speed]'],
  ['首页建议','Home suggestions','[data-desktop=homeSuggestions]'],
  ['资料空间搜索','Workspace search','[data-testid=allow-local-search]'],
  ['沙盒设置','Sandbox settings','[data-testid=configure-permissions]'],
  ['允许网页搜索','Allow web search','[data-testid=allow-web-search]'],
  ['允许使用插件','Allow plugins','[data-testid=allow-plugins]'],
  ['Persistent 模式','Persistent mode','[data-pref=persistent]'],
  ['推理摘要','Reasoning summary','[data-pref=reasoningSummary]'],
  ['检查工具','Check tools','[data-testid=check-workspace-tools]'],
  ['项目外聊天文件夹','Standalone chat folder','.directory-field input'],
  ['集成终端 Shell','Integrated terminal shell','[data-desktop=terminalShell]'],
  ['显示名称','Display name','[data-desktop=localName]'],
  ['启动界面','Start screen','[data-desktop=startup]'],
  ['默认使用完整视图','Use full view by default','[data-desktop=fullView]'],
  ['自动归档不活跃的聊天','Auto-archive inactive chats','[data-desktop=autoArchiveDays]'],
  ['可用推理级别','Available reasoning levels','[data-level]'],
  ['显示预测消息','Show predicted messages','[data-desktop=predictions]'],
  ['纯文本编辑器','Plain text editor','[data-desktop=plainText]'],
  ['显示上下文使用情况','Show context usage','[data-desktop=contextMeter]'],
  ['预设主题','Theme preset','[data-testid=color-preset]'],
  ['分别设置浅色和深色模式','Separate light and dark modes','[data-desktop=splitPalette]'],
  ['强调色','Accent color','[data-color=accent]'],
  ['背景','Background','[data-color=background]'],
  ['前景','Foreground','[data-color=foreground]'],
  ['对比度','Contrast','[data-desktop=contrast]'],
  ['界面字体','Interface font','[data-desktop=interfaceFont]'],
  ['界面字体样式','Interface font style','[data-desktop=interfaceWeight]'],
  ['界面字号','Interface font size','[data-desktop=interfaceSize]'],
  ['内容字体','Content font','[data-desktop=contentFont]'],
  ['代码字体','Code font','[data-desktop=codeFont]'],
  ['代码字体大小','Code font size','[data-desktop=codeSize]'],
  ['减少动态效果','Reduce motion','[data-desktop=motion]'],
  ['半透明侧边栏','Translucent sidebar','[data-desktop=translucentSidebar]'],
  ['显示聊天预览','Show chat previews','[data-desktop=showPreviews]'],
  ['差异标记','Diff markers','[data-desktop=diffMarkers]'],
  ['使用指针光标','Use pointer cursor','[data-desktop=pointerCursor]'],
  ['智能标点','Smart punctuation','[data-desktop=smartPunctuation]'],
  ['拼写检查','Spell check','[data-desktop=spellcheck]'],
  ['启用问题通知','Question notifications','[data-desktop=notifyQuestion]'],
  ['通知提示音','Notification sound','[data-desktop=alertSound]'],
  ['系统通知','System notifications','[data-notices]'],
  ['配置范围','Configuration scope','[data-config-toggle]'],
  ['输出详细程度','Output verbosity','[data-pref=verbosity]'],
  ['规划模型推理强度','Planner effort','[data-pref=plannerEffort]'],
  ['执行模型推理强度','Executor effort','[data-pref=executorEffort]'],
  ['亲切程度','Warmth','[data-pref=warmth]'],
  ['热情程度','Enthusiasm','[data-pref=enthusiasm]'],
  ['表情符号','Emoji','[data-pref=emoji]'],
  ['可视化回答','Visual answers','[data-pref=visualAnswers]'],
  ['标题和列表','Headings and lists','[data-pref=headings]'],
  ['导入聊天','Import chat','[data-testid=import-file]'],
  ['已归档的聊天','Archived chats','input[type=search]'],
  ['设备存储','Device storage','#settings-content[aria-labelledby=settings-tab-storage] h2'],
  ['导出聊天','Export chat','[data-testid=export-chat]'],
  ['记忆摘要','Memory summary','#settings-content[aria-labelledby=settings-tab-memory] h2'],
  ['插件','Plugins','#settings-content[aria-labelledby=settings-tab-extensions] h2'],
  ['钩子','Hooks','#settings-content[aria-labelledby=settings-tab-hooks] h2'],
  ['工作树','Worktrees','#settings-content[aria-labelledby=settings-tab-worktrees] h2'],
  ['Git 变更','Git changes','#settings-content[aria-labelledby=settings-tab-diff] h2'],
  ['代码审查','Code review','#settings-content[aria-labelledby=settings-tab-review] h2'],
  ['关于','About','#settings-content[aria-labelledby=settings-tab-about] h2'],
];
async function checkSearch(lang) {
  const finder = id('settings-search');
  await page.setViewportSize({ width: 600, height: 540 });
  for (const [zh, en, selector] of destinations) {
    await page.keyboard.press('Control+f');
    await finder.fill(lang === 'en' ? en : zh);
    await finder.press('Enter');
    await wait(() => page.evaluate(s => document.activeElement?.matches(s), selector), lang + ' search ' + en + ' -> ' + selector);
  }
  console.log('PASS 11.6', lang, destinations.length, 'additional keyboard search destinations');
}

async function checkPersistent(idChat) {
  const effort = id('session-effort');
  await effort.selectOption('none');
  await wait(() => daemon.db.getSession(idChat).reasoning_effort === 'none','save explicit none');
  assert.equal((await send(idChat,'关闭推理')).body.reasoning_effort,'none');
  await id('session-model').selectOption('agent/' + astra);
  await wait(() => daemon.db.getSession(idChat).model_id === 'agent/' + astra,'save Astra');
  await effort.locator('option:checked').filter({hasText:'Persistent'}).waitFor({state:'attached'});
  assert.match(await effort.locator('option:checked').innerText(),/Persistent/);
  const before = calls.length;
  await input().fill('读取说明');
  await input().press('Enter');
  await wait(() => calls.length > before && !daemon.agentLoop.isRunning(idChat),'tool continuation');
  assert.equal(calls.length,before+2,'exactly one request and one continuation');
  const [first, second] = calls.slice(-2).map(c => c.body);
  for (const body of [first,second]) {
    assert.equal(body.model,astra);
    assert.deepEqual(body.reasoning.experimental,{persistent:{deadline:'24h'}});
    assert.equal(body.reasoning.effort,undefined);
    assert.equal(body.store,false);
    assert.deepEqual(body.include,['reasoning.encrypted_content']);
    assert.equal(body.tools.filter(t => t.type === 'clock').length,1);
  }
  assert.deepEqual(second.input.slice(0,-1),[...first.input,...persistentOutput]);
  assert.equal(second.input.at(-1).type,'function_call_output');
  assert.equal(second.input.at(-1).call_id,'file1');
  assert.match(second.input.at(-1).output,/not sent/);
  const history = () => daemon.sessionTree.getAncestryChain(idChat);
  assert.doesNotMatch(JSON.stringify(history()),/opaque-provider-only|reasoning_deadline/);
  const priorToolCount = history().filter(m => m.role === 'tool').length;
  const ignored = await send(idChat,'缺少截止时间');
  assert.doesNotMatch(JSON.stringify(ignored.body),/opaque-provider-only|reasoning_deadline/);
  assert.equal(history().filter(m => m.role === 'tool').length,priorToolCount);
  assert.match(history().at(-1).content,/未确认有效/);
  await send(idChat,'已过期');
  assert.match(history().at(-1).content,/时间上限/);
  await effort.selectOption('default');
  await wait(() => daemon.db.getSession(idChat).reasoning_effort === 'default','model default');
  const plain = await send(idChat,'按模型默认值回答');
  assert.equal(plain.body.reasoning?.experimental,undefined);
  assert.equal(plain.body.reasoning?.effort,undefined);
  assert.equal(plain.body.include,undefined);
  assert.ok(!plain.body.tools.some(t => t.type === 'clock'));
  console.log('PASS 11.8 Persistent mode, clock, exact stateless tool replay, deadline, missing confirmation, no cross-turn provider data');
}

async function checkDeviceSettings(workspace) {
  // Exercise the transport boundary without changing login items, opening a personal folder or playing audio.
  const count = calls.length;
  fs.writeFileSync(path.join(workspace,'sample.md'),'local preview');
  await page.evaluate(() => {
    const result = window.deviceTest = { launch:false, changes:[], reveal:[], reading:[], stopped:0 };
    window.__OMNIKERNEL_DAEMON__ = { isTauri:true };
    window.__TAURI_INTERNALS__ = { invoke: async (operation,data) => {
      if (operation === 'plugin:autostart|is_enabled') return result.launch;
      if (operation === 'plugin:opener|reveal_item_in_dir') { result.reveal.push(...data.paths); return; }
      if (!['plugin:autostart|enable','plugin:autostart|disable'].includes(operation)) throw Error('Unknown desktop action');
      result.launch = operation === 'plugin:autostart|enable';
      result.changes.push(result.launch);
    }};
    const voices = [
      {voiceURI:'remote',name:'Online',lang:'zh-CN',localService:false},
      {voiceURI:'local',name:'Test voice',lang:'zh-CN',localService:true},
    ];
    Object.defineProperty(window,'speechSynthesis',{configurable:true,value:Object.assign(new EventTarget(),{
      getVoices:() => voices, cancel:() => result.stopped++,
      speak:part => result.reading.push([part.text, part.voice.voiceURI,part.rate])
    })});
    Object.defineProperty(window,'SpeechSynthesisUtterance',{configurable:true,value:class {constructor(text) {this.text=text;}}});
  });
  await open();
  await id('launch-at-login').check();
  await desktop('fileLocation').selectOption('manager');
  await pageTab('shortcuts');
  await dialog().locator('[data-shortcut=files]').selectOption('Alt+9');
  await pageTab('voice');
  await desktop('readAloud').check();
  assert.equal(await desktop('readingVoice').locator('option[value=remote]').count(),0);
  await desktop('readingVoice').selectOption('local');
  await desktop('readingSpeed').selectOption('125');
  await pageTab('configuration');
  await id('allow-web-search').check();
  await pageTab('conversation');
  await id('allow-local-search').check();
  assert.deepEqual(await page.evaluate(() => window.deviceTest.changes),[]);
  await save();
  assert.ok(daemon.geneCatalog.isEnabled('web_research') && daemon.geneCatalog.isEnabled('local_rag'));
  await id('read-reply').first().click();
  await id('read-reply').first().click();
  await page.keyboard.press('Alt+9');
  await id('explorer-mode-files').waitFor();
  const item = page.getByRole('button',{name:/sample\.md/}).first();
  await item.click();
  await item.click({modifiers:['Shift']});
  await page.getByText('local preview',{exact:true}).first().waitFor();
  const test = await page.evaluate(() => window.deviceTest);
  assert.deepEqual(test.changes,[true]);
  assert.deepEqual(test.reveal,[path.join(workspace,'sample.md')]);
  assert.equal(test.stopped,1);
  assert.equal(test.reading.length,1);
  assert.match(test.reading[0][0],/阅读计划/);
  assert.deepEqual(test.reading[0].slice(1),['local',1.25]);
  await page.keyboard.press('Alt+3');
  await open();
  await id('launch-at-login').uncheck();
  await desktop('fileLocation').selectOption('app');
  await pageTab('voice');
  await desktop('readAloud').uncheck();
  await save();
  assert.deepEqual(await page.evaluate(() => window.deviceTest.changes),[true,false]);
  await reload();
  assert.equal(await id('read-reply').count(),0);
  assert.equal(calls.length,count);
  console.log('PASS 11.10 Web and local search, simulated desktop login/reveal/read-aloud, local voices only, built-in file preview');
}

// Hold only the response to the session PATCH. A database write is not proof
// that React has received the selected model. Sending in this window must wait
// for the reply and use the new choice exactly once.
async function checkChoiceSave() {
  await page.setViewportSize(large);
  const choice = id('session-model');
  await choice.waitFor();
  const current = page.locator('.chat-sidebar [data-chat-id][aria-current=true]').first();
  await current.waitFor();
  const sid = await current.getAttribute('data-chat-id');
  const endpoint = base + '/api/sessions/' + sid;
  const hold = async (select, how, outcome) => {
    const before = calls.length;
    const deferred = Promise.withResolvers();
    let intercepted = false;
    const handle = async route => {
      if (route.request().method() !== 'PATCH') return route.continue();
      const response = outcome === 'failure' ? null : await route.fetch();
      intercepted = true;
      await deferred.promise;
      if (response) await route.fulfill({response});
      else await route.fulfill({status:409,json:{error:'choice was not saved'}});
    };
    await page.route(endpoint,handle);
    const prompt = 'Delayed send ' + outcome;
    try {
      await select();
      await wait(() => intercepted, 'intercept the session update');
      assert.equal(await choice.isDisabled(),true);
      await input().fill(prompt);
      await input().press(how);
      await input().press(how);
      await id('send-after-save').waitFor({timeout:3000});
      if (outcome === 'edit') await input().fill(prompt + ' edited');
      if (outcome === 'cancel') await input().press('Escape');
      if (outcome === 'expiry') await id('send-wait-expired').waitFor({timeout:16000});
      if (outcome === 'switch') {
        await page.locator('.chat-sidebar [data-chat-id]:not([aria-current=true]) button').first().click();
        await wait(async () => await current.getAttribute('data-chat-id') !== sid,'select another chat');
        assert.equal(await choice.isEnabled(),true,'a pending save only blocks the affected chat');
      }
      assert.equal(calls.length,before,'submitted before settings were acknowledged');
    } finally {
      deferred.resolve();
      await wait(async () => await choice.isEnabled(),'session update settled');
      await page.unroute(endpoint,handle);
    }
    await id('send-after-save').waitFor({state:'detached'});
    if (['edit','cancel','failure','switch','expiry'].includes(outcome)) {
      await page.waitForLoadState('networkidle');
      assert.equal(calls.length,before,'cancelled or failed save must not send');
      if (outcome === 'switch') {
        await page.locator('[data-chat-id="'+sid+'"] button').first().click();
        await wait(async () => await input().inputValue() === prompt,'draft restored on switching back');
      }
      assert.equal(await input().inputValue(),prompt + (outcome==='edit' ? ' edited' : ''));
      await input().fill('');
      return;
    }
    await wait(() => calls.length === before+1 && !daemon.agentLoop.isRunning(sid),'one accepted send');
    assert.equal(calls.at(-1).body.messages.at(-1).content,prompt);
    assert.equal(await input().inputValue(),'');
    return calls.at(-1).body;
  };
  assert.equal((await hold(() => choice.selectOption('custom-text'),'Enter','override')).model,'custom-text');
  assert.equal((await hold(() => choice.selectOption(''),'Enter','restore')).model,model);
  const changed = await hold(() => id('session-effort').selectOption('high'),'Control+Alt+e','effort');
  assert.equal(changed.reasoning_effort,'high');
  await hold(() => choice.selectOption('custom-text'),'Enter','failure');
  assert.equal(await choice.inputValue(),'');
  await hold(() => choice.selectOption('custom-text'),'Enter','edit');
  await hold(() => choice.selectOption(''),'Enter','cancel');
  await hold(() => choice.selectOption('custom-text'),'Enter','switch');
  await hold(() => choice.selectOption(''),'Enter','expiry');
  console.log('PASS 11.12 Delayed selection, one send with updated model and effort, no send on edit, Escape, failure or chat switch');
}

async function checkChangedCatalog() {
  const before = calls.length;
  const saved = (await settings()).modelRouting.chat;
  assert.equal(saved.modelId,model);
  await open('providers');
  await id('probe-drafts').click();
  const local = dialog().locator('[data-gateway="local"]');
  const picker = local.getByTestId('gateway-chat-model');
  await local.getByTestId('model-not-listed').waitFor();
  assert.equal(await picker.inputValue(),model,'a missing model must not appear to select another model');
  assert.match(await picker.locator('option:checked').textContent(),/not listed/);
  assert.deepEqual((await settings()).modelRouting.chat,saved);
  await picker.selectOption('custom-text');
  assert.equal(await local.getByTestId('model-not-listed').count(),0);
  assert.equal(await picker.inputValue(),'custom-text');
  await page.keyboard.press('Escape');
  await dialog().waitFor({state:'hidden'});
  assert.deepEqual((await settings()).modelRouting.chat,saved);
  assert.equal(calls.length,before);
  console.log('PASS 11.13 Catalog changes never substitute the first model, explicit choice and cancel verified');
}

async function checkProviderRecovery() {
  const before = calls.length;
  const original = (await settings()).modelRouting.chat;
  const target = (await settings()).gateways.find(g => g.id === original.gatewayId);
  const broken = { ...original, modelId:'retired-model' };
  await put('/api/routing',{chat:broken});
  await api('/api/gateways/check-chat',{...broken,baseUrl:target.baseUrl},422);
  assert.match((await settings()).gateways.find(g => g.id === target.id).lastError,/HTTP 404/);
  await reload();
  await open('providers');
  const local = dialog().locator('[data-gateway="local"]');
  const picker = local.getByTestId('gateway-chat-model');
  await local.getByText(/HTTP 404/).waitFor();
  assert.equal(await picker.inputValue(),broken.modelId,'keep the stored choice visible after failure');
  await picker.selectOption(original.modelId);
  assert.equal(await id('check-chat').isDisabled(),true);
  await save();
  await open('providers');
  await local.getByText(/HTTP 404/).waitFor();
  await id('check-chat').click();
  await id('gateway-notice').filter({hasText:'Received text'}).waitFor();
  assert.equal(await local.getByText(/HTTP 404/).count(),0,'successful test must clear the stale error in this open dialog');
  assert.ok(await id('check-chat').isEnabled(),'status alone must not dirty the draft');
  assert.equal(await picker.inputValue(),original.modelId);
  assert.equal(calls.length,before+2,'failed and successful checks must each use one call');
  assert.deepEqual(calls.at(-1).body.messages,[{role:'user',content:'Reply with only OK.'}]);
  assert.equal(calls.at(-1).body.tools,undefined);
  assert.equal((await settings()).gateways.find(g => g.id === target.id).lastError,undefined);
  await page.keyboard.press('Escape');
  await dialog().waitFor({state:'hidden'});
  console.log('PASS 11.14 Failed model, explicit recovery from a cached list and live clearing of stale errors without dirtying the form');
}

async function checkModeFonts() {
  const before = calls.length;
  await open();
  await desktop('startup').selectOption('last');
  await id('settings-locale-select').selectOption('zh-CN');
  await pageTab('desktop');
  await id('settings-theme').selectOption('system');
  await desktop('splitPalette').check();
  await id('edit-light').click();
  await desktop('chatFontSize').selectOption('16');
  await desktop('codeSize').selectOption('13');
  await desktop('contentFont').selectOption('serif');
  await id('edit-dark').click();
  assert.equal(await desktop('chatFontSize').inputValue(),'14');
  await desktop('interfaceFont').selectOption('mono');
  await desktop('interfaceWeight').selectOption('bold');
  await desktop('interfaceSize').selectOption('17');
  await desktop('contentFont').selectOption('sans');
  await desktop('chatFontSize').selectOption('19');
  await desktop('codeFont').selectOption('cascadia');
  await desktop('codeSize').selectOption('20');
  await id('color-preset').selectOption('sea');
  assert.equal(await id('font-preview').evaluate(el => getComputedStyle(el).fontSize),'19px');
  await save();
  const fonts = (await settings()).desktop;
  assert.equal(fonts.chatFontSize,14,'shared font must stay unchanged');
  assert.equal(fonts.lightFonts.chatFontSize,16);
  assert.equal(fonts.darkFonts.chatFontSize,19);
  const verify = async dark => {
    const scheme = dark ? 'dark' : 'light';
    await page.emulateMedia({colorScheme:scheme});
    await page.waitForFunction(({scheme,px}) => document.documentElement.dataset.theme === scheme &&
      getComputedStyle(document.querySelector('[data-testid=message-composer]')).fontSize === px,
    {scheme,px:dark?'19px':'16px'});
    const actual = await input().evaluate(el => {
      const app = getComputedStyle(el.closest('.omni-workbench'));
      return [app.fontWeight,app.fontSize,app.fontFamily,getComputedStyle(el).fontFamily,
        app.getPropertyValue('--code-font'),app.getPropertyValue('--code-size')];
    });
    assert.deepEqual(actual.slice(0,2),dark?['600','17px']:['400','14px']);
    assert.match(actual[2],dark?/monospace/:/system-ui/);
    assert.match(actual[3],dark?/Inter/:/Georgia/);
    assert.match(actual[4],dark?/Cascadia/:/monospace/);
    assert.equal(actual[5],dark?'20px':'13px');
  };
  await reload();
  await verify(false);
  await verify(true);
  await open('desktop');
  assert.equal(await id('edit-dark').getAttribute('aria-pressed'),'true');
  await layout('31-split-fonts');
  await desktop('splitPalette').uncheck();
  assert.equal(await desktop('chatFontSize').inputValue(),'14');
  await save();
  assert.equal(await input().evaluate(el => getComputedStyle(el).fontSize),'14px');
  await open('desktop');
  await desktop('splitPalette').check();
  assert.equal(await desktop('chatFontSize').inputValue(),'19');
  await save();
  await verify(true);
  await verify(false);
  assert.equal(calls.length,before,'changing appearance must not send any model requests');
  console.log('PASS 11.15 Independent light and dark fonts, system switching, shared fallback, persisted overrides and layout');
}

async function projectAndChat() {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath(), headless:true,
    args:['--disable-dev-shm-usage'] });
  page = await browser.newPage({viewport:large, colorScheme:'light', acceptDownloads:true});
  page.setDefaultTimeout(12000);
  page.on('pageerror',err => errors.push(err.message));
  page.on('request',r => { if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== base) remote.push(new URL(r.url()).origin); });
  await page.goto(base + '/?token=' + encodeURIComponent(daemon.token),{ waitUntil:'networkidle' });
  await input().waitFor();
  assert.equal(await id('home-suggestions').count(),0);
  fs.writeFileSync(path.join(workspaceDir,'README.md'),'not sent');
  fs.writeFileSync(path.join(workspaceDir,'package.json'),'{}');
  // A slow storage query must not make an unrelated keyboard destination unfocusable.
  const disk = Promise.withResolvers();
  const delayedStorage = async route => { await disk.promise; await route.continue(); };
  await page.route('**/api/desktop/storage', delayedStorage);
  const windows = process.platform === 'win32';
  const shell = windows ? 'cmd' : 'sh';
  try {
    await open('configuration');
    const finder = id('settings-search');
    await finder.fill('集成终端 Shell');
    await finder.press('Enter');
    await page.waitForFunction(() => document.activeElement?.matches('[data-desktop=terminalShell]'));
    await desktop('terminalShell').selectOption(shell);
  } finally {
    disk.resolve();
    await page.unroute('**/api/desktop/storage', delayedStorage);
  }
  assert.equal(await id('launch-at-login').count(),0,'Login items belong only to the real desktop');
  assert.equal(await id('allow-plugins').isChecked(),true);
  await id('allow-plugins').uncheck();
  await desktop('homeSuggestions').check();
  assert.equal(await pref('persistent').isChecked(), false);
  await pref('persistent').check();
  await pref('speed').selectOption('fast');
  assert.equal(await dialog().locator('form').evaluate(f => f.checkValidity()),false);
  await dialog().locator('[data-fast-price="0"]').fill('2');
  await dialog().locator('[data-fast-price="1"]').fill('3');
  await pageTab('configuration');
  await id('check-workspace-tools').click();
  await id('workspace-tool-results').waitFor();
  assert.ok((await id('workspace-tool-results').innerText()).includes(process.versions.node));
  await pref('reasoningSummary').selectOption('auto');
  await id('configure-permissions').click();
  await dialog().locator('[data-default-permission]').waitFor();
  await pageTab('configuration');
  await id('configure-search').click();
  await id('settings-web-search-mode').waitFor();
  await pageTab('configuration');
  await id('allow-web-search').uncheck();
  await pageTab('conversation');
  await id('allow-local-search').uncheck();
  await save();
  assert.equal((await settings()).desktop.terminalShell,shell);
  const { pty } = await api('/api/pty/sessions',{ sessionId:'default-session' },201);
  try {
    assert.equal(pty.processAlive,true);
    assert.equal(pty.shell, windows ? 'cmd.exe' : '/bin/sh');
  } finally {
    await api('/api/pty/sessions/' + pty.ptyId + '/close',{});
  }
  console.log('PASS 11.11 Shell search without storage response, saved preference and new terminal', pty.shell);
  assert.equal((await daemon.extensionManager.runCommand('sample')).found,false);
  assert.deepEqual((await api('/api/extensions')).extensions,[]);
  await api('/api/extensions/reload',{},403);
  await api('/api/sessions/default-session/send',{content:'/reload'},403);
  assert.deepEqual(await daemon.extensionManager.reload(),[]);
  await api('/api/research/search',{query:'unavailable'},403);
  assert.equal(daemon.geneCatalog.isEnabled('local_rag'),false);
  await id('home-suggestions').getByText(/README/).click();
  assert.equal(await input().inputValue(),'根据 README 整理项目启动步骤');
  assert.equal(calls.length,0);
  await input().clear();
  assert.equal(await id('new-chat').getAttribute('title'), 'Ctrl+N');
  await layout('01-workspace');
  await page.keyboard.press('Control+Alt+f');
  await page.waitForFunction(() => document.activeElement?.matches('.chat-sidebar input'));
  await page.keyboard.press('Control+Shift+n');
  await id('temporary-chat').waitFor();
  await id('temporary-close').click();
  await page.keyboard.press('Control+Alt+p');
  await id('project-name').waitFor();
  await page.keyboard.press('Escape');
  await id('project-name').waitFor({state:'detached'});
  assert.equal(calls.length,0);
  for (const width of [600,960,1120,1280,1440]) {
    await page.setViewportSize({width, height:760});
    const sidebar = page.locator('.chat-sidebar:visible');
    await sidebar.waitFor({state:width >= 1120 ? 'visible' : 'hidden'});
    await id('toggle-sidebar').click();
    await sidebar.waitFor({state:width >= 1120 ? 'hidden' : 'visible'});
    await id('toggle-sidebar').click();
    await sidebar.waitFor({state:width >= 1120 ? 'visible' : 'hidden'});
  }
  await id('new-project').filter({visible:true}).click();
  await id('project-name').fill('读书笔记');
  await id('project-instructions').fill('请按章节顺序组织读书笔记。');
  await layout('02-project');
  await page.locator('.project-dialog button[type=submit]').click();
  await page.locator('.project-dialog').waitFor({state:'hidden'});
  const project = daemon.db.listSpaces().find(x => x.name === '读书笔记');
  assert.ok(project?.workspace_path);
  assert.equal(path.dirname(project.workspace_path),path.join(fs.realpathSync(dataDir),'projects'));
  assert.ok(fs.statSync(project.workspace_path).isDirectory());
  assert.equal(project.memory_bank_md,'');
  const sid = daemon.db.listSessions(project.id)[0].id;
  const row = id => page.locator('[data-chat-id="' + id + '"]:visible');
  await wait(async () => await row(sid).getAttribute('aria-current') === 'true', 'active new chat');
  await id('session-effort').selectOption('high');
  await wait(() => daemon.db.getSession(sid).reasoning_effort === 'high','save effort');
  const first = await send(sid,'请给我一份阅读清单和计划');
  assert.equal(first.path,'/v1/chat/completions');
  assert.equal(first.body.service_tier,'fast');
  assert.equal(await id('requested-speed').textContent(),'快速');
  const tierRate = await daemon.roleRequestService.executeRoleRequest({role:'chat',sessionId:sid,gatewayId:'local',modelId:model,stream:false,
    messages:[{role:'user',content:'fast rate'}]});
  assert.equal(tierRate.actualMicroUsd,150);
  assert.ok(tierRate.reservedMicroUsd >= 150);
  assert.match(tierRate.pricingVersion,/-fast$/);
  assert.equal(first.body.reasoning_effort,'high');
  assert.equal(daemon.db.getSession(sid).title,'请给我一份阅读清单和计划');
  assert.match(JSON.stringify(first.body.messages),/按章节顺序/);
  await checkDeviceSettings(project.workspace_path);
  await id('session-model').selectOption('agent/' + astra);
  await wait(() => daemon.db.getSession(sid).model_id === 'agent/' + astra,'save model');
  assert.equal(daemon.db.getSession(sid).reasoning_effort,null);
  await id('session-effort').selectOption('max');
  await wait(() => daemon.db.getSession(sid).reasoning_effort === 'max','save maximum');
  await reload();
  assert.equal(await id('session-effort').inputValue(),'max');
  const second = await send(sid,'请整理第一章');
  assert.equal(second.path,'/v1/responses');
  assert.equal(second.body.reasoning.effort,'max');
  assert.equal(second.body.reasoning.experimental,undefined,'Per-chat fixed effort overrides Persistent mode.');
  assert.equal(await id('session-effort').locator('option[value=none]').count(),0);
  assert.equal(second.body.reasoning.summary,'auto');
  assert.equal(second.body.service_tier,undefined,'Fast must not transfer to another model or provider');
  assert.equal(await id('requested-speed').count(),0);
  await open();
  await pref('speed').selectOption('default');
  await save();
  assert.equal(first.body.reasoning,undefined);
  for (const stream of [false, true]) {
    const deltas = [];
    const result = await daemon.roleRequestService.executeRoleRequest({ role:'chat',sessionId:sid,gatewayId:'agent', modelId:astra, stream,
      messages:[{ role:'user',content:'summary' }], onDelta:delta => { if (delta.reasoning) deltas.push(delta.reasoning); } });
    assert.equal(calls.at(-1).body.service_tier,'default');
    assert.deepEqual(deltas,['概括阅读目标']);
    assert.equal(result.response.reasoningContent,'概括阅读目标');
    assert.doesNotMatch(result.response.content,/概括阅读目标/);
  }
  await put('/api/settings',{desktop:{ showThinking:false }});
  await daemon.roleRequestService.executeRoleRequest({role:'chat',sessionId:sid,gatewayId:'agent',modelId:astra,stream:false,
    messages:[{role:'user',content:'summary off'}]});
  assert.equal(calls.at(-1).body.reasoning?.summary,undefined);
  await put('/api/settings',{desktop:{ showThinking:true }});
  assert.equal(second.body.model,astra);
  assert.equal(second.body.store,false);
  await page.locator('[data-testid=code-block]').first().waitFor();
  await layout('03-chat');
  await id('session-model').selectOption('custom-text');
  await id('session-effort').waitFor({state:'detached'});
  assert.equal((await send(sid,'请给一个例子')).body.reasoning_effort,undefined);
  await id('session-model').selectOption('');
  await id('session-effort').waitFor();
  await wait(() => !daemon.db.getSession(sid).model_id,'clear model');
  await input().fill('本地项目的未发送草稿');
  await id('independent-chat').filter({visible:true}).click();
  await wait(() => daemon.db.listSessions().some(c => c.space_id.startsWith('loose-')),'independent chat');
  const independent = daemon.db.listSessions().find(c => c.space_id.startsWith('loose-'));
  assert.notEqual(independent.space_id,'default-space');
  assert.equal(daemon.db.getSpace(independent.space_id).workspace_path,fs.realpathSync(workspaceDir));
  await wait(async () => await input().inputValue() === '', 'independent draft is clear');
  const otherReply = await send(independent.id,'单独的问题');
  assert.equal(otherReply.body.reasoning_effort,'medium');
  assert.doesNotMatch(JSON.stringify(otherReply.body),/按章节顺序|未发送草稿/);
  await checkPersistent(independent.id);
  const search = page.locator('.chat-sidebar:visible input[placeholder="搜索会话"]');
  await search.fill('请给一个例子');
  await search.press('Enter');
  await row(sid).waitFor();
  assert.equal(await row(independent.id).count(),0);
  await search.fill('');
  await row(sid).locator('button').first().click();
  await wait(async () => (await input().inputValue()) === '本地项目的未发送草稿','saved draft restored');
  await input().fill('');
  await row(sid).hover();
  await row(sid).getByTestId('pin-chat').click();
  await wait(() => !!daemon.db.getSession(sid).pinned_at,'pinned');
  await row(independent.id).hover();
  await row(independent.id).getByTestId('archive-chat').click();
  await row(independent.id).waitFor({state:'detached'});
  console.log('PASS 11.2 Project directory, first chat, isolated drafts and project guidance, full-text search, pin and archive');
  console.log('PASS 11.3 Real wire requests: Chat Completions high, Responses max, reload, unsupported model omits effort');

  const count = calls.length;
  await open('archived');
  await dialog().locator('.setting-row').filter({hasText:'单独的问题'}).getByTestId('restore-chat').click();
  await wait(() => !daemon.db.getSession(independent.id).archived_at,'unarchive');
  await pageTab('data');
  const downloading = page.waitForEvent('download');
  await id('export-chat').click();
  const file = await downloading;
  const downloaded = JSON.parse(fs.readFileSync(await file.path(),'utf8'));
  assert.equal(downloaded.messages.length,6);
  assert.ok(downloaded.messages.every(m => Object.keys(m).join() === 'role,content' && ['user','assistant'].includes(m.role)));
  assert.doesNotMatch(JSON.stringify(downloaded),/按章节顺序|未发送草稿/);
  await pageTab('import');
  const importPreview = { title:'历史笔记', current_node:'b', mapping:{
    hidden:{ message:{author:{role:'system'},content:{content_type:'text',parts:['SKIP_SYSTEM']}} },
    a:{ parent:'hidden', message:{author:{role:'user'},content:{content_type:'text',parts:['示例提问']}} },
    b:{ parent:'a', message:{author:{role:'assistant'},content:{content_type:'text',parts:['示例回答']}} },
    c:{ parent:'a', message:{author:{role:'tool'},content:{content_type:'text',parts:['SKIP_TOOL']}} },
  }};
  await id('import-file').setInputFiles({name:'conversations.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([importPreview]))});
  await id('import-confirm').waitFor();
  assert.equal(await id('import-chat').isDisabled(),true);
  await id('import-confirm').check();
  await id('import-chat').click();
  await dialog().getByRole('status').waitFor();
  const imported = daemon.db.listSessions(project.id).find(s => s.title === '历史笔记');
  assert.equal(imported.permission_mode,'readonly');
  const mirrored = fs.readFileSync(path.join(dataDir,'sessions',imported.id + '.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(mirrored.map(m => m.content),['示例提问','示例回答']);
  assert.deepEqual(daemon.sessionTree.getAncestryChain(imported.id).map(m => m.content),['示例提问','示例回答']);
  assert.equal(calls.length,count);
  console.log('PASS 11.4 Text JSON export, branch-only confirmed import, no model call, no tools or system prompts');
  await pageTab('safety');
  await desktop('localName').fill('读者');
  await dialog().getByRole('button',{name:'浏览',exact:true}).click();
  await dialog().locator('.folder-options').getByText('notes',{exact:true}).click();
  await dialog().locator('.folder-list').getByText('选择此文件夹').click();
  await desktop('plainText').check();
  await desktop('predictions').check();
  await desktop('contextMeter').uncheck();
  await dialog().locator('[data-level=low]').click();
  await pageTab('conversation');
  if (!(await pref('emoji').isVisible().catch(() => false))) {
    await dialog().locator('summary', { hasText: /风格微调|Tone details/ }).click();
  }
  await pref('emoji').selectOption('less');
  await pref('warmth').selectOption('more');
  await pref('visualAnswers').selectOption('more');
  await pref('verbosity').selectOption('more');
  await pref('plannerEffort').selectOption('low');
  await pref('executorEffort').selectOption('high');
  await pageTab('desktop');
  await desktop('interfaceSize').selectOption('16');
  await desktop('codeSize').selectOption('17');
  await desktop('interfaceWeight').selectOption('medium');
  await desktop('contentFont').selectOption('serif');
  await desktop('motion').selectOption('reduce');
  await desktop('smartPunctuation').check();
  await desktop('spellcheck').check();
  await desktop('pointerCursor').uncheck();
  await desktop('translucentSidebar').check();
  await desktop('diffMarkers').uncheck();
  await id('color-preset').selectOption('paper');
  await pageTab('notifications');
  await desktop('notifyCompletion').check();
  await desktop('completionWhen').selectOption('unfocused');
  await desktop('notifyQuestion').check();
  await desktop('alertSound').selectOption('chime');
  await id('sound-preview').click();
  await dialog().getByRole('status').filter({hasText:'已播放提示音'}).waitFor();
  await pageTab('shortcuts');
  await id('shortcut-search').fill('新建项目');
  await dialog().locator('[data-shortcut=newProject]').selectOption('Alt+4');
  await id('shortcut-search').fill('Alt+4');
  assert.equal(await dialog().locator('[data-shortcut]').count(),1);
  await id('shortcut-search').clear();
  await dialog().locator('[data-shortcut=independent]').selectOption('Alt+5');
  await dialog().locator('[data-shortcut=send]').selectOption('Ctrl+Alt+E');
  assert.equal(await dialog().locator('[data-shortcut=queue] option[value="Ctrl+Alt+E"]').isDisabled(),true);
  await save();
  await reload();
  assert.equal((await settings()).desktop.localName,'读者');
  assert.equal(await id('session-effort').locator('option[value=low]').count(),0);
  assert.equal(await id('context-usage').count(),0);
  assert.equal(await input().evaluate(t => t.spellcheck),true);
  assert.equal(await page.locator('.omni-workbench').evaluate(t => getComputedStyle(t).fontSize),'16px');
  assert.equal(await page.locator('.chat-sidebar:visible').evaluate(t => getComputedStyle(t).fontWeight),'500');
  assert.equal(await page.locator('[data-testid=code-block] pre').first().evaluate(t => getComputedStyle(t).fontSize),'17px');
  assert.match(await input().evaluate(t => getComputedStyle(t).fontFamily),/Georgia/);
  assert.equal(await id('open-settings').evaluate(t => getComputedStyle(t).cursor),'default');
  assert.equal(await input().evaluate(t => getComputedStyle(t).getPropertyValue('--bg-canvas').trim()),'#faf8f3');
  await input().pressSequentially('Test...');
  assert.equal(await input().inputValue(),'Test…');
  await input().fill('请给我');
  await id('prediction').waitFor();
  await input().press('Tab');
  assert.equal(await input().inputValue(),'请给我一份阅读清单和计划');
  await input().clear();
  assert.equal(calls.length,count);
  const style = await send(sid,'**纯文字**');
  assert.match(JSON.stringify(style.body.messages),/Avoid emoji/);
  assert.match(JSON.stringify(style.body.messages),/warm, friendly/);
  assert.match(JSON.stringify(style.body.messages),/detailed answer/);
  assert.match(JSON.stringify(style.body.messages),/tables or diagrams/);
  await page.locator('.plain-message').filter({hasText:'**纯文字**'}).first().waitFor();
  assert.equal(await id('task-alert').count(),0);
  for (const [role,level] of [['planner','low'],['executor','high']]) {
    await daemon.roleRequestService.executeRoleRequest({ role, gatewayId:'local', modelId:model, stream:false,
      messages:[{ role:'user', content:'verify role' }] });
    assert.equal(calls.at(-1).body.reasoning_effort,level);
  }
  await input().fill('快捷键发送测试');
  const preSend = calls.length;
  await input().press('Control+Alt+e');
  await wait(() => calls.length === preSend+1 && !daemon.agentLoop.isRunning(sid),'send by custom shortcut');
  assert.equal(calls.at(-1).body.messages.at(-1).content,'快捷键发送测试');
  await page.keyboard.press('Alt+4');
  await id('project-name').waitFor();
  await page.keyboard.press('Escape');
  await id('project-name').waitFor({state:'detached'});
  await page.keyboard.press('Alt+5');
  await wait(() => daemon.db.listSpaces().some(space => space.workspace_path === fs.realpathSync(other)),'standalone folder');
  await wait(async () => (await input().inputValue()) === '', 'new standalone draft');
  console.log('PASS 11.5 Settings applied to actual text, editor, palettes, code, shortcuts, standalone path, styles and agent requests');
  await open();
  await layout('04-general-custom',[600,1440]);
  await pageTab('desktop');
  await id('desktop-reset').click();
  await pageTab('safety');
  await desktop('homeSuggestions').uncheck();
  await pref('speed').selectOption('auto');
  await desktop('plainText').uncheck();
  await desktop('contextMeter').check();
  await save();
  await reload();
  await open();
  await pageTab('extensions');
  await id('manage-extensions').click();
  await dialog().waitFor({state:'hidden'});
  await id('automation-tab-extensions').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid=automation-tab-extensions]')?.className.includes('accent-soft'));
  await page.keyboard.press('Escape');
  await id('automation-tab-extensions').waitFor({state:'detached'});
  await open();
  await checkSearch('zh');
  const sections = ['safety','desktop','notifications','voice','configuration','conversation','shortcuts',
    'import','archived','storage','data','memory','extensions','skills','computer','browser','hooks',
    'providers','routing','capabilities','integrations','review','diff','worktrees','diagnostics','about'];
  for (const [index,name] of sections.entries()) {
    await pageTab(name);
    await dialog().locator('[data-settings-panel]').first().waitFor();
    assert.ok(await dialog().locator('h2').first().textContent());
    if (name === 'about') assert.equal(await id('app-version').textContent(),JSON.parse(fs.readFileSync('package.json','utf8')).version);
    await layout(String(index + 5).padStart(2,'0') + '-' + name, [600,960,1440]);
  }
  await pageTab('safety');
  await id('settings-locale-select').selectOption('en');
  await desktop('startup').selectOption('projects');
  await save();
  await reload();
  await page.locator('.project-picker').waitFor();
  await page.keyboard.press('Escape');
  await open();
  await checkSearch('en');
  for (const name of sections) {
    await pageTab(name);
    await layout('en-' + name,[600,1440]);
  }
  await pageTab('safety');
  await desktop('startup').selectOption('new');
  await save();
  const num = daemon.db.listSessions().length;
  const existing = new Set(daemon.db.listSessions().map(item => item.id));
  await reload();
  await wait(() => daemon.db.listSessions().length === num + 1,'startup new chat');
  const created = daemon.db.listSessions().find(item => !existing.has(item.id));
  await page.locator('.chat-sidebar [aria-current=true][data-chat-id="' + created.id + '"]').first().waitFor();
  assert.deepEqual(remote,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS 11.6 All',sections.length,'sections, English and Chinese, 600–1440, startup picker and new chat, no external traffic');
  return sid;
}

try {
  await new Promise(resolve => localServer.listen(0,'127.0.0.1',resolve));
  fs.mkdirSync(path.join(dataDir,'extensions'),{recursive:true});
  fs.writeFileSync(path.join(dataDir,'extensions','fixture.mjs'),
    "export function activate(api) { api.registerCommand('sample', () => 'active'); }");
  await start();
  assert.equal((await daemon.extensionManager.runCommand('sample')).output,'active');
  await backend();
  const sid = await projectAndChat();
  await checkChoiceSave();
  await checkChangedCatalog();
  await checkProviderRecovery();
  await checkModeFonts();
  assert.deepEqual(remote,[]);
  assert.deepEqual(errors,[]);
  await browser.close();
  browser = undefined;
  await daemon.stop();
  await start();
  assert.deepEqual((await api('/api/extensions')).extensions,[]);
  assert.equal((await daemon.extensionManager.runCommand('sample')).found,false);
  await api('/api/genes/ts_extensions',{enabled:true},200,'PATCH');
  assert.equal((await daemon.extensionManager.runCommand('sample')).found,false);
  await api('/api/extensions/reload',{sessionId:sid});
  assert.equal((await daemon.extensionManager.runCommand('sample')).output,'active');
  console.log('PASS 11.9 Plugin switch, immediate unregister, disabled reload paths and restart, explicit reload');
  const chat = daemon.db.getSession(sid);
  assert.ok(chat.pinned_at);
  assert.equal(daemon.db.getSpace(chat.space_id).project_instructions,'请按章节顺序组织读书笔记。');
  assert.equal((await settings()).conversation.executorEffort,'high');
  assert.equal((await settings()).desktop.darkFonts.codeFont,'cascadia');
  assert.equal((await settings()).desktop.lightFonts.contentFont,'serif');
  console.log('PASS 11.7 Daemon restart retains project instructions, pinned chats and preferences');
  console.log('Wave 11 verified');
} catch (err) {
  if (page && !page.isClosed()) await snapshot('error').catch(() => {});
  console.error('Wave 11 failed', String(err.stack ?? err).replaceAll(token,'[test]').replaceAll(daemon?.token ?? 'n/a','[local]'));
  console.error('Browser errors',errors.slice(0,3));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await daemon?.stop();
  localServer.closeAllConnections(); localServer.close();
  await fs.promises.rm(root,{recursive:true,force:true,maxRetries:5});
}
