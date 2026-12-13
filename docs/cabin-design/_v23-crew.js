/* ═══════════════════════════════════════════════════════════════════════════
   v23 · 新模型：三位船员（青柠 / 紫苑 / 汐音）+ 顶栏两按钮
   底座 = cockpit-v22-split.html（分屏坞照抄它，不重写）
   ───────────────────────────────────────────────────────────────────────────
   · 不分屏 → 左舷只有一位在场，激活哪扇窗就是谁（exit → enter → 该窗动作）
   · 分屏   → 每格右上角一位半透明角色；第 4 格起不上角色（最多 3 人同舱）
   ═══════════════════════════════════════════════════════════════════════════ */
var CREW_META={
  xiyin:{name:'汐音',color:'#2EE6D6',still:'./crew/motion/thumbs/xiyin-enter.png'},
  qingning:{name:'青柠',color:'#7EE787',still:'./crew/motion/thumbs/qingning-idle.png'},
  ziyuan:{name:'紫苑',color:'#D2A8FF',still:'./crew/motion/thumbs/ziyuan-idle.png'}
};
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

function crewMeta(c){return CREW_META[c]||CREW_META.xiyin;}
function crewOnSplit(){return !!(state.split&&state.split.on);}
function crewPoseSrc(crew,pose){
  if(crew==='xiyin'){
    var k=CLIPS.findIndex(function(x){return x.pose===pose;});
    return k>=0?CLIPS[k].src:CLIPS[0].src;
  }
  var p=CREW_POSES[crew]||CREW_POSES.qingning;
  return p[pose]||p.idle;
}
/* 谁盯这条作业：agent 前缀分流（ledger/risk → 青柠，gateway/edge → 紫苑） */
function crewOfJob(jid){
  if(!jid||jid==='main'||jid==='comms'||String(jid).indexOf('new-')===0)return 'xiyin';
  var j=jobOf(jid);
  var a=String((j&&j.agent)||'');
  if(/^(ledger|risk)/.test(a))return 'qingning';
  if(/^(gateway|edge)/.test(a))return 'ziyuan';
  return 'ziyuan';
}
function poseForJob(j){
  if(!j)return 'idle';
  if(j.status==='blocked')return 'alert';
  if(j.status==='wait')return 'concerned';
  if(j.status==='run'||j.status==='running')return 'working';
  if(j.status==='done'||j.status==='arch')return 'smile';
  return 'idle';
}

/* ── 不分屏：左舷单人轮换 ─────────────────────────────────────── */
var crewTok=0;
function activeCrew(){
  if(crewOnSplit())return 'xiyin';
  var g=(state.gates||[]).find(function(x){return x.id===state.gateFocus&&!x.min;});
  if(g)return 'ziyuan';
  var tops=state.wins.filter(function(x){return !x.min;});
  if(tops.length){tops.sort(function(a,b){return b.z-a.z;});return crewOfJob(tops[0].job);}
  return 'xiyin';
}
function syncCrew(){
  if(crewOnSplit())return;
  var want=activeCrew();
  if(want===state.crew)return;
  crewSwap(want);
}
function crewSwap(next){
  if(crewOnSplit()||!CREW_META[next]||state.crewSwapping)return;
  if(state.crew===next)return;
  var tok=++crewTok,prev=state.crew,v=$('#charVid'),ch=$('#character');
  state.crewSwapping=true;
  v.src=CREW_EXIT[prev]||CREW_EXIT.xiyin;v.style.opacity=0;
  try{v.load();}catch(e){}
  var pr=v.play();if(pr&&pr.catch)pr.catch(function(){});
  setTimeout(function(){
    if(tok!==crewTok)return;
    state.crew=next;
    ch.classList.remove('still');
    v.src=CREW_ENTER[next]||CREW_ENTER.xiyin;v.style.opacity=0;
    try{v.load();}catch(e){}
    var p2=v.play();if(p2&&p2.catch)p2.catch(function(){});
    var tg=$('#xySpeechTag');if(tg)tg.textContent=crewMeta(next).name;
    setTimeout(function(){
      if(tok!==crewTok)return;
      state.crewSwapping=false;
      var i=CLIPS.findIndex(function(x){return x.pose===state.pose;});
      playClip(i>=0?i:0,{fx:false});
    },1250);
  },620);
}

