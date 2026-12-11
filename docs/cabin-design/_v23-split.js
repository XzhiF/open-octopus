/* ═══════════════════════════════════════════════════════════════════════
   v23 · 分屏坞还原（对齐生产原码 split-layout.ts / CockpitSplitDock / WinBar）
   ───────────────────────────────────────────────────────────────────────
   操作口径（生产原码 2026-12-09 ~ 12-11 定稿）：
     · WINDOWS 按钮 = 分屏开关；点某扇 chip = 进分屏并落到那一格
     · 版式 2v / 2s / 3c / 4v（纯竖向），放不下置灰并给原因；选择器住在底部 WINDOWS 条内
     · 坞只吃作战面：左让编队（分屏收起 → 12px 起）、右让右栏、上贴编队栏 top、下让 WINDOWS 条
     · 格位是算出来的，不写回窗自己的 rect → 退坞即回原位
     · 主通讯台是第 1 格（SPLIT_MAIN_ID = 'main'）
     · 第 4 格 = 手机式卡片堆（> 4 扇时；◀ 1/N ▶ / 拖动 / 点中间卡恢复实时）
     · 分屏时编队搬进 HUD 的 SCENE pill（计时器右边「⬡ 编队 N ▾」，点开向下展开左栏本体）
   ═══════════════════════════════════════════════════════════════════════ */
var SPLIT_MAX=4, SPLIT_GAP=6, SPLIT_MAIN_ID='main', SPLIT_STACK_SLOT=3;
var SPLIT_TOP=106;          /* 分屏时坞顶 = 编队栏 top（加了顶栏一条后的实测值） */
var SPLIT_SIDE=12, SPLIT_BOT=10;
var SPLIT_RX_DEF=0.58, SPLIT_RX_MIN=0.2, SPLIT_RX_MAX=0.8;

var SPLIT_LAYOUTS=[
  {id:'2v',n:2,label:'左右分屏',hint:'并排看两条',minW:620,minH:320,grip:'v'},
  {id:'2s',n:2,label:'左 2 : 右 1',hint:'左宽右窄，主次分明',minW:620,minH:320,grip:null},
  {id:'3c',n:3,label:'三列',hint:'竖条速览',minW:1010,minH:320,grip:null},
  {id:'4v',n:4,label:'四列',hint:'超宽屏才给',minW:1100,minH:320,grip:null}
];
function splitMeta(id){return SPLIT_LAYOUTS.find(function(x){return x.id===id;})||SPLIT_LAYOUTS[0];}
function splitCapacity(id){return splitMeta(id).n;}
function clampRatio(v){if(!isFinite(v))return SPLIT_RX_DEF;return Math.min(SPLIT_RX_MAX,Math.max(SPLIT_RX_MIN,v));}

/* 坞区：左让编队（分屏时收起 → 12px 起）、右让右栏、上贴编队栏 top、下让 WINDOWS 条 */
function readSplitFrame(){
  var bar=$('#winBar');
  var bt=bar&&!bar.hidden?bar.getBoundingClientRect().top:innerHeight-10;
  var rr=document.querySelector('.rightrail');
  var rrect=rr?rr.getBoundingClientRect():null;
  var rightEdge=(rrect&&rrect.width>2)?rrect.left-SPLIT_SIDE:innerWidth-SPLIT_SIDE;
  var left=SPLIT_SIDE, top=SPLIT_TOP;
  var bottom=Math.max(top+240,Math.round(bt-SPLIT_BOT));
  return {x:left,y:top,w:Math.max(320,Math.round(rightEdge-left)),h:Math.max(240,bottom-top)};
}
function splitRects(layout,area,rx){
  var g=SPLIT_GAP,x=Math.round(area.x),y=Math.round(area.y);
  var w=Math.max(1,Math.round(area.w)),h=Math.max(1,Math.round(area.h));
  var vx=clampRatio(rx);
  var left=Math.round(w*vx)-Math.round(g/2);
  switch(layout){
    case '2v':return [{x:x,y:y,w:left,h:h},{x:x+left+g,y:y,w:w-left-g,h:h}];
    case '2s':{var inner=w-g,lf=Math.round(inner*2/3);
      return [{x:x,y:y,w:lf,h:h},{x:x+lf+g,y:y,w:inner-lf,h:h}];}
    case '3c':{var e3=Math.round((w-g*2)/3);
      return [{x:x,y:y,w:e3,h:h},{x:x+e3+g,y:y,w:e3,h:h},{x:x+e3*2+g*2,y:y,w:w-e3*2-g*2,h:h}];}
    case '4v':{var e4=Math.round((w-g*3)/4);
      return [{x:x,y:y,w:e4,h:h},{x:x+e4+g,y:y,w:e4,h:h},
              {x:x+e4*2+g*2,y:y,w:e4,h:h},{x:x+e4*3+g*3,y:y,w:w-e4*3-g*3,h:h}];}
    default:return [{x:x,y:y,w:w,h:h}];
  }
}
function splitAvail(id,area){var m=splitMeta(id);return area.w>=m.minW&&area.h>=m.minH;}
function splitWhy(id,area){var m=splitMeta(id);
  if(splitAvail(id,area))return m.label+' · '+m.hint;
  var need=[];
  if(area.w<m.minW)need.push('要 '+m.minW+'px 宽（现在 '+Math.round(area.w)+'）');
  if(area.h<m.minH)need.push('要 '+m.minH+'px 高（现在 '+Math.round(area.h)+'）');
  return m.label+' 放不下：'+need.join('，');}
