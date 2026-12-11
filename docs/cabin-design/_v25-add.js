/* ═══════════════════════════════════════════════════════════════════════════
   v25 模块 —— 底座 cockpit-v25-split.html
   ① SCENE 条（分屏时编队搬到 HUD 中间，只写「编队 N」，不带 SCENE 编号）
   ② 第 4 格后台卡片堆（生产 CockpitSplitStack 口径）
   ③ 新模型：顶栏两按钮 + 三船员进瓦片（第 4 格不上角色）+ 不分屏单人轮换
   ═══════════════════════════════════════════════════════════════════════════ */

/* ── ① SCENE 条 ─────────────────────────────────────────────────── */
function renderSceneBar(){
  const btn=$('#sceneBtn'),pop=$('#scenePop');
  if(!btn)return;
  const on=!!state.split;
  btn.hidden=!on;
  if(!on){
    if(pop)pop.hidden=true;
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded','false');
    placeHudExtra();
    return;
  }
  const tm=$('#sceneTeam');
  if(tm)tm.textContent=String((state.jobs||[]).length);
  if(pop&&!pop.hidden)renderFleetRailTo($('#fleetrailPop'));
  placeHudExtra();
}
/* HUD 那一排的横坐标：紧贴 SCENE 读数右边缘（生产 ck12-scnbar 就锚在这） */
function placeHudExtra(){
  const ex=$('#hudExtra');if(!ex)return;
  const sr=$('#sceneRead');
  const x=sr?Math.round(sr.getBoundingClientRect().right+8):326;
  ex.style.left=Math.max(8,x)+'px';
  const curEl=document.querySelector('.hud .cur');
  const curShown=curEl&&getComputedStyle(curEl).display!=='none'&&!curEl.hidden;
  const lim=curShown?curEl.getBoundingClientRect().left-8:innerWidth-12;
  ex.style.maxWidth=Math.max(100,lim-x)+'px';
}
function toggleScenePop(force){
  const pop=$('#scenePop'),btn=$('#sceneBtn');
  if(!pop||!btn)return;
  const open=(force!==undefined)?!!force:pop.hidden;
  pop.hidden=!open;btn.classList.toggle('open',open);
  btn.setAttribute('aria-expanded',open?'true':'false');
  if(open){
    const r=btn.getBoundingClientRect();
    pop.style.left=Math.max(8,Math.min(Math.round(r.left),innerWidth-620))+'px';
    pop.style.top=Math.round(r.bottom+6)+'px';
    renderFleetRailTo($('#fleetrailPop'));
  }
}

