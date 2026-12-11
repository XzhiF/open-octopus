/* ═══════════════════════════════════════════════════════════════════════════
   v23 · 船员（青柠 / 紫苑）接入 + 分屏坞（≤4 格，第 4 格不上角色）
   ───────────────────────────────────────────────────────────────────────────
   口径（2026-12-11 定稿）：
     · 不分屏 → 左舷只有一个角色，激活哪扇窗就是谁（exit → enter → 该窗动作）
     · 分屏   → 编队收起、坞左到右等分，每格右上角一位半透明，第 4 格不上角色
     · 顶栏两枚按钮：[要我处理]（复用原 inboxchip）[作业坞]（原右栏主菜单 + 分屏开关）
   做法：不改 v22 内部逻辑，全部用「搬 DOM + 包装函数 + 追加层」接入。
   ═══════════════════════════════════════════════════════════════════════════ */
var CREW_META={
  xiyin:{name:'汐音',color:'#2EE6D6',still:'./crew/motion/thumbs/xiyin-enter.png'},
  qingning:{name:'青柠',color:'#7EE787',still:'./crew/motion/thumbs/qingning-idle.png'},
  ziyuan:{name:'紫苑',color:'#D2A8FF',still:'./crew/motion/thumbs/ziyuan-idle.png'}
};
/* 汐音走 v22 原有的 assets/v22 批次（CLIPS），青柠/紫苑走 crew/motion 归一化成品 */
var CREW_POSES={
  qingning:{idle:'./crew/motion/qingning-idle.webm',working:'./crew/motion/qingning-working.webm',
    thinking:'./crew/motion/qingning-thinking.webm',alert:'./crew/motion/qingning-alert.webm',
    concerned:'./crew/motion/qingning-concerned.webm',smile:'./crew/motion/qingning-smile.webm',
    wink:'./crew/motion/qingning-wink.webm',ready:'./crew/motion/qingning-ready.webm',
    command:'./crew/motion/qingning-command.webm',typing:'./crew/motion/qingning-typing.webm',
    cheer:'./crew/motion/qingning-cheer.webm',bow:'./crew/motion/qingning-bow.webm',
    wave:'./crew/motion/qingning-wave.webm'},
  ziyuan:{idle:'./crew/motion/ziyuan-idle.webm',working:'./crew/motion/ziyuan-working.webm',
    thinking:'./crew/motion/ziyuan-thinking.webm',alert:'./crew/motion/ziyuan-alert.webm',
    concerned:'./crew/motion/ziyuan-concerned.webm',smile:'./crew/motion/ziyuan-smile.webm',
    wink:'./crew/motion/ziyuan-wink.webm',ready:'./crew/motion/ziyuan-ready.webm',
    command:'./crew/motion/ziyuan-command.webm',typing:'./crew/motion/ziyuan-typing.webm',
    cheer:'./crew/motion/ziyuan-cheer.webm',bow:'./crew/motion/ziyuan-bow.webm',
    wave:'./crew/motion/ziyuan-wave.webm'}
};
var CREW_ENTER={xiyin:'./crew/motion/xiyin-enter.webm',qingning:'./crew/motion/qingning-enter.webm',ziyuan:'./crew/motion/ziyuan-enter.webm'};
var CREW_EXIT={xiyin:'./crew/motion/xiyin-exit.webm',qingning:'./crew/motion/qingning-exit.webm',ziyuan:'./crew/motion/ziyuan-exit.webm'};

/* ── 船员工具 ─────────────────────────────────────────────────── */
function crewMeta(c){return CREW_META[c]||CREW_META.xiyin;}
function crewPoseSrc(crew,pose){
  if(crew==='xiyin'){var i=CLIPS.findIndex(function(x){return x.pose===pose;});return i>=0?CLIPS[i].src:CLIPS[0].src;}
  var p=CREW_POSES[crew]||CREW_POSES.qingning;
  return p[pose]||p.idle;
}
/* 谁负责这条作业：按 agent 前缀分（ledger/risk → 青柠，gateway/edge → 紫苑） */
function crewOfJob(jid){
  if(!jid||jid==='main'||String(jid).indexOf('new-')===0)return 'xiyin';
  var j=(typeof jobOf==='function')?jobOf(jid):null;
  var a=String((j&&j.agent)||'');
  if(/^(ledger|risk)/.test(a))return 'qingning';
  if(/^(gateway|edge)/.test(a))return 'ziyuan';
  return 'ziyuan';
}
/* 作业状态 → 姿态（分屏格里的角色演什么） */
function poseForJob(j){
  if(!j)return 'idle';
  if(j.status==='blocked')return 'alert';
  if(j.status==='wait')return 'concerned';
  if(j.status==='run')return 'working';
  if(j.status==='done'||j.status==='arch')return 'smile';
  return 'idle';
}