function splitDefaultLayout(want,area){
  var order=want>=4?['4v']:want===3?['3c']:['2v'];
  for(var i=0;i<order.length;i++)if(splitAvail(order[i],area))return order[i];
  return want>=4?'4v':want===3?'3c':'2v';}
function pickSplitLayout(prev,need,area){
  var want=Math.min(Math.max(need,1),4);
  var keep=prev.pinned&&splitAvail(prev.layout,area)&&splitCapacity(prev.layout)>=want;
  return keep?prev.layout:splitDefaultLayout(want,area);}
function splitIsStack(layout,slots){return splitCapacity(layout)>=4&&slots>4;}
function splitStackIds(slots,layout){return splitIsStack(layout,slots.length)?slots.slice(SPLIT_STACK_SLOT):[];}
function splitMerge(alive,open){var seen={};alive.forEach(function(x){seen[x]=1;});
  return alive.concat(open.filter(function(x){return !seen[x];}));}

/* ── 分屏状态（挂在 v22 的 state 上，不改它的字段） ────────────── */
function S(){return state.splitX;}
function ensureSplit(){
  if(!state.splitX)state.splitX={on:false,pinned:false,layout:'2v',slots:[],
    full:null,rx:SPLIT_RX_DEF,ry:0.56,stackCur:null,stackOpen:null};
  return state.splitX;
}
function splitAliveWins(){return state.wins.filter(function(w){return !w.min;}).map(function(w){return w.id;});}
function withMain(slots){
  var c=$('#console');
  var has=(c&&!c.hidden&&!state.conMin);
  if(has)return [SPLIT_MAIN_ID].concat(slots.filter(function(x){return x!==SPLIT_MAIN_ID;}));
  return slots.filter(function(x){return x!==SPLIT_MAIN_ID;});
}
function splitEnter(layout){
  var s=ensureSplit(),area=readSplitFrame();
  var slots=splitMerge(s.slots.filter(function(id){return id===SPLIT_MAIN_ID||!!winById(id);}),splitAliveWins());
  slots=withMain(slots);
  s.on=true;
  s.layout=layout?(splitAvail(layout,area)?layout:splitDefaultLayout(slots.length,area))
                 :pickSplitLayout(s,slots.length,area);
  if(layout)s.pinned=true;
  s.slots=slots;s.full=null;s.stackOpen=null;
  if(!s.stackCur||slots.indexOf(s.stackCur)<0)s.stackCur=null;
  applySplitAll();
  Audio.sfx('open');
  toast('分屏 · 格子从编队右沿铺到右栏左沿（点 WINDOWS 回自由窗）');
}
function splitExit(){
  var s=ensureSplit();
  s.on=false;s.full=null;s.stackCur=null;s.stackOpen=null;
  $('#app').classList.remove('split');
  document.body.classList.remove('split');
  clearSplitGeom();
  if(typeof clearTileFit==='function')clearTileFit();
  renderWins();applyGeo();renderBar();renderFleetRail();
  renderFleetSceneBtn();renderSplitPicker();renderStackCell();renderSplitGrid();
  Audio.sfx('close');
  toast('已回自由窗口模式');
}
function splitToggle(force){
  var s=ensureSplit();
  var on=(force===undefined)?!s.on:!!force;
  if(on===s.on){if(on)applySplitAll();return;}
  if(on)splitEnter();else splitExit();
}
function winById(id){return state.wins.find(function(w){return w.id===id;})||null;}

