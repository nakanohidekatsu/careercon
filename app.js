(function(){
"use strict";
const $=id=>document.getElementById(id);
const PAST=[
 {name:"佐藤美咲",age:41,theme:"異動・昇進の不安",attr:"正社員"},
 {name:"高橋健一",age:59,theme:"定年後",attr:"正社員"}
];
const ATTRS=["正社員","非正規（契約・派遣・パート）","求職中","学生","主婦・主夫"];
const THEMES=["転職迷い","異動・昇進の不安","定年後","復職・両立","就活","人間関係","リスキリング"];
const AGES=[20,30,40,50,60];

/* ---------- local storage ---------- */
function lsGet(k,d){try{const v=localStorage.getItem(k);return v===null?d:v}catch(e){return d}}
function lsSet(k,v){try{localStorage.setItem(k,v)}catch(e){}}

let S=freshState();
function freshState(){return {mode:"A",deep:false,phase:"setup",kase:null,startedAt:null,rpStart:null,rp:[],oral:[],oralCount:0,md:"",fname:""}}
function store(){lsSet("cc-voice-state",JSON.stringify(S))}
function load(){try{return JSON.parse(lsGet("cc-voice-state","null"))}catch(e){return null}}
function hist(){try{return JSON.parse(lsGet("cc-voice-hist","[]"))}catch(e){return []}}
function addHist(k){const h=hist();h.push({name:k.name,age:k.age,theme:k.theme,attr:k.attr});lsSet("cc-voice-hist",JSON.stringify(h.slice(-20)))}

/* ---------- Claude API（Anthropic公式SDKをブラウザから直接呼び出し） ---------- */
const SDK_URL="https://esm.sh/@anthropic-ai/sdk";
const DEFAULT_MODELS=["claude-opus-5-5","claude-sonnet-5-5","claude-haiku-5-5"];
const FALLBACK_MODELS=/^claude-(opus|sonnet)-5-5$/; // サーバー側の拒否時フォールバックに対応するモデル
function apiKey(){return lsGet("cc-claude-key","").trim()}
let AnthropicSDK=null,client=null,clientKey="";
async function getClient(){
  const key=apiKey();
  if(!key)throw {code:"no_key"};
  if(!AnthropicSDK){
    try{AnthropicSDK=(await import(SDK_URL)).default}catch(e){throw {code:"sdk_load"}}
  }
  if(!client||clientKey!==key){
    client=new AnthropicSDK({apiKey:key,dangerouslyAllowBrowser:true});clientKey=key;
  }
  return client;
}
function fillModels(list){
  for(const [id,key,def] of [["mFast","cc-claude-model-fast","claude-opus-5-5"],["mDeep","cc-claude-model-deep","claude-opus-5-5"]]){
    const sel=$(id),saved=lsGet(key,def);
    const all=[...new Set([saved,...list])];
    sel.innerHTML=all.map(m=>`<option value="${esc(m)}">${esc(m)}</option>`).join("");
    sel.value=saved;
    sel.onchange=()=>lsSet(key,sel.value);
  }
}
function modelFor(tierName){return tierName==="complex"?$("mDeep").value:$("mFast").value}
const EFFORT={quick:"low",default:"medium",complex:"high"};

/* Claudeのmessagesは user / assistant が交互で、先頭は user */
function mergeTurns(turns){
  const out=[];
  for(const t of turns){
    const role=t.role==="assistant"?"assistant":"user";
    if(out.length&&out[out.length-1].role===role)out[out.length-1].content+="\n"+t.content;
    else out.push({role,content:t.content});
  }
  if(!out.length||out[0].role!=="user")out.unshift({role:"user",content:"（面談を始めてください）"});
  return out;
}
function toErr(e){
  if(e&&e.code&&!(AnthropicSDK&&e instanceof AnthropicSDK.APIError))return e;
  const A=AnthropicSDK,msg=(e&&e.message)||"";
  if(A){
    if(e instanceof A.AuthenticationError||e instanceof A.PermissionDeniedError)return {code:"bad_key",message:msg};
    if(e instanceof A.NotFoundError)return {code:"no_model",message:msg};
    if(e instanceof A.RateLimitError)return {code:"rate_limited",message:msg};
    if(e instanceof A.APIConnectionError)return {code:"network",message:msg};
    if(e instanceof A.APIError){
      if(/credit balance/i.test(msg))return {code:"no_credit",message:msg};
      if(e.status===529||e.status>=500)return {code:"overloaded",message:msg};
      return {code:"http_"+(e.status||"error"),message:msg};
    }
  }
  return {code:"error",message:msg};
}
/* ai(input, opts) — input: 文字列 or {system, turns:[{role:"user"|"assistant",content}]}
   opts: {modelTier:"quick"|"default"|"complex", schema:JSON Schema, onText:fn} → {text, truncated} */
async function ai(input,opts={}){
  const c=await getClient();
  const tierName=opts.modelTier||"default";
  const model=modelFor(tierName);
  const params={model,max_tokens:tierName==="complex"?64000:16000,
    messages:typeof input==="string"?[{role:"user",content:input}]:mergeTurns(input.turns),
    output_config:{effort:EFFORT[tierName]||"medium"}};
  if(typeof input!=="string"&&input.system)params.system=input.system;
  if(opts.schema)params.output_config.format={type:"json_schema",schema:opts.schema};
  if(FALLBACK_MODELS.test(model)){params.betas=["server-side-fallback-2026-07-01"];params.fallbacks="default"}
  const run=async p=>{
    let text="";
    const stream=c.beta.messages.stream(p);
    for await(const ev of stream){
      if(ev.type==="content_block_delta"&&ev.delta.type==="text_delta"){
        text+=ev.delta.text;
        if(opts.onText&&!opts.schema)opts.onText({text});
      }
    }
    const msg=await stream.finalMessage();
    if(msg.stop_reason==="refusal")throw {code:"blocked"};
    return {text,truncated:msg.stop_reason==="max_tokens"};
  };
  let r;
  try{r=await run(params)}
  catch(e){
    // 新しめの指定（フォールバック・構造化出力）を受け付けない場合は外して再試行
    if(AnthropicSDK&&e instanceof AnthropicSDK.BadRequestError&&(params.fallbacks||params.output_config.format)){
      const p={...params,output_config:{effort:params.output_config.effort}};delete p.fallbacks;delete p.betas;
      try{r=await run(p)}catch(e2){throw toErr(e2)}
    }else throw toErr(e);
  }
  if(!r.text.trim())throw {code:"empty"};
  return r;
}
ai.json=async(prompt,schema,opts={})=>{
  const {text}=await ai(prompt,{...opts,schema});
  const t=text.replace(/^```(?:json)?\s*/i,"").replace(/```\s*$/,"").trim();
  try{return JSON.parse(t)}catch(e){throw {code:"invalid_json"}}
};

/* ---------- 設定パネル ---------- */
function keyStateText(){$("keyState").textContent=apiKey()?"　✓ 設定済み":"　未設定（最初に設定してください）"}
$("apiKey").value=apiKey();
keyStateText();
if(!apiKey())$("cfg").open=true;
fillModels(DEFAULT_MODELS);
$("saveKey").onclick=()=>{lsSet("cc-claude-key",$("apiKey").value.trim());keyStateText();$("cfgNote").textContent=apiKey()?"保存しました。":"キーを消しました。";$("setupErr").hidden=true};
$("listModels").onclick=async()=>{
  if(!apiKey()){$("cfgNote").textContent="先にAPIキーを保存してください。";return}
  $("cfgNote").textContent="取得中…";
  try{
    const c=await getClient();const ms=[];
    try{for await(const m of c.models.list())ms.push(m.id)}catch(e){throw toErr(e)}
    fillModels([...new Set([...DEFAULT_MODELS,...ms])]);
    $("cfgNote").textContent=`${ms.length}件のモデルを読み込みました。キーは有効です。`;
  }catch(e){$("cfgNote").textContent=errText(e)}
};

/* ---------- speech synthesis ---------- */
const synth=window.speechSynthesis||null;
let voices=[];
function loadVoices(){
  if(!synth)return;
  voices=synth.getVoices().filter(v=>/^ja/i.test(v.lang));
  const sel=$("voice"),cur=sel.value;
  sel.innerHTML='<option value="">（自動：相談者の性別に合わせる）</option>'+voices.map(v=>`<option value="${esc(v.name)}">${esc(v.name)}</option>`).join("");
  sel.value=cur||lsGet("cc-voice-name","");
}
if(synth){loadVoices();synth.onvoiceschanged=loadVoices}
const MALE=/otoya|hattori|ichiro|keita|daichi|male|男/i, FEMALE=/kyoko|o-ren|haruka|ayumi|nanami|sayaka|female|女/i;
function pickVoice(gender){
  const name=$("voice").value;
  if(name)return voices.find(v=>v.name===name)||null;
  if(!voices.length)return null;
  const re=gender==="男性"?MALE:gender==="女性"?FEMALE:null;
  return (re&&voices.find(v=>re.test(v.name)))||voices[0];
}
function cleanForSpeech(t){return t.replace(/[（(][^）)]{0,30}[）)]/g,"").replace(/[#*_>`|]/g,"").trim()}
function speak(text,gender){
  if(!synth||!text)return;
  synth.cancel();
  const u=new SpeechSynthesisUtterance(cleanForSpeech(text));
  u.lang="ja-JP";u.rate=parseFloat($("rate").value)||1;
  const v=pickVoice(gender);if(v)u.voice=v;
  if(gender==="男性"&&!$("voice").value&&!(v&&MALE.test(v.name)))u.pitch=0.8;
  synth.speak(u);
}
function unlockSpeech(){if(!synth)return;try{const u=new SpeechSynthesisUtterance(" ");u.volume=0;synth.speak(u)}catch(e){}}
$("stopSpeak").onclick=()=>synth&&synth.cancel();
$("voice").onchange=()=>lsSet("cc-voice-name",$("voice").value);
$("rate").value=lsGet("cc-voice-rate","1.05");
$("rate").onchange=()=>lsSet("cc-voice-rate",$("rate").value);
$("testVoice").onclick=()=>speak("はい、よろしくお願いします。今日はちょっと、仕事のことで相談したくて。", S.kase?S.kase.gender:"");

/* ---------- speech recognition ---------- */
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
let rec=null,recBase="";
if(SR){$("micBtn").hidden=false}
$("micBtn").onclick=()=>{
  if(rec){rec.stop();return}
  try{
    synth&&synth.cancel();
    rec=new SR();rec.lang="ja-JP";rec.interimResults=true;rec.continuous=true;
    recBase=$("input").value;
    rec.onresult=e=>{let t="";for(const r of e.results)t+=r[0].transcript;$("input").value=recBase+t};
    rec.onerror=e=>{
      if(e.error==="not-allowed"||e.error==="service-not-allowed"||e.error==="audio-capture"){
        $("micBtn").hidden=true;
        hint("マイクが使えませんでした。ブラウザのマイク許可を確認するか、キーボードの🎤で話してください。");
      }
    };
    rec.onend=()=>{rec=null;$("micBtn").classList.remove("live")};
    rec.start();$("micBtn").classList.add("live");
  }catch(e){rec=null;$("micBtn").hidden=true;hint("マイクが使えませんでした。キーボードの🎤で話してください。")}
};
function hint(t){$("dockHint").textContent=t}

/* ---------- UI helpers ---------- */
function seg(a,b,onA){$(a).setAttribute("aria-pressed",String(onA));$(b).setAttribute("aria-pressed",String(!onA))}
$("modeA").onclick=()=>{S.mode="A";seg("modeA","modeB",true)};
$("modeB").onclick=()=>{S.mode="B";seg("modeA","modeB",false)};
$("fast").onclick=()=>{S.deep=false;seg("fast","deep",true);store()};
$("deep").onclick=()=>{S.deep=true;seg("fast","deep",false);store()};
function tier(){return S.deep?"default":"quick"}

function esc(s){return String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function addMsg(kind,who,text,speakable){
  const d=document.createElement("div");d.className="msg "+kind;
  d.innerHTML=(who?`<span class="who">${esc(who)}</span>`:"")+`<span class="tx">${esc(text)}</span>`;
  if(speakable){const b=document.createElement("button");b.className="re";b.textContent="もう一度聞く";b.onclick=()=>speak(text,kind==="ai"&&S.mode==="A"?S.kase.gender:"");d.appendChild(b)}
  $("log").appendChild(d);d.scrollIntoView({block:"end",behavior:"smooth"});return d;
}
function thinking(){const d=addMsg("sys","","考えています…");d.classList.add("thinking");return d}
function errText(e){
  const c=e&&e.code;
  if(c==="no_key")return "Claude APIキーが未設定です。上の「AIの設定」で保存してください。";
  if(c==="bad_key")return "APIキーが正しくないか、使えない状態です。「AIの設定」で確認してください。";
  if(c==="no_credit")return "Claude APIのクレジット残高が足りません。Claude Console（platform.claude.com）の Billing でクレジットを追加してください。";
  if(c==="no_model")return "選んだモデルが見つかりません。「モデル一覧を取得」から選び直してください。";
  if(c==="rate_limited")return "利用の上限に達したか、混み合っています。1分ほど待ってからもう一度送信してください。";
  if(c==="overloaded")return "Claude側が混み合っています。少し待ってからもう一度送信してください。";
  if(c==="network")return "通信できませんでした。ネット接続を確認してもう一度送信してください。";
  if(c==="sdk_load")return "Claudeの部品（SDK）を読み込めませんでした。ネット接続を確認してページを再読み込みしてください。";
  if(c==="blocked")return "Claudeが安全上の理由で応答を止めました。言い回しを変えてもう一度送信してください。";
  if(c==="invalid_json")return "ケースの形式が崩れました。もう一度「開始」を押してください。";
  return "応答を受け取れませんでした（"+(c||"error")+(e&&e.message?"："+e.message.slice(0,120):"")+"）。もう一度送信してください。";
}

function jst(d){
  const p=new Intl.DateTimeFormat("ja-JP",{timeZone:"Asia/Tokyo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}).formatToParts(new Date(d));
  const g=t=>p.find(x=>x.type===t).value;return {date:`${g("year")}-${g("month")}-${g("day")}`,hm:`${g("hour")}${g("minute")}`,hmc:`${g("hour")}:${g("minute")}`};
}

/* ---------- rendering ---------- */
function renderCase(){
  const k=S.kase,box=$("caseBox");if(!k){box.hidden=true;return}
  let role="";
  if(S.mode==="B"){
    role=`<div class="role"><h3>あなたが演じる相談者の設定（モードB）</h3>
    <div><b>表面の訴え：</b>${esc(k.surface)}</div><div><b>本音（主訴）：</b>${esc(k.chief)}</div>
    <div><b>背景：</b>${esc(k.background)}</div><div class="note">本音は、信頼できると感じ、うまく聞かれた時だけ話してください。</div></div>`;
  }
  box.innerHTML=`<div class="card"><div class="ttl">受 検 票</div><span class="stamp">モード${S.mode}</span>
   <dl><dt>相談者</dt><dd>${esc(k.name)}さん（${esc(k.age)}歳・${esc(k.gender)}）</dd>
   <dt>職業</dt><dd>${esc(k.occupation)}</dd><dt>相談の概要</dt><dd>${esc(k.card)}</dd></dl></div>${role}`;
  box.hidden=false;
}
function renderPhase(){
  document.querySelectorAll("#phases .chip").forEach(c=>c.classList.toggle("on",c.dataset.p===S.phase));
  $("statusBox").hidden=S.phase==="setup";
  $("setup").hidden=S.phase!=="setup";
  $("dock").hidden=!(S.phase==="rp"||(S.phase==="oral"&&S.mode==="A"));
  $("timeBtn").disabled=S.phase!=="rp";
  $("evalBtn").disabled=!(S.phase==="oral"||S.phase==="eval");
  $("resultBox").hidden=!S.md;
  if(S.md){$("result").textContent=S.md;$("fname").textContent=S.fname}
  hint(S.phase==="rp"?(S.mode==="A"?"あなたはキャリコン役です。話しかけて送信してください。":"あなたは相談者役です。キャリコン（AI）の問いかけに答えてください。")
      :S.phase==="oral"?"試験官の質問に答えて送信してください。":"");
}
function renderLog(){
  $("log").innerHTML="";
  const cl=S.mode==="A"?"相談者":"キャリコン（AI）", me=S.mode==="A"?"あなた（キャリコン）":"あなた（相談者）";
  for(const t of S.rp)addMsg(t.role==="me"?"me":"ai",t.role==="me"?me:cl,t.text,t.role!=="me");
  if(S.phase==="oral"||S.phase==="eval"){
    if(S.rp.length)addMsg("sys","","― 時間です。ここから口頭試問 ―");
    for(const t of S.oral)addMsg(t.role==="me"?"me":"exam",t.role==="me"?"あなた（受検者）":"試験官",t.text,t.role!=="me");
  }
}
function renderAll(){renderCase();renderLog();renderPhase()}

/* ---------- timer ---------- */
setInterval(()=>{
  if(S.phase!=="rp"||!S.rpStart){if(S.phase==="setup")$("timer").textContent="15:00";return}
  const left=15*60-Math.floor((Date.now()-S.rpStart)/1000);
  const a=Math.abs(left),s=`${left<0?"+":""}${String(Math.floor(a/60)).padStart(2,"0")}:${String(a%60).padStart(2,"0")}`;
  $("timer").textContent=s;$("timer").classList.toggle("over",left<0);
},500);

/* ---------- prompts ---------- */
function caseJSON(k,full){
  const base=`氏名:${k.name} / ${k.age}歳 / ${k.gender} / 職業:${k.occupation}\n受検票の概要:${k.card}`;
  return full?base+`\n表面の訴え:${k.surface}\n主訴（本当に相談したいこと・本音）:${k.chief}\nCCとして見立てるべき問題:${k.problems}\n背景・事実:${k.background}\n話し方:${k.style}`:base;
}
function clientRules(){
  return `あなたは国家資格キャリアコンサルタント実技（面接）試験（キャリアコンサルティング協議会）の練習で、相談者役を演じます。面談開始から15分のロールプレイです。
相談者の設定（受検者には見せていない内部設定）:
${caseJSON(S.kase,true)}

相談者役のルール:
・音声で読み上げるので、1回の発話は1〜3文の話し言葉。記号、箇条書き、ト書き、括弧書きの動作説明は書かない。間は「……」で表す。
・情報は聞かれた分だけ小出しにし、自分から整理して話さない。
・本音（主訴）は、信頼関係ができ、適切に問われた時に初めて話す。
・説教、助言、決めつけには、やや心を閉ざす反応をする（口数が減る、「まあ、そうなんですけど……」など）。
・役を降りない。講評や解説はしない。キャリコンの発言への相談者の返事だけを出力する。
以下、キャリコン（受検者）の発言が順に続きます。`;
}
function ccRules(){
  return `あなたは国家資格キャリアコンサルタント実技（面接）試験の模範受検者として、キャリアコンサルタント役を演じます。面談開始から15分のロールプレイです。相談者は人間が演じます。
受検票に書かれている情報:
${caseJSON(S.kase,false)}

キャリコン役のルール:
・音声で読み上げるので、1回の発話は1〜3文の話し言葉。記号や箇条書きは使わない。
・協議会の評価区分「主訴・問題の把握」「具体的展開」「傾聴」を意識した模範的な面談をする。受容・共感、感情の反映、開かれた質問、適切な要約、主訴の確認、目標の合意、方策へのつなぎを、15分の流れに沿って行う。
・質問攻めや早すぎる助言はしない。
・キャリコンとしての次の発言だけを出力する。
最初は面談の開始のあいさつから始めてください。以下、相談者の発言が続きます。`;
}
function transcript(){
  const cc=S.mode==="A"?"受検者（キャリコン）":"AI（キャリコン）", cl=S.mode==="A"?"AI（相談者）":"ユーザー（相談者）";
  return S.rp.map(t=>{const isCC=(S.mode==="A")===(t.role==="me");return `${isCC?"CC":"CL"}（${isCC?cc:cl}）：${t.text}`}).join("\n");
}
function oralText(){return S.oral.map(t=>`${t.role==="me"?"受検者":"試験官"}：${t.text}`).join("\n")}

/* ---------- JSONの形（構造化出力） ---------- */
const S_STR={type:"string"};
const CASE_SCHEMA={type:"object",additionalProperties:false,
  required:["name","age","gender","occupation","attr","theme","card","surface","chief","problems","background","style"],
  properties:{name:S_STR,age:{type:"integer"},gender:S_STR,occupation:S_STR,attr:S_STR,theme:S_STR,card:S_STR,surface:S_STR,chief:S_STR,problems:S_STR,background:S_STR,style:S_STR}};
const ORAL_SCHEMA={type:"object",additionalProperties:false,required:["items"],
  properties:{items:{type:"array",items:{type:"object",additionalProperties:false,required:["q","a"],properties:{q:S_STR,a:S_STR}}}}};

/* ---------- flow ---------- */
let busy=false;
async function newCase(){
  const h=PAST.concat(hist());
  const lastThemes=h.slice(-3).map(x=>x.theme);
  const themes=THEMES.filter(t=>!lastThemes.includes(t));
  const theme=themes[Math.floor(Math.random()*themes.length)];
  const attr=ATTRS[Math.floor(Math.random()*ATTRS.length)];
  const age=AGES[Math.floor(Math.random()*AGES.length)];
  const gender=Math.random()<.5?"男性":"女性";
  const prompt=`国家資格キャリアコンサルタント実技（面接）試験の練習用に、相談者ケースを1つ作ってください。
条件: 年代=${age}代、立場=${attr}、テーマ=${theme}、性別=${gender}。テーマと立場が不自然な組み合わせなら、テーマを活かして立場の細部を調整してよい。
過去に使ったケース（似せない）: ${h.map(x=>`${x.name}${x.age}歳 ${x.theme}`).join("、")}
内部に3層を持たせる: 表面の訴え / 主訴（本当に相談したいこと、本音） / CCとして見立てるべき問題（自己理解不足、仕事理解不足、思い込み、情報不足、意思決定の課題などから2〜4点、具体的に）。
日本語。次のJSONだけを返す:
{"name":"姓 名（漢字）","age":数値,"gender":"${gender}","occupation":"職業・立場（短く）","attr":"${attr}","theme":"${theme}",
"card":"受検票風の相談概要1〜2文（表面の訴えだけ）","surface":"表面の訴え","chief":"主訴（本音）","problems":"見立てるべき問題（①②③…で）",
"background":"家族、経歴、職場、期限などの具体的な事実（相談者が聞かれたら答える材料）","style":"話し方の特徴を一言"}`;
  return await ai.json(prompt,CASE_SCHEMA,{modelTier:"complex"});
}
async function start(){
  if(!apiKey()){$("setupErr").textContent=errText({code:"no_key"});$("setupErr").hidden=false;$("cfg").open=true;return}
  unlockSpeech();
  $("startBtn").disabled=true;$("setupErr").hidden=true;
  const mode=S.mode,deep=S.deep;S=freshState();S.mode=mode;S.deep=deep;
  $("log").innerHTML="";const th=thinking();th.querySelector(".tx").textContent="新しいケースを作っています…（数十秒かかることがあります）";
  try{
    const k=await newCase();
    if(!k||!k.name||!k.card)throw {code:"invalid_json"};
    S.kase=k;S.startedAt=Date.now();S.phase="rp";S.rpStart=Date.now();addHist(k);store();
    renderAll();
    if(S.mode==="B")await ccTurn();
  }catch(e){th.remove();$("setupErr").textContent=errText(e);$("setupErr").hidden=false}
  finally{$("startBtn").disabled=false}
}
async function clientTurn(){
  const turns=S.rp.map(t=>({role:t.role==="me"?"user":"assistant",content:t.text}));
  return await reply({system:clientRules(),turns},"ai","相談者",S.kase.gender);
}
async function ccTurn(){
  const turns=S.rp.map(t=>({role:t.role==="me"?"user":"assistant",content:t.text}));
  if(turns.length&&turns[turns.length-1].role!=="user")return;
  if(!turns.length)turns.push({role:"user",content:"（相談者が入室し、着席しました。面談を始めてください）"});
  return await reply({system:ccRules(),turns},"ai","キャリコン（AI）","");
}
async function reply(input,kind,who,gender){
  busy=true;$("sendBtn").disabled=true;
  const d=addMsg(kind,who,"…");const tx=d.querySelector(".tx");tx.classList.add("thinking");
  try{
    const {text}=await ai(input,{modelTier:tier(),onText:({text})=>{tx.classList.remove("thinking");tx.textContent=text}});
    const t=text.trim();
    S.rp.push({role:"ai",text:t});store();
    d.remove();addMsg(kind,who,t,true);speak(t,gender);
  }catch(e){d.remove();addMsg("sys","",errText(e))}
  finally{busy=false;$("sendBtn").disabled=false}
}
async function toOral(){
  if(S.phase!=="rp")return;
  synth&&synth.cancel();
  S.phase="oral";store();renderAll();
  if(S.mode==="A")await examQuestion();else await modelOral();
}
async function examQuestion(){
  busy=true;$("sendBtn").disabled=true;
  const th=thinking();
  const prompt=`あなたは国家資格キャリアコンサルタント実技試験の試験官です。15分のロールプレイが終わり、口頭試問（目安5分、4〜5問）を1問ずつ行っています。
ロールプレイ記録:
${transcript()}

ここまでの口頭試問:
${oralText()||"（まだなし）"}

質問の例: 今のロールプレイの出来は？／相談者の主訴は？／あなたが考える問題（見立て）と根拠は？／この後どう展開するか？／できたこと・できなかったこと。
受検者の直前の回答に講評はせず、次の質問を1つだけ、試験官の話し言葉で1〜2文で出してください（1問目なら「それでは口頭試問を始めます。」で始める）。
これまでに${S.oralCount}問出しています。5問出し終わっていれば、「以上で口頭試問を終わります。お疲れさまでした。」とだけ返してください。`;
  try{
    const {text}=await ai(prompt,{modelTier:tier()});
    th.remove();const t=text.trim();
    const done=/終わります/.test(t)&&S.oralCount>=4;
    if(!done)S.oralCount++;
    S.oral.push({role:"exam",text:t});store();
    addMsg("exam","試験官",t,true);speak(t,"");
    if(done){S.phase="eval";store();renderPhase();addMsg("sys","","「評価して保存」を押すと評価を作ります。")}
  }catch(e){th.remove();addMsg("sys","",errText(e))}
  finally{busy=false;$("sendBtn").disabled=false}
}
async function modelOral(){
  const th=thinking();th.querySelector(".tx").textContent="模範の口頭試問を作っています…";
  const prompt=`国家資格キャリアコンサルタント実技試験の練習です。あなた（AI）がキャリコン役を務めた15分のロールプレイの後、試験官が口頭試問を4〜5問行い、あなたが受検者として模範的に答えます。
受検票: ${caseJSON(S.kase,false)}
ロールプレイ記録:
${transcript()}
質問は「今のロールプレイの出来は？」「相談者の主訴は？」「見立てと根拠は？」「この後どう展開するか？」「できたこと・できなかったこと」から4〜5問。
次のJSONだけを返す: {"items":[{"q":"試験官の質問（話し言葉）","a":"受検者としての模範回答（話し言葉で3〜5文）"}]}`;
  try{
    const res=await ai.json(prompt,ORAL_SCHEMA,{modelTier:"complex"});
    const arr=Array.isArray(res)?res:(res.items||Object.values(res).find(Array.isArray)||[]);
    th.remove();
    for(const x of arr){S.oral.push({role:"exam",text:x.q});S.oral.push({role:"me",text:"（AI）"+x.a})}
    S.phase="eval";store();renderAll();
    speak(arr.map(x=>"試験官。"+x.q+"。受検者。"+x.a).join("。"),"");
  }catch(e){th.remove();addMsg("sys","",errText(e))}
}
async function send(){
  if(busy)return;
  const v=$("input").value.trim();if(!v)return;
  if(rec){try{rec.stop()}catch(e){}}
  synth&&synth.cancel();
  if(/^時間です[。！!]?$/.test(v)&&S.phase==="rp"){$("input").value="";return toOral()}
  if(/^評価して保存[。！!]?$/.test(v)){$("input").value="";return evaluate()}
  $("input").value="";
  if(S.phase==="rp"){
    S.rp.push({role:"me",text:v});store();
    addMsg("me",S.mode==="A"?"あなた（キャリコン）":"あなた（相談者）",v);
    if(S.mode==="A")await clientTurn();else await ccTurn();
  }else if(S.phase==="oral"&&S.mode==="A"){
    S.oral.push({role:"me",text:v});store();addMsg("me","あなた（受検者）",v);
    await examQuestion();
  }
}
const EVAL_RULES=`評価は、協議会の面接評価区分「主訴・問題の把握」「具体的展開」「傾聴」と、態度・関係構築、口頭試問での自己評価の的確さに基づく。`;
function header(){
  const t=jst(S.startedAt);
  return `日付：${t.date} ${t.hmc}（日本時間）／モード：${S.mode}（${S.mode==="A"?"受検者＝キャリコン役／AI＝相談者役":"AI＝キャリコン役／受検者＝相談者役"}）`;
}
async function evaluate(){
  if(busy)return;
  if(!(S.phase==="oral"||S.phase==="eval")){addMsg("sys","","先に「時間です」で口頭試問に進んでください。");return}
  busy=true;$("evalBtn").disabled=true;synth&&synth.cancel();
  S.phase="eval";store();renderPhase();
  const t=jst(S.startedAt);
  S.fname=`${t.date}_${t.hm}_${S.kase.name.replace(/\s/g,"")}_モード${S.mode}.md`;
  const data=`${header()}
ケース（内部設定を含む）:
${caseJSON(S.kase,true)}

ロールプレイ全記録:
${transcript()}

口頭試問全記録:
${oralText()}`;
  const partA=S.mode==="A"?`# 構成（この順・この見出しで）
- 冒頭：「# キャリコン実技 練習記録」、日付/モード/ケース概要の箇条書き、「## ケースの3層設定（開示）」を表（層｜内容）で
- 「## 総合評価結果」：合格圏/ボーダー/要努力 のどれかを太字で、一言理由
- 「## 点数」：「※練習用の配点です。協議会の公式配点・採点基準は非公開です。」と明記。表で 主訴・問題の把握 /35、具体的展開 /35、傾聴 /30、計 /100（各％付き）。各区分で40%未満なら判定欄に「⚠足切りライン未達」。表の後に態度・関係構築の短評。
- 「## 良い点」：受検者の具体的な発言を「」で引用して3つ以上
- 「## 悪い点」：同上（質問攻め、助言の早さ、要約不足、感情の見落としなど）
- 「## 改善すべき点」：次回すぐ試せる行動の形で
- 「## 口頭試問の評価」：各回答の的確さ`:`# 構成（モードB：AI＝キャリコン役の模範面談の自己解説。受検者が学ぶべき点を中心に）
- 冒頭：「# キャリコン実技 練習記録（模範面談）」、日付/モード/ケース概要の箇条書き、「## ケースの3層設定（開示）」を表で
- 「## 面談の流れ」：序盤・中盤・終盤で何をしたか
- 「## 主訴・問題の把握」「## 具体的展開」「## 傾聴」：各区分で、AIの実際の発言を「」で引用し、なぜそう応答したかを解説
- 「## 態度・関係構築」
- 「## 口頭試問の解説」`;
  const partB=S.mode==="A"?`- 「## サンプル解答」：「### 1) 改善版のロールプレイ応答例」要所5〜8往復（CC：/CL：の形、各往復の後に狙いを一言）、「### 2) 口頭試問の模範回答」各問に
- 「## 次回の重点テーマ」1〜2行`:`- 「## あなたが学ぶべきポイント」：次の練習ですぐ真似できる言い回しや技法を5つ前後
- 「## 次回の重点テーマ」1〜2行`;
  $("resultBox").hidden=false;$("fname").textContent=S.fname;$("result").textContent="評価を作っています…（1〜2分かかります）";
  $("resultBox").scrollIntoView({behavior:"smooth"});
  try{
    const p1=`国家資格キャリアコンサルタント実技（面接）試験の練習の評価をMarkdownで書きます。${EVAL_RULES}
${data}

${partA}
上の構成の部分だけをMarkdownで出力してください（サンプル解答以降は別に作るので書かない）。前置きや締めの言葉は書かない。`;
    const r1=await ai(p1,{modelTier:"complex",onText:({text})=>{$("result").textContent=text}});
    const p2=`国家資格キャリアコンサルタント実技（面接）試験の練習の評価の続きをMarkdownで書きます。${EVAL_RULES}
${data}

すでに書いた評価の前半:
${r1.text}

続きとして、次の部分だけを出力してください。前置きは書かない。
${partB}`;
    const r2=await ai(p2,{modelTier:"complex",onText:({text})=>{$("result").textContent=r1.text+"\n\n"+text}});
    S.md=r1.text.trim()+"\n\n"+r2.text.trim()+"\n";
    if(r1.truncated||r2.truncated)S.md+="\n> ※評価の一部が長さの上限で途切れています。\n";
    store();renderPhase();
    speak("評価ができました。ファイルに保存するか、コピーしてください。","");
  }catch(e){$("result").textContent=errText(e)}
  finally{busy=false;$("evalBtn").disabled=false}
}

$("startBtn").onclick=start;
$("sendBtn").onclick=send;
$("input").addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();send()}});
$("timeBtn").onclick=toOral;
$("evalBtn").onclick=evaluate;
$("newBtn").onclick=()=>{synth&&synth.cancel();const m=S.mode,d=S.deep;S=freshState();S.mode=m;S.deep=d;store();$("log").innerHTML="";renderAll()};
$("resumeBtn").onclick=()=>{S=load();renderAll();seg("modeA","modeB",S.mode==="A");seg("fast","deep",!S.deep)};
$("copyBtn").onclick=async()=>{
  try{await navigator.clipboard.writeText(S.md);$("saveNote").textContent="コピーしました"}
  catch(e){const r=document.createRange();r.selectNodeContents($("result"));const s=getSelection();s.removeAllRanges();s.addRange(r);$("saveNote").textContent="選択しました。「コピー」をタップしてください"}
};
$("saveBtn").onclick=async()=>{
  const blob=new Blob([S.md],{type:"text/markdown"});
  const isMobile=/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||(navigator.maxTouchPoints>1&&/Mac/.test(navigator.platform));
  if(isMobile&&navigator.canShare){
    const file=new File([blob],S.fname,{type:"text/markdown"});
    if(navigator.canShare({files:[file]})){
      try{await navigator.share({files:[file]});$("saveNote").textContent="保存先に送りました";return}
      catch(e){if(e&&e.name==="AbortError"){$("saveNote").textContent="保存をやめました";return}}
    }
  }
  try{
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=S.fname;
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    $("saveNote").textContent="保存しました";
  }catch(e){$("saveNote").textContent="保存できませんでした。「全文をコピー」を使ってください。"}
};

const prev=load();
if(prev&&prev.kase&&prev.phase!=="setup"){$("resumeBtn").hidden=false;$("resumeBtn").textContent=`前回の続きから（${prev.kase.name}さん）`}
S.deep=!!(prev&&prev.deep);seg("fast","deep",!S.deep);
renderAll();
})();