/* ── 浮窗态：左舷单人轮换 ─────────────────────────────────────── */
var crewTok=0;
function activeCrew(){
  if(state.split)return 'xiyin';
  var g=state.gates.find(function(x){return x.id===state.gateFocus&&!x.min;});
  if(g)return 'ziyuan';
  var tops=state.wins.filter(function(x){return !x.min;});
  if(tops.length){tops.sort(function(a,b){return b.z-a.z;});return crewOfJob(tops[0].job);}
  return 'xiyin';
}
function syncCrew(){
  if(state.split)return;
  var want=activeCrew();
  if(want===state.crew)return;
  crewSwap(want);
}
function crewSwap(next){
  if(state.split||!CREW_META[next])return;
  if(state.crew===next)return;
  var tok=++crewTok,prev=state.crew,v=$('#charVid'),ch=$('#character');
  state.crewSwapping=true;
  /* 旧人走出去 */
  v.src=CREW_EXIT[prev]||CREW_EXIT.xiyin;v.style.opacity=0;
  try{v.load();}catch(e){}
  var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});
  setTimeout(function(){
    if(tok!==crewTok)return;
    state.crew=next;
    ch.classList.remove('still');
    /* 新人走进来 */
    v.src=CREW_ENTER[next]||CREW_ENTER.xiyin;v.style.opacity=0;
    try{v.load();}catch(e){}
    var p2=v.play();if(p2&&p2.catch)p2.catch(function(){});
    sayBubble(crewMeta(next).name+' 到位 —— 换我盯这扇窗。','idle',3200,true);
    setTimeout(function(){
      if(tok!==crewTok)return;
      state.crewSwapping=false;
      var k=clipIndexForPose(state.pose);playClip(k>=0?k:0,{fx:false});
    },1250);
  },620);
}

/* ── 分屏坞 ───────────────────────────────────────────────────── */
function splitCells(){
  var cells=[{type:'main'}];
  state.wins.filter(function(w){return !w.min;}).forEach(function(w){cells.push({type:'win',w:w});});
  state.gates.filter(function(g){return !g.min;}).forEach(function(g){cells.push({type:'gate',g:g});});
  return cells.slice(0,4);
}
function cellEl(c){
  if(c.type==='main')return $('#console');
  if(c.type==='win')return document.querySelector('[data-win="'+c.w.id+'"]');
  return document.querySelector('[data-gate="'+c.g.id+'"]');
}
function clearCellActors(){
  $$('[data-wactor]').forEach(function(x){x.remove();});
  $$('[data-noactor]').forEach(function(x){x.remove();});
  var L=$('#winLayer'),G=$('#gateLayer'),C=$('#console');
  [L,G,C].forEach(function(el){if(el)el.style.zIndex='';});
}
function fitCellHead(el){
  var head=el.querySelector('.con-h,.cwh');
  if(!head)return;
  for(var n=0;n<=3;n++){
    el.setAttribute('data-narrow',String(n));
    if(head.scrollWidth<=head.clientWidth+1)break;
  }
}
function paintCellActor(el,c,i,n){
  var old=el.querySelectorAll('[data-wactor],[data-noactor]');
  Array.prototype.forEach.call(old,function(x){x.remove();});
  if(n>=4&&i===n-1){
    el.insertAdjacentHTML('beforeend','<span class="noactor" data-noactor>第 '+(i+1)+' 格 · 不上角色</span>');
    return;
  }
  var crew=(c.type==='main')?'xiyin':(c.type==='gate'?'ziyuan':crewOfJob(c.w.job));
  var meta=crewMeta(crew);
  var pose=(c.type==='main')?state.pose
    :(c.type==='gate')?'concerned'
    :poseForJob(jobOf(c.w.job));
  var src=state.actorLive?crewPoseSrc(crew,pose):null;
  el.insertAdjacentHTML('beforeend',
    '<div class="wactor'+(src?'':' novid')+'" data-wactor>'
    +(src?'<video src="'+src+'" muted playsinline loop autoplay></video>':'')
    +'<img src="'+meta.still+'" alt="">'
    +'<span class="wt" style="color:'+meta.color+'">'+meta.name+'</span></div>');
}
function applySplit(){
  if(!state.split){document.body.classList.remove('docked');return;}
  document.body.classList.add('docked');
  var cells=splitCells(),n=cells.length;
  var TOP=54+34+4,H=innerHeight-TOP-46,L=10,R=10,GAP=8;
  var w=Math.floor((innerWidth-R-L-(n-1)*GAP)/n);
  for(var i=0;i<cells.length;i++){
    var c=cells[i],el=cellEl(c);
    if(!el)continue;
    el.style.left=(L+i*(w+GAP))+'px';
    el.style.top=TOP+'px';
    el.style.right='auto';
    el.style.bottom='auto';
    el.style.width=w+'px';
    el.style.height=H+'px';
    el.style.zIndex='20';
    paintCellActor(el,c,i,n);
    fitCellHead(el);
  }
  /* 坞里只有一个格有焦点：让 zIndex 不再互相压 */
  renderCkBar();
}
function setSplit(on,quiet){
  if(state.split===on)return;
  state.split=on;
  document.body.classList.toggle('docked',on);
  document.body.classList.toggle('fleet-open',false);
  if(on){
    if(state.conMin)setConMin(false);
    if(state.conMax)toggleConMax();
    var cells=splitCells();
    if(cells.length>4)toast('分屏最多 4 格 · 超出的窗留在 WINDOWS 条里');
    $('#winLayer').style.zIndex='20';
    $('#gateLayer').style.zIndex='20';
  }else{
    clearCellActors();
    $$('[data-narrow]').forEach(function(x){x.removeAttribute('data-narrow');});
    var C=$('#console');if(C){C.style.left='';C.style.top='';C.style.width='';C.style.height='';C.style.right='';C.style.bottom='';}
    if(typeof applyGeo==='function')applyGeo();
    if(typeof renderWins==='function')renderWins();
    if(typeof renderGates==='function')renderGates();
    syncCrew();
  }
  applySplit();
  renderCkBar();
  if(!quiet)toast(on?'分屏：编队收起 · 每人一格（第 4 格不上角色）':'浮窗：左舷单人，激活窗口换人');
}