/* 把一扇窗放进坞；坞满按原码口径淘汰最久没碰的那格 */
var splitTouched={};
function touchSplit(id){splitTouched[id]=Date.now();}
function splitPlace(id){
  var s=ensureSplit();touchSplit(id);
  if(id==='main'){setConMin(false);if(state.conMax)toggleConMax();}
  else{var w=winById(id);if(w)w.min=false;}
  if(!s.on){splitEnter();if(s.slots.indexOf(id)<0){s.slots=withMain(s.slots.concat([id]));applySplitAll();}return;}
  if(s.slots.indexOf(id)>=0){
    var idx=s.slots.indexOf(id),cap=splitCapacity(s.layout);
    if(idx>=cap){
      var slots=s.slots.slice(),last=Math.max(0,cap-1);
      slots[idx]=slots[last];slots[last]=id;s.slots=slots;
      s.full=null;s.stackCur=id;s.stackOpen=null;
    }else if(splitIsStack(s.layout,s.slots.length)&&idx>=SPLIT_STACK_SLOT){
      s.stackCur=id;s.stackOpen=id;s.full=null;
    }else if(s.full===id){s.full=null;}
    applySplitAll();return;
  }
  var area=readSplitFrame();
  var slots=s.slots.concat([id]);
  var layout=pickSplitLayout(s,slots.length,area);
  var stackedNow=splitIsStack(layout,slots.length);
  if(!stackedNow&&splitCapacity(layout)<slots.length){
    while(slots.length>splitCapacity(layout)){
      var victim=slots[0],oldest=Infinity;
      for(var i=0;i<slots.length;i++){var x=slots[i];if(x===id)continue;var at=splitTouched[x]||0;if(at<oldest){oldest=at;victim=x;}}
      if(victim===id)break;
      slots=slots.filter(function(v){return v!==victim;});
    }
  }
  s.slots=slots;s.layout=layout;s.full=null;
  var ix=slots.indexOf(id);
  if(stackedNow&&ix>=SPLIT_STACK_SLOT){s.stackCur=id;s.stackOpen=id;}
  else if(s.stackCur&&slots.indexOf(s.stackCur)<0)s.stackCur=null;
  applySplitAll();Audio.sfx('click');
}
function splitPark(id){
  var s=ensureSplit();
  if(s.slots.indexOf(id)<0)return;
  s.slots=s.slots.filter(function(x){return x!==id;});
  s.layout=pickSplitLayout(s,s.slots.length,readSplitFrame());
  if(s.full===id)s.full=null;
  if(!s.slots.length){splitExit();return;}
  applySplitAll();
}
function splitSetLayout(id){
  var s=ensureSplit(),area=readSplitFrame();
  s.layout=splitAvail(id,area)?id:splitDefaultLayout(s.slots.length,area);
  s.pinned=true;applySplitAll();Audio.sfx('click');
}
function stackIds(){var s=ensureSplit();return splitStackIds(s.slots,s.layout);}
function setStackCur(id){var s=ensureSplit();if(s.slots.indexOf(id)>=0){s.stackCur=id;renderStackCell();}}
function openStackWin(id){var s=ensureSplit();if(s.slots.indexOf(id)>=0){touchSplit(id);s.stackCur=id;s.stackOpen=id;applySplitAll();}}
function backToCards(){var s=ensureSplit();s.stackOpen=null;applySplitAll();}
function stepStack(dir){
  var ids=stackIds();if(ids.length<2)return;
  var s=ensureSplit(),cur=(s.stackCur&&ids.indexOf(s.stackCur)>=0)?s.stackCur:ids[0];
  var i=Math.max(0,Math.min(ids.length-1,ids.indexOf(cur)+dir));
  if(ids[i]===cur)return;
  s.stackCur=ids[i];renderStackCell();
}

