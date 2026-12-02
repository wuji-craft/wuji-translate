const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('typescript');
require('vue');
const root = path.resolve(__dirname, '..');
const modules = new Map();
const storage = new Map();
let replies = [], requests = [];
class ModelRequestError extends Error { constructor(code) { super(code); this.code = code; } }
const ports = [];
const event = () => { const listeners = []; return { addListener(fn) { listeners.push(fn); }, fire(value) { listeners.forEach(fn => fn(value)); } }; };
const browser = { runtime: { connect() {
  const p = { onMessage: event(), onDisconnect: event(), postMessage(m) { p.request = m; }, disconnect() { p.closed = true; p.onDisconnect.fire(); } };
  ports.push(p); return p;
} } };
function load(filename) {
  const file = path.resolve(root, filename);
  if (file.endsWith('model-client.ts')) return { ModelRequestError, resolveModel: async () => ({ config: { model: 'test' }, jsonOutput: true, apiKey: '' }), requestPageBatchModel: async (...args) => { requests.push(JSON.parse(args[2][1].content)); return replies.shift(); } };
  if (file.endsWith('page-translation-cache.ts')) return { createPageTranslationCache: () => ({ getMany: async keys => new Map(keys.filter(k => storage.has(k)).map(k => [k, storage.get(k)])), putMany: async entries => entries.forEach((v, k) => storage.set(k, v)) }) };
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} }; modules.set(file, module);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', source)(name => {
    if (name === 'wxt/browser') return { browser };
    if (name.endsWith('.vue')) return { default: {} };
    if (name.endsWith('?inline')) return { default: '' };
    if (name.startsWith('@/')) {
      const target = path.resolve(root, name.slice(2));
      return load(fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts'));
    }
    if (name.startsWith('.')) {
      const target = path.resolve(path.dirname(file), name);
      return load(fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts'));
    }
    return require(name);
  }, module, module.exports);
  return module.exports;
}
(async () => {
  const { parseJson3, parseBilibili } = load('features/subtitles/parsers.ts');
  const { normalizeCues, splitSubtitles } = load('features/subtitles/normalizer.ts');
  const { createTimeline } = load('features/subtitles/timeline.ts');
  const { isSubtitleRequest } = load('shared/subtitles.ts');
  const { subtitleTokens } = load('shared/subtitle-prompt.ts');
  const parsed = parseJson3({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hello' }] }, { tStartMs: 900, dDurationMs: 1000, aAppend: 1, segs: [{ utf8: ' world' }] }] });
  const replace=parseJson3({events:[{wWinId:1,tStartMs:0,dDurationMs:6000,segs:[{utf8:'Previous sentence.'}]},{wWinId:1,tStartMs:2000,dDurationMs:2000,segs:[{utf8:'Current sentence.'}]}]});
  assert.equal(replace[0].endMs,2000);
  assert.deepEqual(createTimeline(normalizeCues(replace,true))(2500).map(c=>c.text),['Current sentence.']);
  const replacementFragment=parseJson3({events:[{wWinId:1,tStartMs:0,dDurationMs:6000,segs:[{utf8:'Hold the middle mouse button'}]},{wWinId:1,tStartMs:2000,dDurationMs:2000,segs:[{utf8:'Drag to orbit'}]}]});
  assert.deepEqual(createTimeline(normalizeCues(replacementFragment,true))(2500).map(c=>c.text),['Drag to orbit']);
  const append=parseJson3({events:[{wWinId:1,tStartMs:0,dDurationMs:6000,segs:[{utf8:'Previous sentence.'}]},{wWinId:1,aAppend:1,tStartMs:2000,dDurationMs:2000,segs:[{utf8:'Current sentence.'}]}]});
  assert.equal(append.length,2);assert.equal(append[0].endMs,2000);
  const clear=parseJson3({events:[{wWinId:1,tStartMs:0,dDurationMs:10000,segs:[{utf8:'Done.'}]},{wWinId:1,tStartMs:2000,segs:[{utf8:'\\n'}]}]});
  assert.equal(clear[0].endMs,2000);
  const overlapNoPunctuation=normalizeCues([{id:'a',windowId:1,startMs:0,endMs:6000,text:'Hold the middle mouse button'},{id:'b',windowId:1,startMs:2000,endMs:4000,text:'Drag to orbit'}],true);
  assert.deepEqual(createTimeline(overlapNoPunctuation)(2500).map(c=>c.text),['Drag to orbit']);
  assert.deepEqual(createTimeline(overlapNoPunctuation)(1500).map(c=>c.text),['Hold the middle mouse button']);
  const concurrent=normalizeCues([{id:'a',windowId:1,startMs:0,endMs:5000,text:'Speaker A.'},{id:'b',windowId:2,startMs:2000,endMs:4000,text:'Speaker B.'}],true);
  assert.equal(createTimeline(concurrent)(2500).length,2);
  assert.equal(parsed[0].text, 'Hello world'); assert.equal(parsed[0].endMs, 1900);
  assert.equal(parseBilibili({ body: [{ from: 1.5, to: 2.1, content: 'A' }] })[0].startMs, 1500);
  const cue = (id, startMs, endMs, text = 'Yes') => ({ id: String(id), startMs, endMs, text });
  const normalized = normalizeCues([cue(0, 0, 1000), cue(1, 0, 1000), cue(2, 1100, 2000), cue(3, NaN, 2000)]);
  assert.equal(normalized.length, 2);
  const merged=normalizeCues([cue(0,0,1000,'Hello'),cue(1,1100,2000,'world.')],true);
  assert.equal(merged.length,1);assert.equal(merged[0].text,'Hello world.');assert.deepEqual(merged[0].originalIds,['0','1']);
  assert.equal(normalizeCues([cue(0,0,1000,'Yes'),cue(1,1000,2000,'Yes')],true).length,2);
  const {rememberSource,recalledSource}=load('features/subtitles/source-cache.ts');
  rememberSource('video',{trackKey:'asr',automatic:true});rememberSource('video',{trackKey:'manual',automatic:false});
  assert.equal(recalledSource('video').trackKey,'manual');
  const timeline = createTimeline([cue(0, 0, 10000), cue(1, 1000, 2000), cue(2, 3000, 4000)]);
  assert.deepEqual(timeline(3500).map(c => c.id), ['0', '2']); assert.equal(timeline(10000).length, 0);
  const base = { type: 'translate', requestId: 'test', revision: 1, meta: { platform: 'youtube', videoKey: 'video-a', title: '', channel: '' }, source: { trackKey: 'en:manual', language: 'en' }, target: 'zh-CN', items: normalized };
  assert.ok(isSubtitleRequest(base)); assert.equal(isSubtitleRequest({ ...base, items: [normalized[0], normalized[0]] }), false);
  assert.equal(splitSubtitles(base, true).length, 1);
  const chunks = splitSubtitles({ ...base, items: Array.from({ length: 150 }, (_, i) => cue(i, i * 1000, (i + 1) * 1000, 'This is a caption sentence.')) }, true);
  assert.ok(chunks.length > 1); assert.ok(chunks.every(items => items.length <= 35 && subtitleTokens({ ...base, items }) <= 3500));
  const { translateSubtitles } = load('services/translation/subtitle-engine.ts');
  replies = [{ text: '{"items":[{"id":"3:0","translation":"是"}]}', refused: false }, { text: '{"items":[{"id":"3:1","translation":"对"}]}', refused: false }];
  const result = await translateSubtitles(base, 'https://youtube.com/', 'g', async () => [], new AbortController().signal);
  assert.equal(result.items.length, 2); assert.equal(requests.length, 2); assert.equal(requests[1].items.length, 1);
  const cached = await translateSubtitles(base, 'https://youtube.com/', 'g', async () => [], new AbortController().signal);
  assert.equal(cached.cached, 2); assert.equal(requests.length, 2);
  replies = [{ text: '{"items":[{"id":"3:0","translation":"同意"},{"id":"3:1","translation":"赞同"}]}', refused: false }];
  await translateSubtitles({ ...base, meta: { ...base.meta, videoKey: 'video-b' } }, 'https://youtube.com/', 'g', async () => [], new AbortController().signal);
  assert.equal(requests.length, 3);
  global.document = new EventTarget(); document.hidden = false;
  const { createSubtitleScheduler } = load('features/subtitles/scheduler.ts');
  const video = new EventTarget(); Object.assign(video, { currentTime: 0, paused: false, playbackRate: 1 });
  const accepted = [], errors = [];
  const scheduler = createSubtitleScheduler(video, base, [[cue(0, 0, 60000)], [cue(1, 60000, 120000)]], items => accepted.push(...items), error => errors.push(error));
  assert.equal(ports.length, 1); const old = ports[0];
  video.currentTime = 65; video.dispatchEvent(new Event('seeked'));
  assert.ok(old.closed); assert.equal(ports.length, 2);
  old.onMessage.fire({ type: 'completed', requestId: old.request.requestId, revision: 1, result: { items: [{ id: '0', translation: 'stale' }], cached: 0, missingIds: [] } });
  assert.equal(accepted.length, 0); assert.equal(errors.length, 0);
  scheduler.stop(); assert.ok(ports[1].closed);
  const large=Array.from({length:35},(_,i)=>cue(i,i*1000,(i+1)*1000));video.currentTime=0;
  const urgent=createSubtitleScheduler(video,base,[large,[cue(99,40000,45000)]],()=>{},()=>{});
  assert.equal(ports.at(-1).request.items.length,8);urgent.stop();
  console.log('Subtitle checks passed: parsing, timing, budget, validation, cache isolation, missing-item retry, seek cancellation and stale responses.');
})().catch(error => { console.error(error); process.exitCode = 1; });

async function checkNativeCaptionAcquisition() {
  const messages = [], listeners = [];
  let loadedAt = Infinity, selected = 0, clicks = 0;
  const player = {
    getVideoData: () => ({ video_id: 'async-video' }),
    loadModule() { loadedAt = Date.now(); },
    getOption(module, option) { return option === 'tracklist' && Date.now() - loadedAt > 300 ? [{ languageCode: 'en', vssId: '.en', kind: 'asr' }] : undefined; },
    setOption(module, option) {
      if (option !== 'track') return;
      selected++;
      window.fetch('https://www.youtube.com/api/timedtext?v=async-video&lang=en&kind=asr');
    },
  };
  global.location = { origin: 'https://www.youtube.com', hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=async-video' };
  global.window = {
    fetch: async () => ({ status: 200, clone: () => ({ text: async () => '{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"Hello"}]}]}' }) }),
    postMessage: message => {messages.push(message);if(message.type==='source')listeners.forEach(fn=>fn({source:window,origin:location.origin,data:{protocol:'wuji:subtitles:v1',type:'source-result',videoKey:message.videoKey,trackKey:message.trackKey,attemptId:message.attemptId,valid:true}}));},
    addEventListener: (name, fn) => listeners.push(fn),
  };
  global.document = { querySelector: selector => selector === '#movie_player' ? player : { getAttribute: () => 'false', click() { clicks++; } }, querySelectorAll: s => s.includes('#movie_player') ? [player] : [] };
  global.XMLHttpRequest = class { open() {} send() {} };
  global.defineContentScript = config => config.main();
  load('entrypoints/video-subtitle-hook.content.ts');
  const acquire = { source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', type: 'acquire', videoKey: 'async-video' } };
  listeners.forEach(fn => fn(acquire)); listeners.forEach(fn => fn(acquire));
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.equal(selected, 1); assert.equal(clicks, 0);
  assert.ok(messages.some(m => m.type === 'source' && m.videoKey === 'async-video'));
  console.log('Native caption acquisition passed: asynchronous module, automatic selection, response capture and single flight.');
}
// 与上面的调度检查顺序执行
setTimeout(() => checkNativeCaptionAcquisition().catch(error => { console.error(error); process.exitCode = 1; }), 10);

async function checkCatalogAndBroker() {
  const { captionTracks, findCaptionMetadata }=load('features/subtitles/platform-metadata.ts');
  assert.equal(captionTracks({subtitle:{subtitles:[{id:12,lan:'zh-Hant',subtitle_url:'https://i0.hdslb.com/bfs/subtitle/a.json'}]}})[0].language,'zh-Hant');
  assert.equal(captionTracks({asset:{captions:[{id:7,locale_id:'en_US',url:'https://cdn.udemycdn.com/a.vtt'}]}})[0].id,'7');
  assert.equal(captionTracks({subtitleUrls:{en:'https://coursera.org/a.vtt'}})[0].language,'en');
  const x=findCaptionMetadata({rest_id:'123',legacy:{extended_entities:{media:[{id_str:'456',video_info:{variants:[{content_type:'text/vtt',url:'https://video.twimg.com/a.vtt'}]}}]}}});
  assert.ok(x.some(t=>t.owner==='tweet:123:0'));
  const {parseJson3}=load('features/subtitles/parsers.ts');
  const rolling=parseJson3({events:[{wWinId:1,tStartMs:0,dDurationMs:3000,segs:[{utf8:'one two three'}]},{wWinId:1,tStartMs:2000,dDurationMs:2000,segs:[{utf8:'two three four'}]},{wWinId:2,tStartMs:2100,dDurationMs:2000,segs:[{utf8:'two three four'}]}]});
  assert.deepEqual(rolling.map(c=>c.text),['one two three','four','two three four']);
  const records={};browser.runtime.id='test';browser.runtime.onConnect=event();
  browser.storage={session:{get:async key=>key===null?{...records}:{[key]:records[key]},set:async values=>Object.assign(records,values),remove:async keys=>{for(const key of keys)delete records[key];}}};
  const {registerSubtitleBackground}=load('features/subtitles/background.ts');
  registerSubtitleBackground({disabled:async()=>false,settings:async()=>({}),snapshot:async()=>({fingerprint:''}),match:async()=>[]});
  const a=browser.runtime.connect(),b=browser.runtime.connect();
  for(const p of [a,b]){p.name='video-subtitle-batch';p.sender={id:'test',url:'https://youtube.com/watch?v=test',tab:{id:1,url:'https://youtube.com/watch?v=test'}};browser.runtime.onConnect.fire(p);}
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  a.onMessage.fire({type:'source:claim',key:'youtube:test',trackKey:'en'});await flush();
  b.onMessage.fire({type:'source:claim',key:'youtube:test',trackKey:'en'});await flush();
  assert.equal(a.request.granted,true);assert.equal(b.request.granted,false);
  a.disconnect();b.onMessage.fire({type:'source:claim',key:'youtube:test',trackKey:'en'});await flush();assert.equal(b.request.granted,true);
  b.onMessage.fire({type:'source:put',key:'youtube:test',source:{trackKey:'en',automatic:true,cues:[]}});await flush();
  b.onMessage.fire({type:'source:put',key:'youtube:test',source:{trackKey:'fr',automatic:false,cues:[]}});await flush();
  b.onMessage.fire({type:'source:get',key:'youtube:test',trackKey:'en'});await flush();assert.equal(b.request.source.trackKey,'en');assert.equal(b.request.sources.length,2);
  b.disconnect();
  console.log('Catalog and broker checks passed: episode/course/media metadata, rolling windows, cross-entry single flight, disconnect release and explicit track selection.');
}
setTimeout(()=>checkCatalogAndBroker().catch(error=>{console.error(error);process.exitCode=1;}),1200);

async function checkAcquisitionFailures() {
  const realSetTimeout=global.setTimeout,realClearTimeout=global.clearTimeout;
  try {
    for(const scenario of ['cc-off','cc-on','cycle','empty','parse','http','no-response','no-track','retry','wrong-track','rate-limit']) {
      let queue=[],next=0,enabled=scenario!=='cc-off',selected=0,reloads=0,clicks=0,valid=scenario!=='parse',round=0;
      const cancelled=new Set(),messages=[],listeners=[];
      global.setTimeout=fn=>{queue.push({id:++next,fn});return next;};global.clearTimeout=id=>cancelled.add(id);
      const dispatch=data=>listeners.forEach(fn=>fn({source:window,origin:location.origin,data:{protocol:'wuji:subtitles:v1',...data}}));
      const emit=()=>window.fetch('https://www.youtube.com/api/timedtext?v=matrix&lang=en&kind=');
      const player={getVideoData:()=>({video_id:'matrix'}),loadModule(){},unloadModule(){enabled=false;},
        getOption:(m,o)=>o==='tracklist'?(scenario==='no-track'?[]:[{languageCode:'en',kind:'',vssId:'.en'}]):(scenario==='no-track'?undefined:{languageCode:'en',kind:'',vssId:'.en'}),
        setOption(m,o){if(o==='track'){selected++;if(['empty','parse','http','rate-limit'].includes(scenario)||(scenario==='retry'&&round===1))emit();}
          if(o==='reload'){reloads++;if(scenario==='cc-on')emit();}}};
      const button={getAttribute:()=>String(enabled),click(){enabled=!enabled;clicks++;if(enabled&&['cc-off','cycle'].includes(scenario))emit();}};
      global.location={origin:'https://www.youtube.com',hostname:'www.youtube.com',href:'https://www.youtube.com/watch?v=matrix'};
      global.document={querySelector:s=>s==='#movie_player'?player:button,querySelectorAll:s=>s.includes('#movie_player')?[player]:[]};
      global.window={fetch:async()=>({status:scenario==='http'?403:scenario==='rate-limit'?429:200,clone:()=>({text:async()=>scenario==='empty'?'':'{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"Hello"}]}]}'})}),
        addEventListener:(name,fn)=>listeners.push(fn),postMessage:m=>{messages.push(m);if(m.type==='source')dispatch({type:'source-result',videoKey:m.videoKey,trackKey:m.trackKey,attemptId:m.attemptId,valid});}};
      global.XMLHttpRequest=class {open(){}send(){}};global.defineContentScript=c=>c.main();
      modules.delete(path.resolve(root,'entrypoints/video-subtitle-hook.content.ts'));load('entrypoints/video-subtitle-hook.content.ts');
      const flush=async()=>{for(let i=0;i<200&&queue.length;i++){const job=queue.shift();if(!cancelled.has(job.id))job.fn();for(let j=0;j<5;j++)await Promise.resolve();}};
      if(scenario==='wrong-track') {
        await window.fetch('https://www.youtube.com/api/timedtext?v=matrix&lang=fr');for(let i=0;i<8;i++)await Promise.resolve();
      }
      dispatch({type:'acquire',videoKey:'matrix',trackKey:'en:manual'});await flush();
      if(['cc-off','cc-on','cycle'].includes(scenario))assert.ok(messages.some(m=>m.type==='source'&&m.trackKey==='en:manual'),scenario);
      const failure=messages.find(m=>m.type==='source-error');
      const reason={empty:'empty',parse:'parse',http:'request','no-response':'no-response','no-track':'no-track','retry':'no-response','wrong-track':'no-response'}[scenario];
      if(reason)assert.equal(failure?.reason,reason,scenario);
      if(scenario==='rate-limit'){assert.ok(messages.some(m=>m.type==='rate-limit'));assert.equal(clicks,0);}
      if(scenario==='cc-off')assert.equal(clicks,1);
      if(scenario==='cycle')assert.equal(clicks,2);
      if(scenario==='retry'){round=1;dispatch({type:'acquire',videoKey:'matrix',trackKey:'en:manual'});await flush();assert.ok(messages.some(m=>m.type==='source'));assert.equal(selected,2);}
      assert.ok(reloads<=1,scenario);assert.ok(clicks<=2,scenario);
      dispatch({type:'restore',videoKey:'matrix'});await flush();
    }
    console.log('Acquisition failure checks passed: CC off/on, bounded cycle, empty/invalid/HTTP responses, missing tracks, wrong-track cache, retry and 429 circuit breaker.');
  } finally {global.setTimeout=realSetTimeout;global.clearTimeout=realClearTimeout;}
}
setTimeout(()=>checkAcquisitionFailures().catch(error=>{console.error(error);process.exitCode=1;}),1600);

async function checkLongCaptionPipeline() {
  const realSetTimeout=global.setTimeout,realClearTimeout=global.clearTimeout;
  let controller;
  try {
    const {SUBTITLE_SOURCE_MAX_CHARS,SUBTITLE_SOURCE_CACHE_MAX_BYTES}=load('shared/subtitles.ts');
    const raw=JSON.stringify({events:Array.from({length:20020},(_,i)=>({tStartMs:i*1000,dDurationMs:1000,segs:[{utf8:'Caption sentence.'}]}))});
    assert.ok(raw.length>700000&&raw.length<SUBTITLE_SOURCE_MAX_CHARS);
    const {normalizeCues}=load('features/subtitles/normalizer.ts');
    const {parseJson3}=load('features/subtitles/parsers.ts');
    assert.equal(normalizeCues(parseJson3(JSON.parse(raw))).length,20020);
    let timers=[],clock=0,next=0;const cancelled=new Set(),messages=[],listeners=[];
    global.setTimeout=(fn,delay=0)=>{timers.push({id:++next,at:clock+delay,fn});return next;};global.clearTimeout=id=>cancelled.add(id);
    const dispatch=data=>listeners.forEach(fn=>fn({source:window,origin:location.origin,data:{protocol:'wuji:subtitles:v1',...data}}));
    let selected=0,clicks=0,payload=raw;
    const player={getVideoData:()=>({video_id:'long-pipeline'}),getOption:(m,o)=>o==='tracklist'?[{languageCode:'en',kind:'',vssId:'.en'}]:{},loadModule(){},unloadModule(){},
      setOption(m,o){if(o==='track'){selected++;window.fetch('https://www.youtube.com/api/timedtext?v=long-pipeline&lang=en');}}};
    global.location={origin:'https://www.youtube.com',hostname:'www.youtube.com',href:'https://www.youtube.com/watch?v=long-pipeline'};
    global.document=new EventTarget();document.hidden=false;document.querySelector=s=>s==='#movie_player'?player:{getAttribute:()=> 'false',click(){clicks++;}};document.querySelectorAll=s=>s.includes('#movie_player')?[player]:[];
    document.createElement=()=>({textContent:'',remove(){}});
    global.MutationObserver=class {observe(){}disconnect(){}};
    global.requestAnimationFrame=()=>1;global.cancelAnimationFrame=()=>{};
    global.window={fetch:async()=>({status:200,clone:()=>({text:async()=>payload})}),addEventListener:(name,fn)=>listeners.push(fn),removeEventListener:(name,fn)=>{const i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);},postMessage:m=>{messages.push(m);queueMicrotask(()=>dispatch(m));}};
    global.XMLHttpRequest=class {open(){}send(){}};global.defineContentScript=c=>c.main();
    browser.storage.local={get:async()=>{throw Error('trusted only');},set:async()=>{throw Error('trusted only');}};browser.storage.onChanged={addListener(){throw Error('trusted only');},removeListener(){}};
    const video=new EventTarget();Object.assign(video,{currentTime:0,paused:true,playbackRate:1,textTracks:new EventTarget()});video.textTracks[Symbol.iterator]=function*(){};
    const container={setAttribute(){},removeAttribute(){},append(){}};
    modules.delete(path.resolve(root,'entrypoints/video-subtitle-hook.content.ts'));load('entrypoints/video-subtitle-hook.content.ts');
    controller=load('features/subtitles/controller.ts').createSubtitleController({video,container,anchor:null,cc:null,nativeSelector:'',meta:{platform:'youtube',videoKey:'long-pipeline',title:'Long test',channel:''}});
    ports.at(-1).onMessage.fire({type:'ready',settings:{languages:{target:'zh-CN'},displayMode:'bilingual',messages:{}}});
    controller.enable();dispatch({type:'acquire',videoKey:'long-pipeline'});
    for(let i=0;i<50&&timers.length;i++){
      timers.sort((a,b)=>a.at-b.at);const job=timers.shift();clock=job.at;if(!cancelled.has(job.id))job.fn();for(let j=0;j<12;j++)await Promise.resolve();
    }
    assert.ok(messages.some(m=>m.type==='source-result'&&m.valid===true&&Number.isInteger(m.attemptId)),'real controller ACK missing');
    assert.equal(selected,1);assert.equal(clicks,0,'ACK must stop CC fallback');
    assert.ok(!messages.some(m=>m.type==='source-error'));
    const request=ports.map(p=>p.request).find(m=>m?.type==='translate'&&m.meta.videoKey==='long-pipeline');
    assert.ok(request);assert.ok(request.items.length<=35);
    // 已有有效字幕时，迟到或无关的超大/错误响应不清空正常显示，仍返回校验回执
    const statusBeforeLateError=controller.state.status;
    dispatch({type:'source',videoKey:'long-pipeline',trackKey:'en:manual',platform:'youtube',text:'x'.repeat(SUBTITLE_SOURCE_MAX_CHARS+1),attemptId:998});
    assert.equal(controller.state.enabled,true);
    assert.equal(controller.state.status,statusBeforeLateError);
    assert.ok(messages.some(m=>m.type==='source-result'&&m.attemptId===998&&m.valid===false&&m.reason==='too-large'));
    dispatch({type:'source-error',videoKey:'long-pipeline',reason:'request'});
    dispatch({type:'rate-limit',videoKey:'long-pipeline'});
    assert.equal(controller.state.enabled,true);
    assert.equal(controller.state.status,statusBeforeLateError);
    // 无有效字幕时（如切到未缓存轨道），超大字幕应结束等待并关闭 enabled
    controller.track('too-large:manual');
    dispatch({type:'source',videoKey:'long-pipeline',trackKey:'too-large:manual',platform:'youtube',text:'x'.repeat(SUBTITLE_SOURCE_MAX_CHARS+1),attemptId:999});
    assert.equal(controller.state.enabled,false);
    assert.equal(controller.state.busy,false);
    assert.equal(controller.state.status,'subtitleSourceTooLarge');
    assert.ok(messages.some(m=>m.type==='source-result'&&m.attemptId===999&&m.valid===false&&m.reason==='too-large'));
    payload='x'.repeat(SUBTITLE_SOURCE_MAX_CHARS+1);await window.fetch('https://www.youtube.com/api/timedtext?v=long-pipeline&lang=en');for(let i=0;i<10;i++)await Promise.resolve();
    assert.ok(messages.some(m=>m.type==='source-error'&&m.reason==='too-large'));
    controller.dispose();controller=undefined;
    // 后台缓存写入异常不能发送通用失败，也不能占用翻译并发
    const records={};let failWrites=false;
    browser.runtime.onConnect=event();browser.runtime.id='cache-test';
    browser.storage.session={get:async key=>key===null?{...records}:{[key]:records[key]},set:async values=>{if(failWrites)throw Error('quota');Object.assign(records,values);},remove:async keys=>keys.forEach(k=>delete records[k])};
    browser.storage.onChanged={addListener(){},removeListener(){}};
    modules.delete(path.resolve(root,'features/subtitles/background.ts'));
    load('features/subtitles/background.ts').registerSubtitleBackground({disabled:async()=>false,settings:async()=>({}),snapshot:async()=>({fingerprint:'g'}),match:async()=>[]});
    const p=browser.runtime.connect(),sent=[];p.postMessage=m=>sent.push(m);p.name='video-subtitle-batch';p.sender={id:'cache-test',url:'https://youtube.com/',tab:{id:9,url:'https://youtube.com/'}};browser.runtime.onConnect.fire(p);
    const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
    const put=(trackKey,text)=>{p.onMessage.fire({type:'source:put',key:'cache',source:{trackKey,automatic:false,cues:[{text}]}});};
    put('a','x'.repeat(600000));await flush();put('b','x'.repeat(600000));await flush();put('c','x'.repeat(600000));await flush();
    assert.ok(Object.values(records).reduce((sum,v)=>sum+JSON.stringify(v).length*2,0)<=SUBTITLE_SOURCE_CACHE_MAX_BYTES);
    const count=Object.keys(records).length;put('c','x'.repeat(600000));await flush();assert.equal(Object.keys(records).length,count,'replacement should not double-count');
    put('giant','x'.repeat(SUBTITLE_SOURCE_CACHE_MAX_BYTES));await flush();assert.equal(Object.keys(records).length,count);
    failWrites=true;put('failed','normal');await flush();assert.ok(!sent.some(m=>m.type==='failed'));
    const read=browser.storage.session.get;browser.storage.session.get=async()=>{throw Error('storage unavailable');};p.onMessage.fire({type:'source:get',key:'missing'});await flush();assert.ok(sent.some(m=>m.type==='source'&&m.key==='missing'&&!m.source));browser.storage.session.get=read;
    replies=[{text:'{"items":[{"id":"long-check","translation":"测试"}]}',refused:false}];
    p.onMessage.fire({type:'translate',requestId:'cache-error-request',revision:1,meta:{platform:'youtube',videoKey:'cache-error',title:'',channel:''},source:{trackKey:'en',language:'en'},target:'zh-CN',items:[{id:'long-check',startMs:0,endMs:1000,text:'Cache error does not block translation'}]});await flush();
    assert.ok(sent.some(m=>m.type==='completed'&&m.requestId==='cache-error-request'));
    p.disconnect();
    console.log('Long-caption checks passed: >700k body, >20k cues, real controller ACK, bounded batches, explicit size limit, cache budget and translation after cache failure.');
  } finally {controller?.dispose();global.setTimeout=realSetTimeout;global.clearTimeout=realClearTimeout;}
}
async function checkPreferencesAndSettingsInvalidation() {
  const realConnect=browser.runtime.connect,realWindow=global.window,realDocument=global.document,realLocation=global.location,realMutationObserver=global.MutationObserver,realRaf=global.requestAnimationFrame,realCancelRaf=global.cancelAnimationFrame;
  const controllers=[];
  try {
    const {SUBTITLE_PREFS,parseStrictSubtitlePreferences,parseStoredSubtitlePreferences}=load('shared/subtitles.ts');
    assert.equal(parseStrictSubtitlePreferences({mode:'bilingual',scale:100,position:10}),undefined);
    assert.equal(parseStrictSubtitlePreferences({mode:'bilingual',backdrop:'pill',scale:200,position:10}),undefined);
    assert.equal(parseStrictSubtitlePreferences({mode:'bilingual',backdrop:'pill',scale:100,position:2}),undefined);
    assert.equal(parseStrictSubtitlePreferences({mode:'bad',backdrop:'pill',scale:100,position:10}),undefined);
    assert.deepEqual(parseStrictSubtitlePreferences({mode:'translation-only',backdrop:'outline',scale:110,position:15,extra:'ignored'}),{mode:'translation-only',backdrop:'outline',scale:110,position:15});
    assert.deepEqual(parseStoredSubtitlePreferences({mode:'translation-only',scale:120,position:18}),{mode:'translation-only',scale:120,position:18});
    const makeEvent=()=>{const list=[];return{addListener(fn){list.push(fn);},removeListener(fn){const i=list.indexOf(fn);if(i>=0)list.splice(i,1);},fire(...args){[...list].forEach(fn=>fn(...args));},count:()=>list.length};};
    const localStore={[SUBTITLE_PREFS]:{mode:'translation-only',scale:120,position:18}},onChanged=makeEvent();
    let failSet=false,holdDisabled=false,disabledQueue=[];
    let settingsTarget='zh-CN',holdSettings=false,settingsGate=[];
    browser.runtime.id='prefs-test';browser.runtime.onConnect=event();
    browser.storage={
      local:{
        get:async k=>typeof k==='string'?{[k]:localStore[k]}:{...localStore},
        set:async v=>{if(failSet)throw Error('disk full');Object.assign(localStore,v);},
      },
      session:{get:async()=>({}),set:async()=>{},remove:async()=>{}},
      onChanged,
    };
    const allMessages=[],serverPorts=[];
    browser.runtime.connect=({name}={})=>{
      let closed=false;
      const client={onMessage:event(),onDisconnect:event(),postMessage(m){if(closed)throw Error('disconnected');allMessages.push({dir:'c2s',m});queueMicrotask(()=>{if(!closed)server.onMessage.fire(m);});},disconnect(){if(closed)return;closed=true;queueMicrotask(()=>server.onDisconnect.fire());}};
      const server={name,sender:{id:'prefs-test',url:'https://youtube.com/watch?v=test',tab:{id:1,url:'https://youtube.com/watch?v=test'}},onMessage:event(),onDisconnect:event(),postMessage(m){if(closed)throw Error('disconnected');allMessages.push({dir:'s2c',m});queueMicrotask(()=>{if(!closed)client.onMessage.fire(m);});},disconnect(){if(closed)return;closed=true;queueMicrotask(()=>client.onDisconnect.fire());}};
      serverPorts.push({client,server});
      browser.runtime.onConnect.fire(server);
      return client;
    };
    modules.delete(path.resolve(root,'features/subtitles/background.ts'));
    load('features/subtitles/background.ts').registerSubtitleBackground({
      disabled:()=>holdDisabled?new Promise(r=>disabledQueue.push(()=>r(false))):Promise.resolve(false),
      settings:async()=>{if(holdSettings)await new Promise(r=>settingsGate.push(r));return{languages:{target:settingsTarget},displayMode:'bilingual',messages:{}};},
      snapshot:async()=>({fingerprint:'g'}),
      match:async()=>[],
    });
    const listeners=[];
    global.location={origin:'https://www.youtube.com',hostname:'www.youtube.com',href:'https://www.youtube.com/watch?v=prefs'};
    global.document=new EventTarget();document.hidden=false;document.createElement=()=>({textContent:'',remove(){}});
    global.MutationObserver=class{observe(){}disconnect(){}};global.requestAnimationFrame=()=>1;global.cancelAnimationFrame=()=>{};
    global.window={addEventListener:(n,fn)=>{if(n==='message')listeners.push(fn);},removeEventListener:(n,fn)=>{const i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);},postMessage(){}};
    const {createSubtitleController}=load('features/subtitles/controller.ts');
    const makeController=videoKey=>{
      const video=new EventTarget();Object.assign(video,{currentTime:0,paused:true,playbackRate:1,textTracks:new EventTarget()});video.textTracks[Symbol.iterator]=function*(){};
      const c=createSubtitleController({video,container:{setAttribute(){},removeAttribute(){},append(){}},anchor:null,cc:null,nativeSelector:'',meta:{platform:'youtube',videoKey,title:'T',channel:''}});
      controllers.push(c);return c;
    };
    const flush=async()=>{for(let i=0;i<25;i++)await new Promise(r=>setImmediate(r));};
    // 1. 旧记录缺少 backdrop 时保留有效字段并沿用轻底
    const cA=makeController('video-a');await flush();
    assert.equal(cA.state.mode,'translation-only');assert.equal(cA.state.scale,120);assert.equal(cA.state.position,18);assert.equal(cA.state.backdrop,'pill');
    // 2. 核心竞态：点完字号卡在 deps.disabled 时立刻断开旧 Port 换新视频
    holdDisabled=true;
    cA.state.scale=110;cA.save();
    await Promise.resolve();
    cA.dispose();
    const cB=makeController('video-b');
    await flush();
    assert.ok(disabledQueue.length>=1);
    holdDisabled=false;while(disabledQueue.length)disabledQueue.shift()();
    await flush();
    assert.equal(localStore[SUBTITLE_PREFS].scale,110);
    assert.equal(cB.state.scale,110);
    cB.dispose();
    // 3. 首次 ready 前开启字幕并修改单项偏好
    localStore[SUBTITLE_PREFS]={mode:'translation-only',backdrop:'outline',scale:100,position:22};
    settingsTarget='ja';holdSettings=true;allMessages.length=0;
    const cC=makeController('video-c');
    cC.enable();
    listeners.forEach(fn=>fn({source:window,origin:location.origin,data:{protocol:'wuji:subtitles:v1',type:'source',videoKey:'video-c',trackKey:'en:manual',platform:'youtube',language:'en',text:'{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"Hello"}]}]}'}}));
    assert.ok(!allMessages.some(x=>x.dir==='c2s'&&x.m.type==='translate'),'must not translate before ready');
    cC.state.scale=120;cC.save();
    assert.ok(!allMessages.some(x=>x.dir==='c2s'&&x.m.type==='prefs:set'),'must not overwrite defaults before ready');
    replies=[{text:'{"items":[{"id":"3:0","translation":"こんにちは"}]}',refused:false}];
    holdSettings=false;while(settingsGate.length)settingsGate.shift()();
    await flush();
    assert.equal(cC.state.mode,'translation-only');assert.equal(cC.state.backdrop,'outline');assert.equal(cC.state.scale,120);assert.equal(cC.state.position,22);assert.equal(cC.state.target,'ja');
    assert.deepEqual(localStore[SUBTITLE_PREFS],{mode:'translation-only',backdrop:'outline',scale:120,position:22});
    const tr=allMessages.find(x=>x.dir==='c2s'&&x.m.type==='translate');
    assert.ok(tr&&tr.m.target==='ja');
    // ready 前开启且已存 original-only 时放行 ready 不应发翻译请求
    localStore[SUBTITLE_PREFS]={mode:'original-only',backdrop:'pill',scale:100,position:7};
    holdSettings=true;allMessages.length=0;
    const cD=makeController('video-d');cD.enable();
    listeners.forEach(fn=>fn({source:window,origin:location.origin,data:{protocol:'wuji:subtitles:v1',type:'source',videoKey:'video-d',trackKey:'en:manual',platform:'youtube',language:'en',text:'{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"Hi"}]}]}'}}));
    holdSettings=false;while(settingsGate.length)settingsGate.shift()();
    await flush();
    assert.ok(!allMessages.some(x=>x.dir==='c2s'&&x.m.type==='translate'));
    cD.dispose();
    // 4. 回执简化、失败不毒化队列、断连重连保存
    allMessages.length=0;failSet=true;
    cC.backdrop('pill');await flush();
    const failAck=allMessages.find(x=>x.dir==='s2c'&&x.m.type==='prefs:saved');
    assert.deepEqual(failAck.m,{type:'prefs:saved',ok:false});
    assert.ok(!allMessages.some(x=>x.dir==='s2c'&&x.m.type==='failed'));
    failSet=false;allMessages.length=0;
    cC.mode('bilingual');await flush();
    const okAck=allMessages.find(x=>x.dir==='s2c'&&x.m.type==='prefs:saved');
    assert.deepEqual(okAck.m,{type:'prefs:saved',ok:true});
    assert.equal(localStore[SUBTITLE_PREFS].mode,'bilingual');
    // 断连后自动重连保存
    serverPorts.filter(p=>p.server.name==='video-subtitle-batch').forEach(p=>p.server.disconnect());
    await flush();
    cC.state.scale=90;cC.save();await flush();
    assert.equal(localStore[SUBTITLE_PREFS].scale,90);
    // 5. 后台配置监听隔离敏感信息，且写偏好不触发配置失效
    cC.enable();await flush();assert.equal(cC.state.enabled,true);
    allMessages.length=0;
    onChanged.fire({[SUBTITLE_PREFS]:{newValue:localStore[SUBTITLE_PREFS]}},'local');await flush();
    assert.ok(!allMessages.some(x=>x.dir==='s2c'&&x.m.type==='settings-invalidated'));
    assert.equal(cC.state.enabled,true);
    allMessages.length=0;
    onChanged.fire({'model:apiKey':{newValue:'sk-secret'}},'local');await flush();
    const inv=allMessages.filter(x=>x.dir==='s2c'&&x.m.type==='settings-invalidated');
    assert.ok(inv.length>=1);
    assert.ok(inv.every(x=>JSON.stringify(x.m)==='{"type":"settings-invalidated"}'));
    assert.equal(cC.state.enabled,false);
    assert.ok(allMessages.some(x=>x.dir==='c2s'&&x.m.type==='init'));
    cC.dispose();
    console.log('Preferences and settings invalidation checks passed: validation, legacy fallback, disconnect-during-disabled race, pre-ready enable/edit, simplified ack, queue recovery, reconnect save and isolated invalidation.');
  } finally {
    controllers.forEach(c=>{try{c.dispose();}catch{}});
    browser.runtime.connect=realConnect;global.window=realWindow;global.document=realDocument;global.location=realLocation;global.MutationObserver=realMutationObserver;global.requestAnimationFrame=realRaf;global.cancelAnimationFrame=realCancelRaf;
  }
}
async function checkBilibiliRouteAndCdn() {
  const realWindow = global.window, realDocument = global.document, realLocation = global.location, realXhr = global.XMLHttpRequest, realDefine = global.defineContentScript;
  try {
    const { subtitleRouteKey } = load('shared/subtitles.ts');
    // B 站追踪参数、hash、尾斜杠及缺省 p / p=1 归一
    assert.equal(
      subtitleRouteKey('https://www.bilibili.com/video/BV1test'),
      subtitleRouteKey('https://www.bilibili.com/video/BV1test/?vd_source=abc&spm_id_from=333#reply'),
    );
    assert.equal(
      subtitleRouteKey('https://www.bilibili.com/video/BV1test'),
      subtitleRouteKey('https://www.bilibili.com/video/BV1test?p=1&vd_source=xyz'),
    );
    assert.notEqual(
      subtitleRouteKey('https://www.bilibili.com/video/BV1test?p=1'),
      subtitleRouteKey('https://www.bilibili.com/video/BV1test?p=2'),
    );
    assert.notEqual(
      subtitleRouteKey('https://www.bilibili.com/video/BV1test'),
      subtitleRouteKey('https://www.bilibili.com/video/BV2other'),
    );
    assert.notEqual(
      subtitleRouteKey('https://www.bilibili.com/list/watchlater?bvid=BV1a&oid=1'),
      subtitleRouteKey('https://www.bilibili.com/list/watchlater?bvid=BV1b&oid=2'),
    );
    // 非 B 站不受影响（YouTube v 参数保留）
    assert.notEqual(
      subtitleRouteKey('https://www.youtube.com/watch?v=aaa'),
      subtitleRouteKey('https://www.youtube.com/watch?v=bbb'),
    );

    const messages = [], listeners = [];
    const pendingFetches = [];
    global.location = { origin: 'https://www.bilibili.com', hostname: 'www.bilibili.com', pathname: '/video/BV1test', href: 'https://www.bilibili.com/video/BV1test' };
    global.window = {
      fetch: url => new Promise(resolve => pendingFetches.push({ url: String(url), resolve })),
      postMessage: message => messages.push(message),
      addEventListener: (name, fn) => { if (name === 'message') listeners.push(fn); },
    };
    global.document = { querySelector: () => null, querySelectorAll: () => [] };
    global.XMLHttpRequest = class { open() {} send() {} };
    global.defineContentScript = c => c.main();
    modules.delete(path.resolve(root, 'entrypoints/video-subtitle-hook.content.ts'));
    load('entrypoints/video-subtitle-hook.content.ts');
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

    // 1. 请求飞行途中追加追踪参数与尾斜杠，不丢响应且 probe 仍命中
    void window.fetch('https://api.bilibili.com/x/player/wbi/v2?cid=1001');
    global.location.href = 'https://www.bilibili.com/video/BV1test/?vd_source=abc&spm_id_from=333#reply';
    pendingFetches.shift().resolve({ status: 200, clone: () => ({ text: async () => JSON.stringify({ data: { subtitle: { subtitles: [{ id: 1, lan: 'ai-zh', ai_type: 1, subtitle_url: '//aisubtitle.hdslb.com/bfs/ai_subtitle/known.json' }] } } }) }) });
    await flush();
    assert.ok(messages.some(m => m.type === 'metadata' && m.videoKey === '1001'));
    messages.length = 0;
    listeners.forEach(fn => fn({ source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', type: 'probe' } }));
    assert.ok(messages.some(m => m.type === 'metadata' && m.videoKey === '1001'));

    // 2. CDN 兜底覆盖 /bfs/ai_subtitle/ 且校验 .hdslb.com 域名
    messages.length = 0;
    void window.fetch('https://s1.hdslb.com/bfs/ai_subtitle/fallback.json');
    pendingFetches.shift().resolve({ status: 200, clone: () => ({ text: async () => JSON.stringify({ body: [{ from: 0, to: 1, content: 'Hi' }] }) }) });
    await flush();
    assert.ok(messages.some(m => m.type === 'source' && m.videoKey === '1001' && m.platform === 'bilibili'));

    messages.length = 0;
    void window.fetch('https://evilhdslb.com/bfs/subtitle/spoof.json');
    pendingFetches.shift().resolve({ status: 200, clone: () => ({ text: async () => JSON.stringify({ body: [{ from: 0, to: 1, content: 'Spoof' }] }) }) });
    await flush();
    assert.ok(!messages.some(m => m.type === 'source'));

    // 3. 先发 wbi/v2 再 pushState 切分 P 时应放行新集元数据
    messages.length = 0;
    void window.fetch('https://api.bilibili.com/x/player/wbi/v2?bvid=BV1test&cid=1002');
    global.location.href = 'https://www.bilibili.com/video/BV1test?p=2';
    pendingFetches.shift().resolve({ status: 200, clone: () => ({ text: async () => JSON.stringify({ data: { subtitle: { subtitles: [] } } }) }) });
    await flush();
    assert.ok(messages.some(m => m.type === 'metadata' && m.videoKey === '1002'));

    // 4. 切换到不同 BV 号时，旧 BV 的迟到元数据应被丢弃
    messages.length = 0;
    void window.fetch('https://api.bilibili.com/x/player/wbi/v2?bvid=BV1test&cid=1003');
    global.location.pathname = '/video/BV2other';
    global.location.href = 'https://www.bilibili.com/video/BV2other';
    pendingFetches.shift().resolve({ status: 200, clone: () => ({ text: async () => JSON.stringify({ data: { subtitle: { subtitles: [] } } }) }) });
    await flush();
    assert.ok(!messages.some(m => m.type === 'metadata' && m.videoKey === '1003'));

    // 5. probe 兜底通过 player.getManifest() 获取新 cid
    messages.length = 0;
    global.window.player = { getManifest: () => ({ cid: 2001 }) };
    listeners.forEach(fn => fn({ source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', type: 'probe' } }));
    assert.ok(messages.some(m => m.type === 'metadata' && m.videoKey === '2001'));
    console.log('Bilibili route and CDN checks passed: tracking params/slash/p=1 normalized, pre-pushState part switch accepted, stale BV dropped, manifest fallback and ai_subtitle domain check verified.');
  } finally {
    global.window = realWindow; global.document = realDocument; global.location = realLocation; global.XMLHttpRequest = realXhr; global.defineContentScript = realDefine;
  }
}
async function checkVisibilityProbeAndRaf() {
  const realWindow = global.window, realDocument = global.document, realLocation = global.location, realPerf = global.performance;
  const realXhr = global.XMLHttpRequest, realDefine = global.defineContentScript, realConnect = browser.runtime.connect;
  const realMutation = global.MutationObserver, realResize = global.ResizeObserver;
  const realRaf = global.requestAnimationFrame, realCancelRaf = global.cancelAnimationFrame;
  const realSetTimeout = global.setTimeout, realClearTimeout = global.clearTimeout;
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval;
  try {
    // 1. TED 元数据按真实请求限次：并发 inflight 不多扣、无字幕 1 次封顶、HTTP 失败最多 3 次、开启后持续 probe 不重拉
    let tedFetches = 0, pendingMeta = null, metaStatus = 200, metaBody = '{}';
    const hookMessages = [], hookListeners = [];
    global.location = { origin: 'https://www.ted.com', hostname: 'www.ted.com', pathname: '/talks/no_captions', href: 'https://www.ted.com/talks/no_captions' };
    global.performance = { getEntriesByType: () => [{ name: 'https://www.ted.com/talks/no_captions/metadata.json' }] };
    global.window = {
      fetch: () => {
        tedFetches++;
        return new Promise(resolve => { pendingMeta = resolve; });
      },
      postMessage: m => hookMessages.push(m),
      addEventListener: (n, fn) => { if (n === 'message') hookListeners.push(fn); },
    };
    global.document = { querySelector: () => null, querySelectorAll: () => [] };
    global.XMLHttpRequest = class { open() {} send() {} };
    global.defineContentScript = c => c.main();
    modules.delete(path.resolve(root, 'entrypoints/video-subtitle-hook.content.ts'));
    load('entrypoints/video-subtitle-hook.content.ts');
    const sendHook = data => hookListeners.forEach(fn => fn({ source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', ...data } }));
    const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

    // 慢请求期间连续 3 次 probe 只发起 1 次真实请求，且解析出无字幕后直接封顶并发空 catalog
    sendHook({ type: 'probe' }); sendHook({ type: 'probe' }); sendHook({ type: 'probe' });
    assert.equal(tedFetches, 1);
    pendingMeta({ ok: metaStatus === 200, status: metaStatus, text: async () => metaBody });
    await flush();
    assert.ok(hookMessages.some(m => m.type === 'catalog' && m.videoKey === '/talks/no_captions' && Array.isArray(m.tracks) && m.tracks.length === 0));
    // 开启字幕接管后持续发 watch-native + probe，不再重拉 metadata.json
    sendHook({ type: 'watch-native', videoKey: '/talks/no_captions' });
    for (let i = 0; i < 5; i++) sendHook({ type: 'probe' });
    await flush();
    assert.equal(tedFetches, 1);

    // 换到另一个 HTTP 失败的 TED 视频：最多真实请求 3 次后封顶
    global.location.pathname = '/talks/failing_meta';
    global.location.href = 'https://www.ted.com/talks/failing_meta';
    global.performance = { getEntriesByType: () => [{ name: 'https://www.ted.com/talks/failing_meta/metadata.json' }] };
    tedFetches = 0; hookMessages.length = 0;
    for (let i = 0; i < 6; i++) {
      sendHook({ type: 'probe' });
      if (pendingMeta) {
        const r = pendingMeta; pendingMeta = null;
        r({ ok: false, status: 503, text: async () => '' });
        await flush();
      }
    }
    assert.equal(tedFetches, 3);
    assert.ok(hookMessages.some(m => m.type === 'catalog' && m.videoKey === '/talks/failing_meta' && m.tracks.length === 0));

    // 2. 控制器 rAF 单实例按需运行 + 隐藏期保护 poll/readTracks/acquire + 保留在途响应 + 恢复立即同步
    let timers = [], intervals = [], timerSeq = 0;
    const cancelledTimers = new Set(), cancelledIntervals = new Set();
    global.setTimeout = (fn, delay = 0) => { const id = ++timerSeq; timers.push({ id, delay, fn }); return id; };
    global.clearTimeout = id => cancelledTimers.add(id);
    global.setInterval = (fn, delay = 0) => { const id = ++timerSeq; intervals.push({ id, delay, fn }); return id; };
    global.clearInterval = id => cancelledIntervals.add(id);

    const activeRafs = new Map();
    let rafSeq = 0;
    global.requestAnimationFrame = fn => { const id = ++rafSeq; activeRafs.set(id, fn); return id; };
    global.cancelAnimationFrame = id => { activeRafs.delete(id); };
    global.MutationObserver = class { observe() {} disconnect() {} };
    global.ResizeObserver = class { observe() {} disconnect() {} };

    const winListeners = new Map();
    const postedToWindow = [];
    global.location = { origin: 'https://example.com', hostname: 'example.com', pathname: '/article', href: 'https://example.com/article' };
    global.innerHeight = 800; global.innerWidth = 1280;
    global.getComputedStyle = () => ({ position: 'relative', marginTop: '0px', marginBottom: '0px' });
    let pageVideos = [];
    global.document = new EventTarget();
    document.hidden = false;
    document.fullscreenElement = null;
    document.querySelectorAll = s => s === 'video' ? pageVideos : [];
    document.querySelector = () => null;
    const makeEl = () => ({
      isConnected: true, style: { setProperty() {} }, className: '', textContent: '',
      setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, append() {}, before() {}, remove() { this.isConnected = false; },
      querySelector: () => null, attachShadow() { return { append() {} }; }, getBoundingClientRect: () => ({ width: 36, height: 36 }), clientWidth: 640, clientHeight: 360,
    });
    document.createElement = makeEl;
    global.window = {
      postMessage: m => postedToWindow.push(m),
      addEventListener: (n, fn) => { if (!winListeners.has(n)) winListeners.set(n, []); winListeners.get(n).push(fn); },
      removeEventListener: (n, fn) => { const arr = winListeners.get(n) ?? []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    };

    const clientPorts = [];
    browser.runtime.connect = () => {
      const sent = [];
      const p = { sent, onMessage: event(), onDisconnect: event(), postMessage(m) { sent.push(m); }, disconnect() { p.closed = true; } };
      clientPorts.push(p);
      return p;
    };

    // 验证 video-translation.content.ts：普通网页 0 probe，隐藏时取消待执行的 400ms 初始化，恢复可见立即发现
    const invalidCallbacks = [];
    let definedEntry;
    global.defineContentScript = c => { definedEntry = c; };
    modules.delete(path.resolve(root, 'entrypoints/video-translation.content.ts'));
    const vueMod = require('vue');
    const realCreateApp = vueMod.createApp;
    let mountedApps = 0;
    vueMod.createApp = () => ({ mount() { mountedApps++; }, unmount() { mountedApps--; } });
    try {
      load('entrypoints/video-translation.content.ts');
      definedEntry.main({ isInvalid: false, onInvalidated: fn => invalidCallbacks.push(fn) });
      assert.equal(postedToWindow.filter(m => m.type === 'probe').length, 0, 'ordinary page must not broadcast probe');

      // 放入一个带字幕轨的通用视频，触发 400ms pending，但在执行前切入 hidden
      const containerEl = makeEl();
      let trackReads = 0;
      const trackObj = { kind: 'subtitles', id: 'en', language: 'en', label: 'English', mode: 'showing', get cues() { trackReads++; return [{ startTime: 0, endTime: 5, text: 'First line' }, { startTime: 5, endTime: 10, text: 'Second line' }]; } };
      const textTracks = Object.assign(new EventTarget(), { length: 1, [Symbol.iterator]: function* () { yield trackObj; } });
      const vid = Object.assign(new EventTarget(), {
        isConnected: true, paused: false, muted: false, loop: false, controls: true, currentTime: 1, playbackRate: 1,
        currentSrc: 'https://example.com/v.mp4', src: 'https://example.com/v.mp4', poster: '',
        clientWidth: 640, clientHeight: 360, parentElement: containerEl, textTracks,
        closest: () => null, querySelector: () => null,
        getBoundingClientRect: () => ({ top: 10, bottom: 370, left: 10, right: 650, width: 640, height: 360 }),
      });
      pageVideos = [vid];
      intervals[0].fn();
      const pendingInit = timers.find(t => t.delay === 400 && !cancelledTimers.has(t.id));
      assert.ok(pendingInit, '400ms debounce scheduled');
      document.hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      assert.ok(cancelledTimers.has(pendingInit.id), 'hidden must cancel pending init');
      assert.equal(mountedApps, 0);

      // 隐藏期间每秒 interval 空转不扫不挂、不发 probe
      intervals[0].fn();
      assert.equal(mountedApps, 0);
      assert.equal(postedToWindow.filter(m => m.type === 'probe').length, 0);

      // 恢复可见立即发现并可完成挂载
      document.hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      const resumedInit = timers.find(t => t.delay === 400 && !cancelledTimers.has(t.id));
      assert.ok(resumedInit, 'visible immediately schedules discovery');
      resumedInit.fn();
      assert.equal(mountedApps, 1);
      assert.equal(activeRafs.size, 0, 'controller created without enabling must have 0 rAF');
      invalidCallbacks.forEach(fn => fn());
    } finally {
      vueMod.createApp = realCreateApp;
    }

    // 直接对 controller 验证 poll 隐藏保护、在途响应接收、恢复立即同步与反复开关单实例 rAF
    modules.delete(path.resolve(root, 'features/subtitles/controller.ts'));
    const { createSubtitleController } = load('features/subtitles/controller.ts');
    let dynamicTrackReads = 0;
    const noCueTrack = { kind: 'subtitles', id: 'dyn', language: 'en', label: 'EN', mode: 'disabled', get cues() { dynamicTrackReads++; return null; } };
    const ctrlTracks = Object.assign(new EventTarget(), { length: 1, [Symbol.iterator]: function* () { yield noCueTrack; } });
    const ctrlVideo = Object.assign(new EventTarget(), { currentTime: 1, paused: true, playbackRate: 1, textTracks: ctrlTracks });
    const ctrl = createSubtitleController({
      video: ctrlVideo, container: makeEl(), anchor: null, cc: null, nativeSelector: '',
      meta: { platform: 'youtube', videoKey: 'vis-video', title: 'Test', channel: '' },
    });
    const ctrlPort = clientPorts.at(-1);
    ctrlPort.onMessage.fire({ type: 'ready', settings: { languages: { target: 'zh-CN' }, displayMode: 'original-only', messages: {} } });
    assert.equal(activeRafs.size, 0);

    // 开启但缓存未命中且租约未获批 -> 产生 700ms poll；此时切入隐藏应清除 poll 且不再轮询
    ctrl.enable();
    assert.equal(activeRafs.size, 0, 'acquiring without source must not run rAF');
    ctrlPort.onMessage.fire({ type: 'source', key: 'youtube:vis-video:v3', sources: [] });
    ctrlPort.onMessage.fire({ type: 'source:lease', key: 'youtube:vis-video:v3', granted: false });
    const pollJob = timers.find(t => t.delay === 700 && !cancelledTimers.has(t.id));
    assert.ok(pollJob, 'poll scheduled when lease denied');

    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.ok(cancelledTimers.has(pollJob.id), 'hidden must cancel 700ms poll');
    const sentBeforeHiddenTick = ctrlPort.sent.length;
    const readsBeforeHiddenTick = dynamicTrackReads;
    intervals.filter(i => !cancelledIntervals.has(i.id)).forEach(i => i.fn());
    ctrlPort.onMessage.fire({ type: 'source', key: 'youtube:vis-video:v3', sources: [] });
    assert.equal(ctrlPort.sent.length, sentBeforeHiddenTick, 'hidden must not send source:claim or source:get');
    assert.equal(dynamicTrackReads, readsBeforeHiddenTick, 'hidden must skip readTracks');

    // 隐藏期间在途的字幕响应到达：正常接收保存，但不启动 rAF
    const msgListeners = winListeners.get('message') ?? [];
    msgListeners.forEach(fn => fn({
      source: window, origin: location.origin,
      data: {
        protocol: 'wuji:subtitles:v1', type: 'source', videoKey: 'vis-video', trackKey: 'en:manual', platform: 'youtube', language: 'en',
        text: JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: 'First cue.' }] }, { tStartMs: 5000, dDurationMs: 4000, segs: [{ utf8: 'Second cue.' }] }] }),
      },
    }));
    assert.equal(activeRafs.size, 0, 'in-flight source accepted while hidden must not start rAF');

    // 视频在后台推进到 6s，恢复可见时立即同步出第二句并只启动 1 个 rAF
    ctrlVideo.currentTime = 6;
    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(ctrl.state.original, 'Second cue.', 'resuming visibility immediately syncs subtitle text');
    assert.equal(activeRafs.size, 1);

    // 反复开关、重复触发同步与帧回调均不产生多个并发 rAF
    for (let i = 0; i < 4; i++) {
      ctrl.stop();
      assert.equal(activeRafs.size, 0);
      ctrl.enable();
      ctrl.enable();
      document.dispatchEvent(new Event('visibilitychange'));
      assert.equal(activeRafs.size, 1);
      const [frameId, runFrame] = [...activeRafs.entries()][0];
      activeRafs.delete(frameId);
      runFrame();
      assert.equal(activeRafs.size, 1);
    }

    // 切到尚未缓存的新轨道：立即清空文字并停止 rAF
    ctrl.track('ja:manual');
    assert.equal(ctrl.state.original, '');
    assert.equal(activeRafs.size, 0);

    ctrl.dispose();
    assert.equal(activeRafs.size, 0);
    console.log('Visibility, probe and rAF checks passed: TED real-request cap, ordinary page silence, hidden debounce/poll/readTracks/rAF pause, in-flight source retention, instant resume sync and single rAF loop.');
  } finally {
    global.window = realWindow; global.document = realDocument; global.location = realLocation; global.performance = realPerf;
    global.XMLHttpRequest = realXhr; global.defineContentScript = realDefine; browser.runtime.connect = realConnect;
    global.MutationObserver = realMutation; global.ResizeObserver = realResize;
    global.requestAnimationFrame = realRaf; global.cancelAnimationFrame = realCancelRaf;
    global.setTimeout = realSetTimeout; global.clearTimeout = realClearTimeout;
    global.setInterval = realSetInterval; global.clearInterval = realClearInterval;
  }
}
async function checkAcquireFailureCleanup() {
  const realWindow = global.window, realDocument = global.document, realLocation = global.location;
  const realConnect = browser.runtime.connect, realMutation = global.MutationObserver;
  const realRaf = global.requestAnimationFrame, realCancelRaf = global.cancelAnimationFrame;
  const realSetTimeout = global.setTimeout, realClearTimeout = global.clearTimeout;
  const realSetInterval = global.setInterval, realClearInterval = global.clearInterval;
  const controllers = [];
  try {
    let timers = [], nextTimer = 0;
    const cancelledTimers = new Set();
    global.setTimeout = (fn, delay = 0) => { const id = ++nextTimer; timers.push({ id, delay, fn }); return id; };
    global.clearTimeout = id => { if (id !== undefined) cancelledTimers.add(id); };
    global.setInterval = () => 1;
    global.clearInterval = () => {};
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    global.MutationObserver = class { observe() {} disconnect() {} };
    global.location = { origin: 'https://www.youtube.com', hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=fail-cleanup' };
    global.document = Object.assign(new EventTarget(), {
      hidden: false,
      createElement: () => ({ textContent: '', remove() {} }),
    });
    const winListeners = [];
    const posted = [];
    global.window = {
      addEventListener: (name, fn) => { if (name === 'message') winListeners.push(fn); },
      removeEventListener: (name, fn) => { const i = winListeners.indexOf(fn); if (i >= 0) winListeners.splice(i, 1); },
      postMessage: m => posted.push(m),
    };
    const clientPorts = [];
    browser.runtime.connect = () => {
      const p = { sent: [], onMessage: event(), onDisconnect: event(), postMessage(m) { p.sent.push(m); }, disconnect() {} };
      clientPorts.push(p);
      return p;
    };
    modules.delete(path.resolve(root, 'features/subtitles/controller.ts'));
    const { createSubtitleController } = load('features/subtitles/controller.ts');
    const dispatch = data => winListeners.forEach(fn => fn({ source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', ...data } }));
    const cases = [
      { name: 'unavailable', trigger: () => dispatch({ type: 'unavailable', videoKey: 'fail-cleanup' }), expected: 'subtitleUnavailable' },
      { name: 'rate-limit', trigger: () => dispatch({ type: 'rate-limit', videoKey: 'fail-cleanup' }), expected: 'subtitleSourceRateLimit' },
      { name: 'source-error', trigger: () => dispatch({ type: 'source-error', videoKey: 'fail-cleanup', reason: 'no-response' }), expected: 'subtitleNoResponse' },
      { name: 'parse-error', trigger: () => dispatch({ type: 'source', videoKey: 'fail-cleanup', trackKey: 'en:manual', platform: 'youtube', text: 'not-valid', attemptId: 1 }), expected: 'subtitleParseFailed' },
      { name: 'timeout', trigger: () => { const t = timers.find(item => item.delay === 12000 && !cancelledTimers.has(item.id)); assert.ok(t); t.fn(); }, expected: 'subtitleUnavailable' },
    ];
    for (const item of cases) {
      timers = [];
      cancelledTimers.clear();
      posted.length = 0;
      const tracks = Object.assign(new EventTarget(), { length: 0, [Symbol.iterator]: function* () {} });
      const video = Object.assign(new EventTarget(), { currentTime: 0, paused: true, playbackRate: 1, textTracks: tracks });
      const ctrl = createSubtitleController({
        video, container: { setAttribute() {}, removeAttribute() {}, append() {} }, anchor: null, cc: null, nativeSelector: '',
        meta: { platform: 'youtube', videoKey: 'fail-cleanup', title: 'Test', channel: '' },
      });
      controllers.push(ctrl);
      const port = clientPorts.at(-1);
      port.onMessage.fire({ type: 'ready', settings: { languages: { target: 'zh-CN' }, displayMode: 'bilingual', messages: {} } });
      ctrl.enable();
      port.onMessage.fire({ type: 'source', key: 'youtube:fail-cleanup:v3', sources: [] });
      port.onMessage.fire({ type: 'source:lease', key: 'youtube:fail-cleanup:v3', granted: false });
      const pollTimer = timers.find(t => t.delay === 700 && !cancelledTimers.has(t.id));
      const acquireTimer = timers.find(t => t.delay === 12000 && !cancelledTimers.has(t.id));
      assert.ok(pollTimer && acquireTimer, item.name + ' should schedule poll and timeout');
      item.trigger();
      assert.equal(ctrl.state.enabled, false, item.name + ' should disable enabled');
      assert.equal(ctrl.state.busy, false, item.name + ' should clear busy');
      assert.equal(ctrl.state.status, item.expected, item.name + ' should keep error status');
      assert.ok(cancelledTimers.has(pollTimer.id), item.name + ' should clear poll timer');
      assert.ok(cancelledTimers.has(acquireTimer.id), item.name + ' should clear acquire timeout');
      assert.ok(posted.some(m => m.type === 'restore' && m.videoKey === 'fail-cleanup'), item.name + ' should release takeover');
      // 再次点击可重新开启获取
      ctrl.click({ isTrusted: true });
      assert.equal(ctrl.state.enabled, true, item.name + ' should allow retry on click');
      assert.equal(ctrl.state.status, 'subtitleAcquiring');
      ctrl.dispose();
    }
    console.log('Acquire failure cleanup checks passed: unified stop/release/timer cleanup and status retention across unavailable, 429, source-error, parse-error and 12s timeout.');
  } finally {
    controllers.forEach(c => { try { c.dispose(); } catch {} });
    global.window = realWindow; global.document = realDocument; global.location = realLocation;
    browser.runtime.connect = realConnect; global.MutationObserver = realMutation;
    global.requestAnimationFrame = realRaf; global.cancelAnimationFrame = realCancelRaf;
    global.setTimeout = realSetTimeout; global.clearTimeout = realClearTimeout;
    global.setInterval = realSetInterval; global.clearInterval = realClearInterval;
  }
}
async function checkPauseScheduling() {
  const realDocument = global.document;
  try {
    global.document = new EventTarget();
    document.hidden = false;
    modules.delete(path.resolve(root, 'features/subtitles/scheduler.ts'));
    const { createSubtitleScheduler } = load('features/subtitles/scheduler.ts');
    const cue = (id, startMs, endMs, text = 'Line') => ({ id: String(id), startMs, endMs, text });
    const base = {
      type: 'translate', requestId: 'pause', revision: 1,
      meta: { platform: 'youtube', videoKey: 'pause-test', title: '', channel: '' },
      source: { trackKey: 'en:manual', language: 'en' }, target: 'zh-CN', items: [],
    };
    const reply = (port, items) => port.onMessage.fire({
      type: 'completed', requestId: port.request.requestId, revision: base.revision,
      result: { items: items.map(c => ({ id: c.id, translation: '译:' + c.id })), cached: 0, missingIds: [] },
    });

    // 1. 当前块在 10s 暂停保留 + 完成后不预取 + 原地恢复不重复请求
    const startPorts = ports.length;
    const video = Object.assign(new EventTarget(), { currentTime: 10, paused: false, playbackRate: 1 });
    const accepted = [], errors = [];
    const chunks = [[cue(0, 0, 60000)], [cue(1, 60000, 120000)], [cue(2, 120000, 180000)]];
    const s1 = createSubtitleScheduler(video, base, chunks, items => accepted.push(...items), error => errors.push(error));
    const p0 = ports.at(-1);
    video.paused = true; video.dispatchEvent(new Event('pause'));
    assert.ok(!p0.closed, '当前块在途请求暂停时应保留');
    reply(p0, p0.request.items);
    assert.deepEqual(accepted.map(i => i.id), ['0']);
    assert.equal(ports.length, startPorts + 1, '暂停状态下完成后不应预取下一块');
    video.paused = false; video.dispatchEvent(new Event('play'));
    assert.equal(ports.length, startPorts + 1, '原地恢复播放不应重复请求已完成当前块');

    // 2. 预取块暂停取消 + 迟到完成/断开消息不影响状态与新请求
    video.currentTime = 45; video.dispatchEvent(new Event('timeupdate'));
    assert.equal(ports.length, startPorts + 2);
    const prefetchPort = ports.at(-1);
    assert.equal(prefetchPort.request.items[0].id, '1');
    video.paused = true; video.dispatchEvent(new Event('pause'));
    assert.ok(prefetchPort.closed, '暂停时仍在预取的后续块应取消');
    assert.equal(errors.length, 0);
    reply(prefetchPort, prefetchPort.request.items);
    prefetchPort.onDisconnect.fire();
    assert.deepEqual(accepted.map(i => i.id), ['0'], '取消后的迟到完成消息不应回填');
    assert.equal(errors.length, 0, '取消后的迟到断开不应记录错误');

    // 3. 预取块已成为当前块时暂停保留；接近块尾暂停完成不预取块 2，恢复播放直接预取块 2 且不重复块 1
    video.paused = false; video.dispatchEvent(new Event('play'));
    assert.equal(ports.length, startPorts + 3);
    const promotedPort = ports.at(-1);
    assert.equal(promotedPort.request.items[0].id, '1');
    reply(prefetchPort, prefetchPort.request.items);
    assert.ok(!promotedPort.closed, '旧预取迟到消息不应影响新的在途请求');
    video.currentTime = 110; video.paused = true; video.dispatchEvent(new Event('pause'));
    assert.ok(!promotedPort.closed, '已进入块 1 播放范围的预取请求暂停时应保留');
    reply(promotedPort, promotedPort.request.items);
    assert.deepEqual(accepted.map(i => i.id), ['0', '1']);
    assert.equal(ports.length, startPorts + 3, '块 1 接近结尾暂停完成后不应预取块 2');
    video.paused = false; video.dispatchEvent(new Event('play'));
    assert.equal(ports.length, startPorts + 4, '恢复播放后在块 1 结尾窗口内应发起块 2 预取');
    assert.equal(ports.at(-1).request.items[0].id, '2', '恢复播放不应重复请求块 1');
    s1.stop();

    // 4. 精确边界 endMs === time 保持选中前一块
    const bVideo = Object.assign(new EventTarget(), { currentTime: 60, paused: false, playbackRate: 1 });
    const sBoundary = createSubtitleScheduler(bVideo, base, [[cue(0, 0, 60000)], [cue(1, 60000, 120000)]], () => {}, () => {});
    const bPort0 = ports.at(-1);
    assert.equal(bPort0.request.items[0].id, '0');
    bVideo.paused = true; bVideo.dispatchEvent(new Event('pause'));
    assert.ok(!bPort0.closed, '恰好位于块 0 结束时间时应仍视为当前块 0');
    reply(bPort0, bPort0.request.items);
    bVideo.paused = false; bVideo.dispatchEvent(new Event('play'));
    const bPort1 = ports.at(-1);
    assert.equal(bPort1.request.items[0].id, '1');
    bVideo.paused = true; bVideo.dispatchEvent(new Event('pause'));
    assert.ok(bPort1.closed, '恰好位于块 0 结束时间时块 1 仍视为预取并取消');
    sBoundary.stop();

    // 5a. 首次 8 条小批：暂停位置在覆盖范围内，保留并回填，暂停不续发，恢复只请求剩余条目
    const large0 = Array.from({ length: 35 }, (_, i) => cue(i, i * 1000, (i + 1) * 1000));
    const large1 = [cue(99, 40000, 45000)];
    const urgentAccepted = [];
    const video2 = Object.assign(new EventTarget(), { currentTime: 0, paused: false, playbackRate: 1 });
    const beforeUrgent = ports.length;
    const s2 = createSubtitleScheduler(video2, base, [large0, large1], items => urgentAccepted.push(...items), () => {});
    const urgentPort = ports.at(-1);
    assert.equal(urgentPort.request.items.length, 8);
    video2.currentTime = 2; video2.paused = true; video2.dispatchEvent(new Event('pause'));
    assert.ok(!urgentPort.closed, '首次 8 条小批暂停时应保留');
    reply(urgentPort, urgentPort.request.items);
    assert.ok(urgentAccepted.some(item => item.id === '2'), '暂停位置所需字幕应正常回来');
    assert.equal(ports.length, beforeUrgent + 1, '暂停完成后不应继续发块内剩余条目');
    video2.paused = false; video2.dispatchEvent(new Event('play'));
    assert.equal(ports.length, beforeUrgent + 2);
    const restIds = ports.at(-1).request.items.map(c => c.id);
    assert.ok(!restIds.includes('2') && restIds.length === 27, '恢复播放应只请求未交付的剩余条目');
    s2.stop();

    // 5b. 首次 8 条小批：播过第 8 条后仍在块 0 内暂停，保留前 8 条且不补发，恢复后再请求剩余条目
    const lateAccepted = [];
    const video3 = Object.assign(new EventTarget(), { currentTime: 0, paused: false, playbackRate: 1 });
    const beforeLate = ports.length;
    const s3 = createSubtitleScheduler(video3, base, [large0, large1], items => lateAccepted.push(...items), () => {});
    const latePort = ports.at(-1);
    assert.equal(latePort.request.items.length, 8);
    video3.currentTime = 9; video3.paused = true; video3.dispatchEvent(new Event('pause'));
    assert.ok(!latePort.closed, '仍在当前块 0 内暂停时应保留在途小批');
    reply(latePort, latePort.request.items);
    assert.equal(lateAccepted.length, 8);
    assert.equal(ports.length, beforeLate + 1, '暂停期间不补发 9s 所在剩余条目');
    video3.paused = false; video3.dispatchEvent(new Event('play'));
    assert.equal(ports.length, beforeLate + 2);
    assert.equal(ports.at(-1).request.items[0].id, '8', '恢复播放后从暂停位置对应条目继续请求');
    s3.stop();

    console.log('Pause scheduling checks passed: keep current chunk, cancel prefetch with late messages, promote prefetch without block-2 prefetch, boundary endMs===time, and initial 8-cue batch (in-range & past-8th).');
  } finally {
    global.document = realDocument;
  }
}
async function checkYouTubeTrackSelection() {
  async function runCase({ videoId, tracks, currentTrack, playerResponse, requested, ccPressed = 'false', waitMs = 150, fetchOnSelect = () => true }) {
    const listeners = [];
    const chosen = [];
    const catalogs = [];
    const sources = [];
    let unloaded = 0;
    const player = {
      getVideoData: () => ({ video_id: videoId }),
      loadModule() {},
      unloadModule() { unloaded++; },
      getPlayerResponse: typeof playerResponse === 'function' ? playerResponse : () => playerResponse,
      getOption(module, option) {
        if (option === 'track') return typeof currentTrack === 'function' ? currentTrack() : currentTrack;
        if (option === 'tracklist') return tracks;
        return undefined;
      },
      setOption(module, option, value) {
        if (option !== 'track') return;
        chosen.push(value);
        if (!fetchOnSelect(chosen.length, value)) return;
        const kind = value.kind ? `&kind=${value.kind}` : '';
        window.fetch(`https://www.youtube.com/api/timedtext?v=${videoId}&lang=${value.languageCode}${kind}`);
      },
    };
    global.location = { origin: 'https://www.youtube.com', hostname: 'www.youtube.com', pathname: '/watch', search: `?v=${videoId}`, href: `https://www.youtube.com/watch?v=${videoId}` };
    global.window = {
      fetch: async () => ({ status: 200, clone: () => ({ text: async () => '{"events":[{"tStartMs":0,"dDurationMs":1000,"segs":[{"utf8":"Hi"}]}]}' }) }),
      postMessage: message => {
        if (message.type === 'catalog') catalogs.push(message.tracks);
        if (message.type === 'source') {
          sources.push(message);
          listeners.forEach(fn => fn({ source: window, origin: location.origin, data: { protocol: 'wuji:subtitles:v1', type: 'source-result', videoKey: message.videoKey, trackKey: message.trackKey, attemptId: message.attemptId, valid: true } }));
        }
      },
      addEventListener: (name, fn) => { if (name === 'message') listeners.push(fn); },
    };
    global.document = {
      querySelector: selector => selector === '#movie_player' ? player : { getAttribute: () => ccPressed, click() {} },
      querySelectorAll: s => s.includes('#movie_player') ? [player] : [],
    };
    global.XMLHttpRequest = class { open() {} send() {} };
    global.defineContentScript = config => config.main();
    modules.delete(path.resolve(root, 'entrypoints/video-subtitle-hook.content.ts'));
    load('entrypoints/video-subtitle-hook.content.ts');
    listeners.forEach(fn => fn({
      source: window,
      origin: location.origin,
      data: { protocol: 'wuji:subtitles:v1', type: 'acquire', videoKey: videoId, ...(requested ? { trackKey: requested } : {}) },
    }));
    await new Promise(resolve => setTimeout(resolve, waitMs));
    const restore = () => listeners.forEach(fn => fn({
      source: window,
      origin: location.origin,
      data: { protocol: 'wuji:subtitles:v1', type: 'restore', videoKey: videoId },
    }));
    return { chosen, catalogs, sources, restore, getUnloaded: () => unloaded };
  }

  const tracks = [
    { languageCode: 'ar', displayName: 'Arabic' },
    { languageCode: 'en', kind: 'asr', displayName: 'English (auto)' },
    { languageCode: 'ja', kind: 'asr', displayName: 'Japanese (auto)' },
    { languageCode: 'ja', displayName: 'Japanese' },
  ];

  // 1. 用户明确选轨优先
  const c1 = await runCase({ videoId: 'yt-sel-1', tracks, currentTrack: { languageCode: 'en', kind: 'asr' }, requested: 'ja:asr' });
  assert.equal(c1.chosen[0].languageCode, 'ja'); assert.equal(c1.chosen[0].kind, 'asr');

  // 2. 沿用播放器当前有效轨（含 ASR，不另挑首个人工轨 ar）
  const c2 = await runCase({ videoId: 'yt-sel-2', tracks, currentTrack: { languageCode: 'en', kind: 'asr' } });
  assert.equal(c2.chosen[0].languageCode, 'en'); assert.equal(c2.chosen[0].kind, 'asr');

  // 3. 当前轨带官方机翻时沿用底层原轨并彻底删除 translationLanguage
  const originalTlang = { languageCode: 'ja', kind: 'asr', vss_id: 'a.ja', translationLanguage: { languageCode: 'zh-Hans' } };
  const c3 = await runCase({ videoId: 'yt-sel-3', tracks, currentTrack: originalTlang });
  assert.equal(c3.chosen[0].languageCode, 'ja'); assert.equal(c3.chosen[0].kind, 'asr');
  assert.equal('translationLanguage' in c3.chosen[0], false);
  assert.equal(originalTlang.translationLanguage.languageCode, 'zh-Hans');

  // 4. 无当前轨时按播放器明确默认关联轨选轨，同语言内人工优先于 ASR
  const c4 = await runCase({
    videoId: 'yt-sel-4',
    tracks,
    currentTrack: {},
    playerResponse: {
      captions: {
        playerCaptionsTracklistRenderer: {
          defaultAudioTrackIndex: 0,
          audioTracks: [{ defaultCaptionTrackIndex: 1 }],
          captionTracks: [{ languageCode: 'ar' }, { languageCode: 'ja', kind: 'asr' }],
        },
      },
    },
  });
  assert.equal(c4.chosen[0].languageCode, 'ja'); assert.equal(c4.chosen[0].kind, undefined);

  // 5. 无当前轨且 getPlayerResponse 抛错时安全兜底（人工优先于 ASR）
  const c5 = await runCase({
    videoId: 'yt-sel-5',
    tracks,
    currentTrack: undefined,
    playerResponse: () => { throw new Error('unavailable'); },
  });
  assert.equal(c5.chosen[0].languageCode, 'ar'); assert.equal(c5.chosen[0].kind, undefined);

  // 6. 空 tracklist 回退 renderer.captionTracks，保留原生当前轨字段并删除 translationLanguage，兼容 name.runs
  const autoTranslated = { languageCode: 'en', kind: 'asr', vss_id: 'a.en', is_translateable: true, translationLanguage: { languageCode: 'zh-Hans' } };
  const c6 = await runCase({
    videoId: 'yt-sel-6',
    tracks: [],
    currentTrack: autoTranslated,
    playerResponse: {
      captions: {
        playerCaptionsTracklistRenderer: {
          defaultAudioTrackIndex: 0,
          audioTracks: [{ defaultCaptionTrackIndex: 0 }],
          captionTracks: [{ languageCode: 'en', kind: 'asr', vssId: 'a.en', name: { runs: [{ text: 'English' }, { text: ' (auto-generated)' }] } }],
        },
      },
    },
  });
  assert.equal(c6.chosen[0].languageCode, 'en'); assert.equal(c6.chosen[0].kind, 'asr');
  assert.equal(c6.chosen[0].is_translateable, true);
  assert.equal('translationLanguage' in c6.chosen[0], false);
  assert.equal(autoTranslated.translationLanguage.languageCode, 'zh-Hans');
  assert.equal(c6.catalogs[0][0].label, 'English (auto-generated)');
  assert.equal(c6.sources.length, 1);

  // 7. 原生字幕最初已开启且 saved.track 为 {} 时改读并补记副本；restore 恢复完整机翻轨且不误调 unloadModule
  let trackCalls = 0;
  const liveFr = { languageCode: 'fr', kind: 'asr', vss_id: 'a.fr', translationLanguage: { languageCode: 'zh-Hans' } };
  const c7 = await runCase({
    videoId: 'yt-sel-7',
    tracks: [],
    ccPressed: 'true',
    currentTrack: () => ++trackCalls === 1 ? {} : liveFr,
    playerResponse: { captions: { playerCaptionsTracklistRenderer: {} } },
  });
  assert.equal(c7.chosen[0].languageCode, 'fr'); assert.equal('translationLanguage' in c7.chosen[0], false);
  // 模拟外部原地改动 liveFr，验证已保存副本不受污染
  liveFr.languageCode = 'mutated';
  liveFr.translationLanguage.languageCode = 'mutated';
  c7.restore();
  assert.equal(c7.chosen.length, 2);
  assert.equal(c7.chosen[1].languageCode, 'fr');
  assert.equal(c7.chosen[1].translationLanguage.languageCode, 'zh-Hans');
  assert.equal(c7.getUnloaded(), 0);

  // 8. 首次切轨后仍处于机翻状态时，ticks >= 7 有限补选一次并拿到原字幕
  let liveTranslated = { languageCode: 'en', kind: 'asr', vss_id: 'a.en', translationLanguage: { languageCode: 'zh-Hans' } };
  const c8 = await runCase({
    videoId: 'yt-sel-8',
    tracks: [],
    ccPressed: 'true',
    currentTrack: () => liveTranslated,
    playerResponse: { captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', kind: 'asr', vssId: 'a.en', name: { simpleText: 'English (auto-generated)' } }] } } },
    fetchOnSelect: count => {
      if (count === 1) return false;
      liveTranslated = { languageCode: 'en', kind: 'asr', vss_id: 'a.en' };
      return true;
    },
    waitMs: 1850,
  });
  assert.equal(c8.chosen.length, 2);
  assert.equal('translationLanguage' in c8.chosen[1], false);
  assert.equal(c8.sources.length, 1);

  // 9. 原生字幕最初已开启但始终读不到有效轨道时，restore 不传入 {} 且不误调 unloadModule
  const c9 = await runCase({
    videoId: 'yt-sel-9',
    tracks: [],
    ccPressed: 'true',
    currentTrack: {},
    playerResponse: { captions: { playerCaptionsTracklistRenderer: {} } },
  });
  assert.equal(c9.chosen.length, 0);
  c9.restore();
  assert.equal(c9.chosen.length, 0);
  assert.equal(c9.getUnloaded(), 0);

  console.log('YouTube track selection checks passed: explicit, current track, empty tracklist fallback, delete tlang, empty saved.track restore, name.runs and bounded reselect.');
}
setTimeout(()=>checkLongCaptionPipeline().then(()=>checkPreferencesAndSettingsInvalidation()).then(()=>checkBilibiliRouteAndCdn()).then(()=>checkVisibilityProbeAndRaf()).then(()=>checkAcquireFailureCleanup()).then(()=>checkPauseScheduling()).then(()=>checkYouTubeTrackSelection()).catch(error=>{console.error(error);process.exitCode=1;}),2200);
