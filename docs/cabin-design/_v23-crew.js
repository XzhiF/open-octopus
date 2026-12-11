/* ═══════════════════════════════════════════════════════════════════════════
   v23 · 新模型：三位船员（青柠 / 紫苑 / 汐音）接入
   ───────────────────────────────────────────────────────────────────────────
   · 不分屏 → 左舷只有一位在场，激活哪扇窗就是谁（exit → enter → 该窗动作）
   · 分屏   → 每格右上角一位半透明角色；第 4 格不上角色（最多 3 人同舱）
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
function crewPoseSrc(crew,pose){
  if(crew==='xiyin'){var i=CLIPS.findIndex(function(x){return x.pose===pose;});return i>=0?CLIPS[i].src:CLIPS[0].src;}
  var p=CREW_POSES[crew]||CREW_POSES.qingning;
  return p[pose]||p.idle;
}
function crewOfJob(jid){
  if(!jid||jid==='main'||String(jid).indexOf('new-')===0)return 'xiyin';
  var j=(typeof jobOf==='function')?jobOf(jid):null;
  var a=String((j&&j.agent)||'');
  if(/^(ledger|risk)/.test(a))return 'qingning';
  if(/^(gateway|edge)/.test(a))return 'ziyuan';
  return 'ziyuan';
}
function poseForJob(j){
  if(!j)return 'idle';
  if(j.status==='blocked')return 'alert';
  if(j.status==='wait')return 'concerned';
  if(j.status==='run')return 'working';
  if(j.status==='done'||j.status==='arch')return 'smile';
  return 'idle';
}

/* ── 不分屏：左舷单人轮换 ─────────────────────────────────────── */
var crewTok=0;
function activeCrew(){
  if(state.splitX&&state.splitX.on)return 'xiyin';
  var g=state.gates.find(function(x){return x.id===state.gateFocus&&!x.min;});
  if(g)return 'ziyuan';
  var tops=state.wins.filter(function(x){return !x.min;});
  if(tops.length){tops.sort(function(a,b){return b.z-a.z;});return crewOfJob(tops[0].job);}
  return 'xiyin';
}
function syncCrew(){
  if(state.splitX&&state.splitX.on)return;
  var want=activeCrew();
  if(want===state.crew)return;
  crewSwap(want);
}
function crewSwap(next){
  if((state.splitX&&state.splitX.on)||!CREW_META[next]||state.crewSwapping)return;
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
    var sp=$('#xySpeechTag');if(sp)sp.textContent=crewMeta(next).name;
    setTimeout(function(){
      if(tok!==crewTok)return;
      state.crewSwapping=false;
      var k=clipIndexForPose(state.pose);playClip(k>=0?k:0,{fx:false});
    },1250);
  },620);
}

/* ── 分屏：每个瓦片右上角一位（第 4 格不上） ───────────────────── */
function tileElById(id){
  return id==='main'?$('#console'):document.querySelector('[data-win="'+id+'"]');
}
function paintCrewTiles(){
  $$('[data-wactor]').forEach(function(x){x.remove();});
  $$('[data-noactor]').forEach(function(x){x.remove();});
  var s=state.splitX;
  if(!s||!s.on)return;
  var solo=s.full;
  var slots=s.slots||[];
  var stack=splitStackIds(slots,s.layout);
  slots.forEach(function(id,i){
    if(solo&&solo!==id)return;
    if(stack.length&&i>=SPLIT_STACK_SLOT)return;      /* 卡片堆那一格不上角色 */
    var el=tileElById(id);
    if(!el||el.style.display==='none')return;
    var w=(id==='main')?null:winById(id);
    var crew=(id==='main')?'xiyin':crewOfJob(w&&w.job);
    var meta=crewMeta(crew);
    var pose=(id==='main')?state.pose:(w?poseForJob(jobOf(w.job)):'idle');
    var src=state.actorLive?crewPoseSrc(crew,pose):null;
    el.insertAdjacentHTML('beforeend',
      '<div class="wactor'+(src?'':' novid')+'" data-wactor>'
      +(src?'<video src="'+src+'" muted playsinline loop autoplay></video>':'')
      +'<img src="'+meta.still+'" alt="">'
      +'<span class="wt" style="color:'+meta.color+'">'+meta.name+'</span></div>');
    fitTileHead(el);
  });
}
function fitTileHead(el){
  var head=el.querySelector('.con-h,.cwh');
  if(!head)return;
  for(var n=0;n<=3;n++){
    el.setAttribute('data-narrow',String(n));
    if(head.scrollWidth<=head.clientWidth+1)break;
  }
}
function clearTileFit(){
  $$('[data-narrow]').forEach(function(x){x.removeAttribute('data-narrow');});
}

/* ── 顶栏状态 ─────────────────────────────────────────────────── */
function renderCkBar(){
  var s=state.splitX||{};
  var nb=state.wins.length+state.gates.length;
  var el=$('#ckWorkN');if(el)el.textContent=String(nb);
  var h=$('#ckHint');
  if(h)h.textContent=s.on
    ?('分屏 '+(s.slots||[]).length+' 格 · 在场 '+Math.min((s.slots||[]).length,3)+' 人')
    :'不分屏 · 一个角色，激活哪扇窗就是谁';
  var b=$('#ckSplit');
  if(b)b.textContent=s.on?'⤢ 退出分屏':'⤡ 进分屏';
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
    if(state.splitX&&state.splitX.on){
      var btn=$('#ckFleetBtn');
      if(btn){btn.click();return;}
    }
    var fr=$('#fleetrail');
    if(fr){fr.style.boxShadow='0 0 0 2px rgba(46,230,214,.55)';setTimeout(function(){fr.style.boxShadow='';},900);}
    toast('编队就在左侧（分屏时会搬到 SCENE 那一行）');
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

  /* 5. playClip 按当前船员解析素材（汐音走原函数） */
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

  /* 6. 点通讯台 = 回主对话 */
  $('#console').addEventListener('pointerdown',function(){syncCrew();},true);

  renderCkBar();
  syncCrew();
  console.log('[v23] crew ready');
}