/* ── 几何落地 ───────────────────────────────────────────────── */
function clearSplitGeom(){
  var c=$('#console');
  if(c){c.style.left='';c.style.top='';c.style.width='';c.style.height='';c.style.right='';c.style.bottom='';c.style.zIndex='';c.classList.remove('maxed');}
  state.wins.forEach(function(w){w.__splitGeom=null;});
  $$('[data-win]').forEach(function(el){
    el.style.left='';el.style.top='';el.style.width='';el.style.height='';
    el.style.zIndex='';el.classList.remove('split-hidden');
  });
}
function placeEl(el,r,z){
  el.style.left=r.x+'px';el.style.top=r.y+'px';
  el.style.width=r.w+'px';el.style.height=r.h+'px';
  el.style.right='auto';el.style.bottom='auto';
  if(z!=null)el.style.zIndex=String(z);
}
function applySplitAll(){
  var s=ensureSplit();
  if(!s.on){renderSplitPicker();renderFleetSceneBtn();return;}
  $('#app').classList.add('split');
  document.body.classList.add('split');
  var area=readSplitFrame();
  var rects=splitRects(s.layout,area,s.rx);
  var solo=s.full;
  var stack=stackIds();
  /* 主通讯台 */
  var c=$('#console');
  var mIdx=s.slots.indexOf(SPLIT_MAIN_ID);
  if(c){
    if(solo&&solo!==SPLIT_MAIN_ID){c.classList.add('split-hidden');c.style.display='none';}
    else{
      c.style.display='';c.classList.remove('split-hidden','maxed');
      var r=rects[mIdx>=0?mIdx:0]||rects[0];
      if(r)placeEl(c,r,20);
    }
  }
  /* 各窗 */
  state.wins.forEach(function(w){
    var el=document.querySelector('[data-win="'+w.id+'"]');
    if(!el)return;
    var i=s.slots.indexOf(w.id);
    if(i<0){el.classList.add('split-hidden');el.style.display='none';return;}
    el.style.display='';el.classList.remove('split-hidden');
    if(solo&&solo!==w.id){el.style.display='none';return;}
    /* 第 4 格起 = 后台卡片堆：只有被点开的那扇占用第 4 格，其余留在卡片里 */
    if(stack.length&&i>=SPLIT_STACK_SLOT){
      if(s.stackOpen===w.id){placeEl(el,rects[SPLIT_STACK_SLOT]||rects[0],21);}
      else{el.style.display='none';}
      return;
    }
    if(i>=rects.length){el.style.display='none';return;}   /* 容量不够 → 留在 WINDOWS 条上 */
    placeEl(el,rects[i]||rects[0],21);
    el.classList.toggle('solo',!!solo);
  });
  /* 时空隧道窗不进坞（沿用原码 v25 口径前状态）：分屏时压低到通讯台之下 */
  var GL=$('#gateLayer');if(GL)GL.style.zIndex='6';
  renderSplitPicker();renderFleetSceneBtn();renderStackCell();renderSplitGrid();settleWinZ();
  if(typeof paintCrewTiles==='function')paintCrewTiles();
}

/* ── 底部 WINDOWS 条里的版式选择器（原码 SplitLayoutPicker） ───── */
function renderSplitPicker(){
  var s=ensureSplit(),bar=$('#winBar');
  var old=$('#splitPicker');if(old)old.remove();
  if(!s.on)return;
  var area=readSplitFrame();
  var groups=[2,3,4];
  var stackN=splitStackIds(s.slots,s.layout).length;
  var curTxt=s.slots.length+' 格'+(stackN?' · 后台 '+stackN:'');
  var html='<div class="ck12-wbsplit" id="splitPicker"><span class="ck12-wbsplit-cur">'+curTxt+'</span>';
  groups.forEach(function(n){
    html+='<span class="ck12-wbgrp"><i class="ck12-wbg">'+n+'</i>';
    SPLIT_LAYOUTS.filter(function(l){return l.n===n;}).forEach(function(l){
      var ok=splitAvail(l.id,area),on=(l.id===s.layout);
      html+='<button class="ck12-wbsplit-b'+(on?' is-on':'')+(ok?'':' is-off')+'" data-sl="'+l.id+'" title="'+esc(splitWhy(l.id,area))+'"'+(ok?'':' disabled')+'>'+esc(l.label)+'</button>';
    });
    html+='</span>';
  });
  html+='<span class="ck12-wbsep"></span>'
    +'<button class="ck12-wbsplit-b is-exit" id="ckSplitExit" title="退出分屏 · 回自由窗口">⤢ 退出</button>';
  html+='</div>';
  bar.insertAdjacentHTML('beforeend',html);
  $$('#splitPicker [data-sl]').forEach(function(b){
    b.addEventListener('click',function(){splitSetLayout(b.dataset.sl);});
  });
  var ex=$('#ckSplitExit');if(ex)ex.addEventListener('click',function(){splitExit();});
  bar.hidden=false;
}