/* ── 分屏：瓦片右上角一位（第 4 格起不上） ─────────────────────── */
function crewTileEl(id){
  return id==='comms'?$('#console'):document.querySelector('[data-win="'+id+'"]');
}
function fitTileHead(el){
  var head=el.querySelector('.con-h,.cwh');
  if(!head)return;
  for(var n=0;n<=3;n++){
    el.setAttribute('data-narrow',String(n));
    if(head.scrollWidth<=head.clientWidth+1)break;
  }
}
function clearTileFit(){$$('[data-narrow]').forEach(function(x){x.removeAttribute('data-narrow');});}
function paintCrewTiles(){
  $$('[data-wactor]').forEach(function(x){x.remove();});
  $$('[data-noactor]').forEach(function(x){x.remove();});
  var S=state.split;
  if(!S||!S.on)return;
  var slots=S.slots||[];
  slots.forEach(function(id,i){
    if(S.full&&S.full!==id)return;             /* 放映时只看那一格 */
    if(i>=3)return;                            /* 第 4 格起：卡片堆 / 特别格，不上角色 */
    var el=crewTileEl(id);
    if(!el||el.style.display==='none')return;
    var w=(id==='comms')?null:splitWin(id);
    var crew=(id==='comms')?'xiyin':crewOfJob(w&&w.job);
    var meta=crewMeta(crew);
    var pose=(id==='comms')?state.pose:(w?poseForJob(jobOf(w.job)):'idle');
    var src=state.actorLive?crewPoseSrc(crew,pose):null;
    el.insertAdjacentHTML('beforeend',
      '<div class="wactor'+(src?'':' novid')+'" data-wactor>'
      +(src?'<video src="'+src+'" muted playsinline loop autoplay></video>':'')
      +'<img src="'+meta.still+'" alt="">'
      +'<span class="wt" style="color:'+meta.color+'">'+meta.name+'</span></div>');
    fitTileHead(el);
  });
}

/* ── 顶栏状态 ─────────────────────────────────────────────────── */
function renderCkBar(){
  var on=crewOnSplit();
  var nb=state.wins.length+((state.gates||[]).length);
  var n=$('#ckWorkN');if(n)n.textContent=String(nb);
  var h=$('#ckHint');
  if(h)h.textContent=on
    ?('分屏 '+((state.split.slots||[]).length)+' 格 · 在场 '+Math.min((state.split.slots||[]).length,3)+' 人')
    :'不分屏 · 一个角色，激活哪扇窗就是谁';
  var b=$('#ckSplit');
  if(b)b.textContent=on?'⤢ 退出分屏':'⤡ 进分屏';
}