/* ── ② 第 4 格：后台卡片堆 ─────────────────────────────────────── */
var STATE_GLYPH={run:'⠿',wait:'◉',blocked:'⚠',queue:'◌',done:'✔',arch:'▤',archiving:'▤'};
function renderStack(){
  const old=$('#stackCell');if(old)old.remove();
  if(!state.split)return;
  const items=splitItems();
  if(items.length<=4)return;                       /* 没超过 4 扇就不需要卡片堆 */
  if(state.stackOpen&&items.indexOf(state.stackOpen)>=0)return;   /* 展开中：那扇窗自己占第 4 格 */
  const A=splitArea();
  const rects=layoutRects(state.splitLayout,A);
  const r=rects[3];if(!r)return;
  const ids=items.slice(3);
  const cur=(state.stackCur&&ids.indexOf(state.stackCur)>=0)?state.stackCur:ids[0];
  const curI=Math.max(0,ids.indexOf(cur));
  const flowW=Math.max(140,r.w-18);
  const cardW=Math.round(Math.min(400,flowW*0.84));
  const step=Math.round(cardW*0.97);
  const cards=ids.map(function(id,i){
    const w=state.wins.find(function(x){return x.id===id;});
    const j=w?jobOf(w.job):null;
    const d=Math.abs(i-curI);
    const sc=d===0?1:d===1?0.9:0.82, op=d===0?1:d===1?0.62:0.2;
    return '<div class="stk-card'+(i===curI?' is-cur':'')+'" data-stk="'+id+'" '
      +'style="--i:'+i+';--sc:'+sc+';--op:'+op+'">'
      +'<div class="sc-h"><span class="sc-g">'+(STATE_GLYPH[(j&&j.status)||'wait']||'◌')+'</span>'
      +'<span class="sc-t">'+esc((j&&(j.short||j.title))||'会话')+'</span>'
      +'<span class="sc-n">'+(i+4)+'</span></div>'
      +'<div class="sc-st">'+esc((j&&(j.agent||j.st))||'等待接单')+'</div>'
      +'<div class="sc-l">阶段 '+esc((j&&(j.st||j.status))||'wait')+'</div>'
      +'<div class="sc-l dim">窗 #'+(items.indexOf(id)+1)+'</div>'
      +'<div class="sc-freeze"><i></i>定格 · 点开恢复实时</div></div>';
  }).join('');
  const html='<div class="stackcell" id="stackCell" style="left:'+r.x+'px;top:'+r.y+'px;width:'+r.w+'px;height:'+r.h+'px">'
    +'<div class="stk-h">后台 '+ids.length+' 扇 · 定格内容 · 点中间的卡恢复实时</div>'
    +'<div class="stk-flow" id="stkFlow" style="--cw:'+cardW+'px;--step:'+step+'px;--cur:'+curI+'">'+cards+'</div>'
    +'<div class="stk-foot"><button class="stk-btn" data-stkdir="-1"'+(curI===0?' disabled':'')+' title="上一扇（← 键）">◀</button>'
    +'<span class="stk-pos"><b>'+(curI+1)+'</b> / '+ids.length+'</span>'
    +'<button class="stk-btn" data-stkdir="1"'+(curI>=ids.length-1?' disabled':'')+' title="下一扇（→ 键）">▶</button></div>'
    +'<div class="stk-dots">'+ids.map(function(_,i){return '<i class="'+(i===curI?'on':'')+'"></i>';}).join('')+'</div></div>';
  const host=$('#winLayer')||$('#app');
  host.insertAdjacentHTML('beforeend',html);
  $$('#stackCell [data-stk]').forEach(function(el){
    el.addEventListener('click',function(){
      const id=el.dataset.stk;
      if(id===cur){state.stackOpen=id;state.stackCur=id;applyGeo();renderWins();renderStack();}
      else{state.stackCur=id;renderStack();}
    });
  });
  $$('#stackCell [data-stkdir]').forEach(function(b){
    b.addEventListener('click',function(){
      const dir=Number(b.dataset.stkdir);
      const ids2=splitItems().slice(3);
      const c=(state.stackCur&&ids2.indexOf(state.stackCur)>=0)?state.stackCur:ids2[0];
      const i=Math.max(0,Math.min(ids2.length-1,ids2.indexOf(c)+dir));
      if(ids2[i]&&ids2[i]!==c){state.stackCur=ids2[i];renderStack();}
    });
  });
  const flow=$('#stkFlow');
  if(flow){
    flow.addEventListener('pointerdown',function(e){
      if(e.button!==0)return;
      const sx=e.clientX;let dx=0,moved=false;
      flow.classList.add('is-drag');
      const mv=function(ev){dx=ev.clientX-sx;if(Math.abs(dx)>4)moved=true;flow.style.setProperty('--drag',dx+'px');};
      const up=function(){
        window.removeEventListener('pointermove',mv);window.removeEventListener('pointerup',up);
        flow.classList.remove('is-drag');flow.style.removeProperty('--drag');
        if(!moved)return;
        const jump=Math.round(-dx/step);if(!jump)return;
        const ids3=splitItems().slice(3);
        const c2=(state.stackCur&&ids3.indexOf(state.stackCur)>=0)?state.stackCur:ids3[0];
        const i2=Math.max(0,Math.min(ids3.length-1,ids3.indexOf(c2)+jump));
        if(ids3[i2]&&ids3[i2]!==c2){state.stackCur=ids3[i2];renderStack();}
      };
      window.addEventListener('pointermove',mv);window.addEventListener('pointerup',up);
    });
  }
}
/* 编队渲进指定容器：原 renderFleetRail 只认 #fleetrail，这里临时换 id 让它渲进去，
   事件因此绑在 pop 里那份 DOM 上，点行照样能开窗。 */