/* ── 第 4 格：后台卡片堆（原码 CockpitSplitStack 的手机式 pager） ── */
function renderStackCell(){
  var old=$('#splitStack');if(old)old.remove();
  var s=ensureSplit();if(!s.on)return;
  var ids=stackIds();if(!ids.length)return;
  if(s.stackOpen)return;               /* 展开中：这一格交回给那扇窗自己 */
  var area=readSplitFrame();
  var rects=splitRects(s.layout,area,s.rx);
  var r=rects[SPLIT_STACK_SLOT];if(!r)return;
  var curId=(s.stackCur&&ids.indexOf(s.stackCur)>=0)?s.stackCur:ids[0];
  var cur=Math.max(0,ids.indexOf(curId));
  var flowW=Math.max(140,r.w-18);
  var cardW=Math.round(Math.min(400,flowW*0.84));
  var step=Math.round(cardW*0.97);
  var cards=ids.map(function(id,i){
    var w=winById(id);var j=w?jobOf(w.job):null;
    var d=Math.abs(i-cur);
    var sc=d===0?1:d===1?0.9:0.82, op=d===0?1:d===1?0.62:0.2;
    return '<div class="ck12-stkcard'+(i===cur?' is-cur':'')+'" data-stk="'+id+'" '
      +'style="--i:'+i+';--sc:'+sc+';--op:'+op+'">'
      +'<div class="ck12-stkcard-h"><span class="ck12-stkcard-g">'+(STATE_EMO[(j&&j.status)||'wait']||'◌')+'</span>'
      +'<span class="ck12-stkcard-t">'+esc((j&&j.short)||(j&&j.title)||'会话')+'</span>'
      +'<span class="ck12-stkcard-n">'+(i+SPLIT_STACK_SLOT+1)+'</span></div>'
      +'<div class="ck12-stkcard-stage">'+(j?esc(j.agent||'等待接单'):'等待接单')+'</div>'
      +'<div class="ck12-stkcard-body"><div class="ck12-stkcard-line">阶段 '+(j?esc(j.st||j.status):'wait')+'</div>'
      +'<div class="ck12-stkcard-line is-dim">窗 #'+(s.slots.indexOf(id)+1)+'</div></div>'
      +'<div class="ck12-stkcard-freeze"><i></i>定格 · 点开恢复实时</div></div>';
  }).join('');
  var html='<div class="ck12-stk" id="splitStack" style="left:'+r.x+'px;top:'+r.y+'px;width:'+r.w+'px;height:'+r.h+'px">'
    +'<div class="ck12-stk-head">后台 '+ids.length+' 扇 · 定格内容 · 点中间的卡恢复实时</div>'
    +'<div class="ck12-stkflow" id="stkFlow" style="--cw:'+cardW+'px;--step:'+step+'px;--cur:'+cur+'">'+cards+'</div>'
    +'<div class="ck12-stkfoot"><button class="ck12-stkbtn" data-stkdir="-1"'+(cur===0?' disabled':'')+' title="上一扇（← 键）">◀</button>'
    +'<span class="ck12-stkpos"><b>'+(cur+1)+'</b> / '+ids.length+'</span>'
    +'<button class="ck12-stkbtn" data-stkdir="1"'+(cur>=ids.length-1?' disabled':'')+' title="下一扇（→ 键）">▶</button></div>'
    +'<div class="ck12-stkdots">'+ids.map(function(id,i){return '<i class="'+(i===cur?'is-on':'')+'"></i>';}).join('')+'</div>'
    +'</div>';
  $('#winLayer').insertAdjacentHTML('beforeend',html);
  $$('#splitStack [data-stk]').forEach(function(el){
    el.addEventListener('click',function(){
      var id=el.dataset.stk;
      if(id===curId)openStackWin(id);else setStackCur(id);
    });
  });
  $$('#splitStack [data-stkdir]').forEach(function(b){
    b.addEventListener('click',function(){stepStack(Number(b.dataset.stkdir));});
  });
  /* 拖动跟手（只改 --drag，松手吸附） */
  var flow=$('#stkFlow');
  if(flow){
    flow.addEventListener('pointerdown',function(e){
      if(e.button!==0)return;
      var sx=e.clientX,dx=0,moved=false;
      flow.classList.add('is-drag');
      var mv=function(ev){dx=ev.clientX-sx;if(Math.abs(dx)>4)moved=true;flow.style.setProperty('--drag',dx+'px');};
      var up=function(){
        window.removeEventListener('pointermove',mv);window.removeEventListener('pointerup',up);
        flow.classList.remove('is-drag');flow.style.removeProperty('--drag');
        if(!moved)return;
        var jump=Math.round(-dx/step);
        if(!jump)return;
        var ids2=stackIds();
        var nx=Math.max(0,Math.min(ids2.length-1,cur+jump));
        if(ids2[nx]&&ids2[nx]!==curId)setStackCur(ids2[nx]);
      };
      window.addEventListener('pointermove',mv);window.addEventListener('pointerup',up);
    });
  }
}