/* ── 初始化 ───────────────────────────────────────────────────── */
function initCk23(){
  state.crew=state.crew||'xiyin';
  state.actorLive=(state.actorLive!==false);

  /* 1. 立绘静帧兜底层 */
  var spr=document.querySelector('#character .spr');
  if(spr&&!$('#charStill'))spr.insertAdjacentHTML('beforeend','<img id="charStill" class="sti" alt="">');
  var v=$('#charVid');
  if(v)v.addEventListener('playing',function(){
    var ch=$('#character');ch.classList.add('live');ch.classList.remove('still');
    v.style.opacity=1;
    var st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });
  if(v)v.addEventListener('error',function(){
    var ch=$('#character');ch.classList.remove('live');ch.classList.add('still');
    var st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });

  /* 2. inboxchip 搬进顶栏 */
  var bar=$('#ckbar'),chip=$('#inboxchip');
  if(bar&&chip){var want=$('#ckWant');bar.insertBefore(chip,want);if(want)want.remove();}

  /* 3. 右栏主菜单搬进作业坞浮层 */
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
  $('#app').appendChild(wp);
  if(menu)wp.querySelector('#workMenu').appendChild(menu);

  /* 4. 顶栏事件 */
  $('#ckFleet').onclick=function(e){
    e.stopPropagation();
    if(crewOnSplit()){
      var sb=$('#sceneBtn');if(sb){sb.click();return;}
    }
    var fr=$('#fleetrail');
    if(fr){fr.style.boxShadow='0 0 0 2px rgba(46,230,214,.55)';setTimeout(function(){fr.style.boxShadow='';},900);}
    toast('编队就在左侧（分屏时会搬到 HUD 中间那条 SCENE 里）');
  };
  $('#ckWork').onclick=function(e){
    e.stopPropagation();
    var willOpen=wp.hidden;wp.hidden=!willOpen;
    $('#ckWork').classList.toggle('on',!wp.hidden);
    if(!wp.hidden){
      var r=e.currentTarget.getBoundingClientRect();
      wp.style.left=Math.min(r.left,innerWidth-wp.offsetWidth-12)+'px';
      wp.style.top=(r.bottom+6)+'px';
      renderCkBar();Audio.sfx('open');
    }
  };
  wp.addEventListener('click',function(e){e.stopPropagation();});
  document.addEventListener('pointerdown',function(e){
    if(wp.hidden)return;
    if(e.target.closest('#workPop')||e.target.closest('#ckWork'))return;
    wp.hidden=true;$('#ckWork').classList.remove('on');
  });
  wp.querySelector('#ckSplit').onclick=function(){
    wp.hidden=true;$('#ckWork').classList.remove('on');
    splitToggle();renderCkBar();
  };
  wp.querySelector('#ckLive').onclick=function(e){
    state.actorLive=!state.actorLive;
    e.currentTarget.textContent=state.actorLive?'立绘 · 动态':'立绘 · 静态';
    e.currentTarget.classList.toggle('on',!state.actorLive);
    paintCrewTiles();
  };
  wp.querySelector('#ckAlpha').oninput=function(e){
    document.documentElement.style.setProperty('--alpha',(Number(e.target.value)/100).toFixed(2));
  };

  /* 5. 每次分屏重绘后把角色补回去（renderSplitDock / renderWins 是原型的中枢） */
  var _renderSplitDock=renderSplitDock;
  window.renderSplitDock=function(){
    _renderSplitDock.apply(null,arguments);
    paintCrewTiles();renderCkBar();
    if(!crewOnSplit())clearTileFit();
    syncCrew();
  };
  var _renderWins=renderWins;
  window.renderWins=function(){
    _renderWins.apply(null,arguments);
    paintCrewTiles();syncCrew();renderCkBar();
  };
  var _splitExit=splitExit;
  window.splitExit=function(){
    _splitExit.apply(null,arguments);
    /* 分屏期间开的窗，初始 rect 会被格宽污染（例如 390 宽）→ 退出时恢复成浮窗尺寸 */
    var dirty=false;
    state.wins.forEach(function(w){
      if(!w.__fromSplit)return;
      w.__fromSplit=false;
      if(w.w&&w.w<560){
        w.w=Math.min(965,innerWidth-80);
        w.h=Math.min(794,innerHeight-130);
        w.x=Math.max(10,Math.min(w.x,innerWidth-w.w-20));
        w.y=Math.max(90,Math.min(w.y,innerHeight-w.h-60));
        dirty=true;
      }
    });
    if(dirty)renderWins();
    clearTileFit();paintCrewTiles();renderCkBar();syncCrew();
  };
  var _splitEnter=splitEnter;
  window.splitEnter=function(){
    _splitEnter.apply(null,arguments);
    paintCrewTiles();renderCkBar();
  };
  /* 分屏时开的窗打标记，退出分屏时恢复浮窗尺寸 */
  var _openWin=openWin;
  window.openWin=function(jid){
    var n0=state.wins.length;
    _openWin(jid);
    if(!crewOnSplit())return;
    if(state.wins.length>n0){var w=state.wins[state.wins.length-1];if(w)w.__fromSplit=true;}
  };

  var _focusWin=focusWin;
  window.focusWin=function(id){_focusWin(id);syncCrew();paintCrewTiles();};
  var _setConMin=setConMin;
  window.setConMin=function(v){
    if(crewOnSplit()&&v){toast('分屏时主通讯台不能收起');return;}
    _setConMin(v);syncCrew();renderCkBar();
  };
  var _closeWin=closeWin;
  window.closeWin=function(id){_closeWin(id);syncCrew();renderCkBar();paintCrewTiles();};
  var _minWin=minWin;
  window.minWin=function(id){_minWin(id);syncCrew();renderCkBar();paintCrewTiles();};

  /* 6. playClip 按当前船员解析素材（汐音走原函数） */
  var _playClip=playClip;
  window.playClip=function(i,opt){
    if((state.crew||'xiyin')==='xiyin'||state.crewSwapping)return _playClip(i,opt);
    var n=CLIPS.length,k=((i%n)+n)%n,c=CLIPS[k];
    state.clip=k;state.pose=c.pose;
    var ch=$('#character');ch.dataset.pose=c.pose;
    var tg=$('#poseTag');if(tg)tg.textContent=crewMeta(state.crew).name+' · '+((POSE_META[c.pose]||{}).cn||'待命')+' · '+(k+1)+'/'+n;
    var vd=$('#charVid'),src=crewPoseSrc(state.crew,c.pose);
    vd.style.opacity=0;
    if(src){
      if(vd.getAttribute('src')!==src){vd.src=src;try{vd.load();}catch(e){}}
      var pr=vd.play();if(pr&&pr.catch)pr.catch(function(){});
    }
    if(opt&&opt.fx)poseFX(c.pose);
  };

  /* 7. 点通讯台 = 回主对话 */
  var con=$('#console');
  if(con)con.addEventListener('pointerdown',function(){syncCrew();},true);

  renderCkBar();syncCrew();paintCrewTiles();
  console.log('[v23] crew + split(原型) 就绪');
}