function renderFleetRailTo(host){
  if(!host)return;
  const real=$('#fleetrail');
  if(!real||typeof renderFleetRail!=='function')return;
  if(host===real){renderFleetRail();return;}
  const hidReal=real.id,hidHost=host.id;
  real.id='fleetrail__off';
  host.id='fleetrail';
  try{renderFleetRail();}
  finally{host.id=hidHost||'fleetrailPop';real.id=hidReal||'fleetrail';}
}
/* 坞里放不下的窗 + 第 5 扇起：隐藏它们的真窗（那一格归卡片堆 / 其余留在 WINDOWS 条上） */
function maskStackWins(){
  if(!state.split)return;
  const items=splitItems();
  const cap=splitCap(state.splitLayout);
  items.forEach(function(id,i){
    const el=document.querySelector('[data-win="'+id+'"]');
    if(!el)return;
    if(i>=4){el.style.display=(state.stackOpen===id)?'':'none';return;}
    if(i>=cap){el.style.display='none';}
  });
}

/* ── ③ 船员 ─────────────────────────────────────────────────────── */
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
  if(crew==='xiyin'){
    const k=CLIPS.findIndex(function(x){return x.pose===pose;});
    return k>=0?CLIPS[k].src:CLIPS[0].src;
  }
  const p=CREW_POSES[crew]||CREW_POSES.qingning;
  return p[pose]||p.idle;
}
function crewOfJob(jid){
  if(!jid||jid==='main')return 'xiyin';
  const j=jobOf(jid);
  const a=String((j&&j.agent)||'');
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
/* 不分屏：左舷单人轮换 */
var crewTok=0;
function activeCrew(){
  if(state.split)return 'xiyin';
  const g=(state.gates||[]).find(function(x){return x.id===state.gateFocus&&!x.min;});
  if(g)return 'ziyuan';
  const tops=state.wins.filter(function(x){return !x.min;});
  if(tops.length){tops.sort(function(a,b){return b.z-a.z;});return crewOfJob(tops[0].job);}
  return 'xiyin';
}
function syncCrew(){
  if(state.split)return;
  const want=activeCrew();
  if(want===state.crew)return;
  crewSwap(want);
}
function crewSwap(next){
  if(state.split||!CREW_META[next]||state.crewSwapping)return;
  if(state.crew===next)return;
  const tok=++crewTok,prev=state.crew,v=$('#charVid'),ch=$('#character');
  state.crewSwapping=true;
  v.src=CREW_EXIT[prev]||CREW_EXIT.xiyin;v.style.opacity=0;
  try{v.load();}catch(e){}
  const pr=v.play();if(pr&&pr.catch)pr.catch(function(){});
  setTimeout(function(){
    if(tok!==crewTok)return;
    state.crew=next;
    ch.classList.remove('still');
    v.src=CREW_ENTER[next]||CREW_ENTER.xiyin;v.style.opacity=0;
    try{v.load();}catch(e){}
    const p2=v.play();if(p2&&p2.catch)p2.catch(function(){});
    const tg=$('#xySpeechTag');if(tg)tg.textContent=crewMeta(next).name;
    setTimeout(function(){
      if(tok!==crewTok)return;
      state.crewSwapping=false;
      const i=CLIPS.findIndex(function(x){return x.pose===state.pose;});
      playClip(i>=0?i:0,{fx:false});
    },1250);
  },620);
}
/* 分屏：瓦片右上角一位（第 4 格起不上） */
function crewTileEl(id){
  return id==='main'?$('#console'):document.querySelector('[data-win="'+id+'"]');
}
function fitTileHead(el){
  const head=el.querySelector('.con-h,.cwh');
  if(!head)return;
  for(let n=0;n<=3;n++){
    el.setAttribute('data-narrow',String(n));
    if(head.scrollWidth<=head.clientWidth+1)break;
  }
}
function clearTileFit(){$$('[data-narrow]').forEach(function(x){x.removeAttribute('data-narrow');});}
function paintCrewTiles(){
  $$('[data-wactor]').forEach(function(x){x.remove();});
  if(!state.split)return;
  const items=splitItems();
  const solo=(state.splitSolo&&items.indexOf(state.splitSolo)>=0)?state.splitSolo:null;
  items.forEach(function(id,i){
    if(solo&&solo!==id)return;
    if(!solo&&i>=3)return;                 /* 第 4 格起：卡片堆 / 特别格，不上角色 */
    const el=crewTileEl(id);
    if(!el||el.style.display==='none')return;
    const w=(id==='main')?null:state.wins.find(function(x){return x.id===id;});
    const crew=(id==='main')?'xiyin':crewOfJob(w&&w.job);
    const meta=crewMeta(crew);
    const pose=(id==='main')?state.pose:(w?poseForJob(jobOf(w.job)):'idle');
    const src=state.actorLive?crewPoseSrc(crew,pose):null;
    el.insertAdjacentHTML('beforeend',
      '<div class="wactor'+(src?'':' novid')+'" data-wactor>'
      +(src?'<video src="'+src+'" muted playsinline loop autoplay></video>':'')
      +'<img src="'+meta.still+'" alt="">'
      +'<span class="wt" style="color:'+meta.color+'">'+meta.name+'</span></div>');
    fitTileHead(el);
  });
  /* 没上角色的格子（第 4 格等）也要收纳窗头 */
  items.forEach(function(id,i){
    if(solo&&solo!==id)return;
    const el=crewTileEl(id);
    if(el&&el.style.display!=='none')fitTileHead(el);
  });
}

/* ── 顶栏状态 ───────────────────────────────────────────────────── */
function renderCkBar(){
  const nb=state.wins.length+((state.gates||[]).length);
  const n=$('#ckWorkN');if(n)n.textContent=String(nb);
  const h=$('#ckHint');
  if(h)h.textContent=state.split
    ?('分屏 '+splitItems().length+' 格 · 在场 '+Math.min(splitItems().length,3)+' 人')
    :'不分屏 · 一个角色，激活哪扇窗就是谁';
  const b=$('#ckSplit');
  if(b)b.textContent=state.split?'⤢ 退出分屏':'⤡ 进分屏';
}

/* ── 初始化 ─────────────────────────────────────────────────────── */
function initV25(){
  state.crew=state.crew||'xiyin';
  state.actorLive=(state.actorLive!==false);

  /* 立绘静帧兜底 */
  const spr=document.querySelector('#character .spr');
  if(spr&&!$('#charStill'))spr.insertAdjacentHTML('beforeend','<img id="charStill" class="sti" alt="">');
  const v=$('#charVid');
  if(v)v.addEventListener('playing',function(){
    const ch=$('#character');ch.classList.add('live');ch.classList.remove('still');
    v.style.opacity=1;
    const st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });
  if(v)v.addEventListener('error',function(){
    const ch=$('#character');ch.classList.remove('live');ch.classList.add('still');
    const st=$('#charStill');if(st)st.src=crewMeta(state.crew).still;
  });

  /* inboxchip 搬进 HUD 那一排：⬡ 编队 ▾ → ✉ 要我处理 → ▦ 作业坞 */
  const hud=$('#hudExtra'),chip=$('#inboxchip'),wk=$('#ckWork');
  if(hud&&chip){
    if(wk)hud.insertBefore(chip,wk); else hud.appendChild(chip);
    chip.removeAttribute('style');
  }

  /* 右栏主菜单搬进作业坞浮层 */
  const menu=document.querySelector('.rmenu');
  const wp=document.createElement('div');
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

  /* 顶栏事件 */
  $('#ckWork').onclick=function(e){
    e.stopPropagation();
    const willOpen=wp.hidden;wp.hidden=!willOpen;
    $('#ckWork').classList.toggle('on',!wp.hidden);
    if(!wp.hidden){
      const r=e.currentTarget.getBoundingClientRect();
      wp.style.left=Math.max(8,Math.min(r.left,innerWidth-wp.offsetWidth-12))+'px';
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
    toggleSplit();renderCkBar();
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

  /* SCENE 条事件 */
  const sbBtn=$('#sceneBtn');
  if(sbBtn)sbBtn.addEventListener('click',function(e){e.stopPropagation();toggleScenePop();});
  document.addEventListener('pointerdown',function(e){
    const pop=$('#scenePop');
    if(!pop||pop.hidden)return;
    if(e.target.closest('#scenePop')||e.target.closest('#sceneBar'))return;
    toggleScenePop(false);
  });

  /* WINDOWS 标签 = 分屏开关（v25-split 原来就是这样，明确一下 title） */
  const _renderBar0=renderBar;
  window.renderBar=function(){
    _renderBar0.apply(null,arguments);
    const bar=$('#winBar');
    const wl=bar?bar.querySelector('.wl'):null;
    if(wl){
      /* v25-split 的 renderBar 已经给 .wl 绑了 toggleSplit，这里只补语义与状态，
         绝不能再绑一次（重复绑定 = 点一下开又关）。 */
      wl.setAttribute('role','button');wl.setAttribute('tabindex','0');
      wl.title='分屏 · 把主通讯与多条会话铺进同一块瓦片网格，再点回自由窗';
      wl.classList.toggle('on',!!state.split);
    }
    if(state.split&&typeof renderSplitBar==='function')renderSplitBar();
    renderCkBar();
  };

  /* 重渲染后补：卡片堆 / 瓦片角色 / SCENE 条 */
  const _renderWins=renderWins;
  window.renderWins=function(){
    _renderWins.apply(null,arguments);
    maskStackWins();
    paintCrewTiles();
    renderStack();
    renderCkBar();
    syncCrew();
  };
  const _applyGeo=applyGeo;
  window.applyGeo=function(){
    _applyGeo.apply(null,arguments);
    maskStackWins();
    paintCrewTiles();
  };
  /* 焦点 / 关闭 / 最小化 → 左舷换人 + 卡片堆重排 */
  /* 分屏期间开的窗，初始 rect 会被格宽污染 → 打标记，退出分屏时恢复浮窗尺寸 */
  const _openWin=openWin;
  window.openWin=function(jid){
    const n0=state.wins.length;
    _openWin(jid);
    if(!state.split)return;
    if(state.wins.length>n0){
      const w=state.wins[state.wins.length-1];
      if(w)w.__fromSplit=true;
    }
    maskStackWins();paintCrewTiles();renderStack();renderCkBar();
  };
  const _toggleSplitX=toggleSplit;
  window.toggleSplit=function(force){
    const wasSplit=state.split;
    _toggleSplitX(force);
    if(wasSplit&&!state.split){
      let dirty=false;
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
      clearTileFit();
    }
    maskStackWins();paintCrewTiles();renderStack();renderSceneBar();renderCkBar();
  };

  const _focusWin=focusWin;
  window.focusWin=function(id){_focusWin(id);syncCrew();paintCrewTiles();renderStack();};
  const _closeWin=closeWin;
  window.closeWin=function(id){
    _closeWin(id);
    if(state.stackOpen===id)state.stackOpen=null;
    if(state.stackCur===id)state.stackCur=null;
    syncCrew();paintCrewTiles();renderStack();renderCkBar();
  };
  const _minWin=minWin;
  window.minWin=function(id){_minWin(id);syncCrew();paintCrewTiles();renderStack();renderCkBar();};
  const _setConMin=setConMin;
  window.setConMin=function(v){
    if(state.split&&v){toast('分屏时主通讯台不能收起');return;}
    _setConMin(v);syncCrew();renderCkBar();
  };

  /* playClip 按当前船员解析素材 */
  const _playClip=playClip;
  window.playClip=function(i,opt){
    if((state.crew||'xiyin')==='xiyin'||state.crewSwapping)return _playClip(i,opt);
    const n=CLIPS.length,k=((i%n)+n)%n,c=CLIPS[k];
    state.clip=k;state.pose=c.pose;
    const ch=$('#character');ch.dataset.pose=c.pose;
    const tg=$('#poseTag');if(tg)tg.textContent=crewMeta(state.crew).name+' · '+((POSE_META[c.pose]||{}).cn||'待命')+' · '+(k+1)+'/'+n;
    const vd=$('#charVid'),src=crewPoseSrc(state.crew,c.pose);
    vd.style.opacity=0;
    if(src){
      if(vd.getAttribute('src')!==src){vd.src=src;try{vd.load();}catch(e){}}
      const pr=vd.play();if(pr&&pr.catch)pr.catch(function(){});
    }
    if(opt&&opt.fx)poseFX(c.pose);
  };

  const con=$('#console');
  if(con)con.addEventListener('pointerdown',function(){syncCrew();},true);

  window.addEventListener('resize',function(){placeHudExtra();});
  if(window.ResizeObserver&&$('#sceneRead')){
    new ResizeObserver(function(){placeHudExtra();}).observe($('#sceneRead'));
  }
  setTimeout(placeHudExtra,60);

  renderCkBar();renderSceneBar();syncCrew();paintCrewTiles();renderStack();
  placeHudExtra();
  console.log('[v25] ready');
}