/* ── 格线拖动（2v 的主分割线） ─────────────────────────────── */
function renderSplitGrid(){
  var old=$('#splitGrid');if(old)old.remove();
  var s=ensureSplit();if(!s.on||s.full)return;
  var meta=splitMeta(s.layout);if(!meta.grip)return;
  var area=readSplitFrame(),rects=splitRects(s.layout,area,s.rx);
  if(!rects[0])return;
  var gx=Math.round(rects[0].x+rects[0].w+SPLIT_GAP/2);
  var html='<div class="ck12-sgrip" id="splitGrid" style="left:'+(gx-5)+'px;top:'+area.y+'px;height:'+area.h+'px" title="拖我改左右比例"></div>';
  $('#app').insertAdjacentHTML('beforeend',html);
  var g=$('#splitGrid');
  g.addEventListener('pointerdown',function(e){
    e.preventDefault();g.classList.add('is-drag');
    var area2=readSplitFrame();
    var mv=function(ev){
      var rx=(ev.clientX-area2.x)/area2.w;
      ensureSplit().rx=clampRatio(rx);
      applySplitAll();
    };
    var up=function(){window.removeEventListener('pointermove',mv);window.removeEventListener('pointerup',up);
      var gg=$('#splitGrid');if(gg)gg.classList.remove('is-drag');};
    window.addEventListener('pointermove',mv);window.addEventListener('pointerup',up);
  });
}

/* ── 分屏时编队搬进 HUD 的 SCENE pill（⬡ 编队 N ▾）───────────── */
function renderFleetSceneBtn(){
  var s=ensureSplit();
  var host=document.querySelector('#sceneRead');
  var old=$('#ckFleetBtn');
  if(!s.on){if(old)old.remove();$('#fleetrail').classList.remove('is-in-pop');return;}
  var n=(state.jobs&&state.jobs.length)||document.querySelectorAll('#fleetrail .fr').length;
  var html='<span class="ck12-scnbar" id="ckFleetBtn" title="展开编队（分屏时左栏收起，列表从这里下来）"><span class="ck-sb">⬡</span><span class="ck-st">编队 <b>'+(n||0)+'</b></span><span class="ck-sc">▾</span></span>';
  if(old)old.outerHTML=html;else host.insertAdjacentHTML('beforeend',html);
  var btn=$('#ckFleetBtn');
  if(btn&&!btn.dataset.bound){
    btn.dataset.bound='1';
    btn.addEventListener('click',function(e){
      e.stopPropagation();
      var rail=$('#fleetrail');
      var open=rail.classList.toggle('is-in-pop');
      if(open){
        var r=host.getBoundingClientRect();
        rail.style.left='calc(50% - '+(r.width/2)+'px)';
        rail.style.top=(r.bottom+8)+'px';
        rail.style.width=Math.max(300,r.width+40)+'px';
        rail.style.maxHeight=(innerHeight-r.bottom-70)+'px';
      }else{
        rail.style.left=rail.style.top=rail.style.width=rail.style.maxHeight='';
      }
      btn.classList.toggle('on',open);
    });
  }
}