/* ── 顶栏状态 ─────────────────────────────────────────────────── */
function renderCkBar(){
  var nb=state.wins.length+state.gates.length;
  var el=$('#ckWorkN');if(el)el.textContent=String(nb);
  var h=$('#ckHint');
  if(h)h.textContent=state.split
    ?('分屏 '+splitCells().length+' 格 · 在场 '+Math.min(splitCells().length,3)+' 人')
    :'不分屏 · 一个角色，激活哪扇窗就是谁';
  var sp=$('#ckSplit');
  if(sp)sp.textContent=state.split?'⤢ 退出分屏':'⤡ 进分屏';
  var fb=$('#ckFleet');
  if(fb)fb.classList.toggle('on',document.body.classList.contains('fleet-open'));
}

/* ── 初始化：搬 DOM + 包装函数 ───────────────────────────────── */
function initCk23(){
  state.crew=state.crew||'xiyin';
  state.split=false;
  state.actorLive=true;

  /* 1. 立绘加静帧兜底层 */
  var spr=document.querySelector('#character .spr');
  if(spr&&!$('#charStill'))spr.insertAdjacentHTML('beforeend','<img id="charStill" class="sti" alt="">');
  /* 换人/缺素材时静帧兜底：非汐音船员在没有视频帧时也能看见人 */
  var v=$('#charVid');
  if(v)v.addEventListener('playing',function(){
    var ch=$('#character');
    ch.classList.add('live');ch.classList.remove('still');
    v.style.opacity=1;
    var st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });
  if(v)v.addEventListener('error',function(){
    var ch=$('#character');ch.classList.remove('live');ch.classList.add('still');
    var st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });

  /* 2. 把 inboxchip 搬进顶栏 */
  var bar=$('#ckbar'),chip=$('#inboxchip');
  if(bar&&chip){
    var want=$('#ckWant');
    bar.insertBefore(chip,want);
    if(want)want.remove();
  }
  /* 3. 把右栏主菜单搬进作业坞浮层 */
  var menu=document.querySelector('.rmenu');
  var wp=document.createElement('div');
  wp.className='workpop';wp.id='workPop';wp.hidden=true;
  wp.innerHTML='<div class="wp-h"><b>作业坞</b><span>SPLIT · TOOLS</span></div>'
    +'<div id="workMenu"></div>'
    +'<div class="wp-ab">'
    +  '<button class="ckchip" id="ckSplit">⤡ 进分屏</button>'
    +  '<button class="ckchip" id="ckLive">立绘 · 动态</button>'
    +  '<span class="lb">透明</span><input id="ckAlpha" type="range" min="20" max="100" value="58">'
    +'</div>';
  document.querySelector('.app').appendChild(wp);
  if(menu)wp.querySelector('#workMenu').appendChild(menu);

  /* 4. 事件 */
  $('#ckFleet').onclick=function(e){
    e.stopPropagation();
    if(state.split){
      var on=!document.body.classList.contains('fleet-open');
      document.body.classList.toggle('fleet-open',on);
      renderCkBar();
      Audio.sfx('click');
    }else{
      var fr=$('#fleetrail');
      if(fr){fr.style.boxShadow='0 0 0 2px rgba(46,230,214,.55)';setTimeout(function(){fr.style.boxShadow='';},900);}
      toast('编队就在左侧（分屏时会自动收起）');
    }
  };
  $('#ckWork').onclick=function(e){
    e.stopPropagation();
    var willOpen=wp.hidden;wp.hidden=!willOpen;
    $('#ckWork').classList.toggle('on',!wp.hidden);
    if(!wp.hidden){
      var r=e.currentTarget.getBoundingClientRect();
      wp.style.left=Math.min(r.left,innerWidth-wp.offsetWidth-12)+'px';
      wp.style.top=(r.bottom+6)+'px';
      if(typeof closeInbox==='function')closeInbox();
      renderCkBar();
      Audio.sfx('open');
    }
  };
  wp.addEventListener('click',function(e){e.stopPropagation();});
  document.addEventListener('pointerdown',function(e){
    if(wp.hidden)return;
    if(e.target.closest('#workPop')||e.target.closest('#ckWork'))return;
    wp.hidden=true;$('#ckWork').classList.remove('on');
  });
  wp.querySelector('#ckSplit').onclick=function(){wp.hidden=true;$('#ckWork').classList.remove('on');setSplit(!state.split);};
  wp.querySelector('#ckLive').onclick=function(e){
    state.actorLive=!state.actorLive;
    e.currentTarget.textContent=state.actorLive?'立绘 · 动态':'立绘 · 静态';
    e.currentTarget.classList.toggle('on',!state.actorLive);
    if(state.split)applySplit();
  };
  wp.querySelector('#ckAlpha').oninput=function(e){
    document.documentElement.style.setProperty('--alpha',(Number(e.target.value)/100).toFixed(2));
  };

  /* 5. 包装：任何重渲染后把分屏几何与格内角色补回去 */
  var _renderWins=renderWins,_renderGates=renderGates,_applyGeo=applyGeo;
  renderWins=function(){_renderWins.apply(null,arguments);if(state.split)applySplit();renderCkBar();syncCrew();};
  renderGates=function(){_renderGates.apply(null,arguments);if(state.split)applySplit();renderCkBar();};
  applyGeo=function(){_applyGeo.apply(null,arguments);if(state.split){applySplit();}};
  /* 焦点变化 → 左舷立绘换人（保存原件，再用全局同名包装，v22 内部按名调用即走包装） */
  var _focusWin=focusWin;
  window.focusWin=function(id){_focusWin(id);syncCrew();};
  var _focusGate=focusGate;
  window.focusGate=function(id){_focusGate(id);syncCrew();};
  var _setConMin=setConMin;
  window.setConMin=function(v){
    if(state.split&&v){toast('分屏时主通讯台不能收起');return;}
    _setConMin(v);syncCrew();
  };
  var _renderConsole=renderConsole;
  window.renderConsole=function(){_renderConsole.apply(null,arguments);if(state.split)applySplit();};
  var _closeWin=closeWin;
  window.closeWin=function(id){_closeWin(id);syncCrew();renderCkBar();if(state.split)applySplit();};
  var _minWin=minWin;
  window.minWin=function(id){_minWin(id);syncCrew();renderCkBar();if(state.split)applySplit();};
  var _closeGate=closeGate;
  window.closeGate=function(id){_closeGate(id);syncCrew();renderCkBar();if(state.split)applySplit();};
  var _minGate=minGate;
  window.minGate=function(id){_minGate(id);syncCrew();renderCkBar();if(state.split)applySplit();};

  /* playClip 按当前船员解析素材（汐音仍走原函数） */
  var _playClip=playClip;
  playClip=function(i,opt){
    if((state.crew||'xiyin')==='xiyin'||state.crewSwapping)return _playClip(i,opt);
    var n=CLIPS.length,k=((i%n)+n)%n,c=CLIPS[k];
    state.clip=k;state.pose=c.pose;
    var ch=$('#character');ch.dataset.pose=c.pose;
    $('#poseTag').textContent=crewMeta(state.crew).name+' · '+((POSE_META[c.pose]||{}).cn||'待命')+' · '+(k+1)+'/'+n;
    var vd=$('#charVid'),src=crewPoseSrc(state.crew,c.pose);
    vd.style.opacity=0;
    if(src){
      if(vd.getAttribute('src')!==src){vd.src=src;try{vd.load();}catch(e){}}
      var pr=vd.play();if(pr&&pr.catch)pr.catch(function(){});
    }
    if(opt&&opt.fx)poseFX(c.pose);
  };

  /* 点通讯台 = 回到主对话 */
  $('#console').addEventListener('pointerdown',function(){syncCrew();},true);

  renderCkBar();
  syncCrew();
  applySplit();
  console.log('[v23] crew/split ready');
}