/* ── 初始化 ───────────────────────────────────────────────── */
function initV23Split(){
  ensureSplit();
  /* WINDOWS 按钮 = 开关；chip = 落格 */
  var _renderBar=renderBar;
  window.renderBar=function(){
    _renderBar.apply(null,arguments);
    var bar=$('#winBar');
    var wl=bar&&bar.querySelector('.wl');
    if(wl&&!wl.dataset.bound){
      wl.dataset.bound='1';
      wl.setAttribute('role','button');wl.setAttribute('tabindex','0');
      wl.title='分屏 · 把主通讯与多条会话铺进同一块瓦片网格，再点回自由窗';
      wl.addEventListener('click',function(){splitToggle();});
      wl.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();splitToggle();}});
    }
    if(wl)wl.classList.toggle('on',ensureSplit().on);
    $$('[data-wb]',bar).forEach(function(b){
      if(b.dataset.splitbound)return;
      b.dataset.splitbound='1';
      b.addEventListener('click',function(e){
        if(!ensureSplit().on)return;      /* 自由窗时保持原行为（focusWin） */
        e.stopPropagation();e.preventDefault();
        splitPlace(b.dataset.wb);
      },true);
    });
    if(ensureSplit().on)renderSplitPicker();
  };
  var _renderWins=renderWins;
  window.renderWins=function(){
    _renderWins.apply(null,arguments);
    if(ensureSplit().on)applySplitAll();
    if(typeof paintCrewTiles==='function')paintCrewTiles();
    renderFleetSceneBtn();
  };
  var _applyGeo=applyGeo;
  window.applyGeo=function(){
    if(ensureSplit().on){applySplitAll();return;}
    _applyGeo.apply(null,arguments);
  };
  var _focusWin=focusWin;
  window.focusWin=function(id){
    _focusWin(id);
    var s=ensureSplit();
    if(s.on){if(s.slots.indexOf(id)>=0)splitPlace(id);else splitPlace(id);}
    if(typeof syncCrew==='function')syncCrew();
  };
  var _setConMin=setConMin;
  window.setConMin=function(v){
    var s=ensureSplit();
    if(s.on&&v){toast('分屏时主通讯台不能收起');return;}
    _setConMin(v);
    if(s.on)applySplitAll();
    if(typeof syncCrew==='function')syncCrew();
  };
  var _closeWin=closeWin;
  window.closeWin=function(id){
    _closeWin(id);
    var s=ensureSplit();
    if(s.on&&s.slots.indexOf(id)>=0)splitPark(id);
    renderBar();
  };
  var _minWin=minWin;
  window.minWin=function(id){
    _minWin(id);
    var s=ensureSplit();
    if(s.on&&s.slots.indexOf(id)>=0)splitPark(id);
    renderBar();
  };
  /* 分屏时新开的窗自动进坞（对齐生产 provider 口径） */
  var _openWin=openWin;
  window.openWin=function(jid){
    _openWin(jid);
    var s=ensureSplit();
    if(!s.on)return;
    var w=state.wins.filter(function(x){return x.job===jid;}).pop();
    if(w)splitPlace(w.id);
  };
  /* ⌥S 开关分屏（与原码一致） */
  window.addEventListener('keydown',function(e){
    if(e.altKey&&(e.key==='s'||e.key==='S')){e.preventDefault();splitToggle();}
  });
  /* 窗口尺寸变化重算 */
  window.addEventListener('resize',function(){if(ensureSplit().on)applySplitAll();});
  /* 点外面收编队浮层 */
  document.addEventListener('pointerdown',function(e){
    var rail=$('#fleetrail'),btn=$('#ckFleetBtn');
    if(!rail||!rail.classList.contains('is-in-pop'))return;
    if(e.target.closest('#fleetrail')||e.target.closest('#ckFleetBtn'))return;
    rail.classList.remove('is-in-pop');
    rail.style.left=rail.style.top=rail.style.width=rail.style.maxHeight='';
    if(btn)btn.classList.remove('on');
  });
  console.log('[v23] split dock ready');
}
