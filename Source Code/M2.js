// VA corridor policy (user preference, NOT a research-calibrated parameter or hard 50% constraint).
// For the VA case network, F01 = Hai Phong factory, D03 = Binh Duong DC.
function VA_corridorBackhaulCars_(t){
  if(!t||!t.backhaul||String(t.originId)!=='F01'||!(t.stops||[]).some(function(st){return String(st.id)==='D03';}))return 0;
  var b=t.backhaul, before=VA_returnKmV50_(b.emptyKmWithoutPickup),after=VA_returnKmV50_(b.emptyKmCombined),saving=VA_returnKmV50_(b.estimatedSavingVnd),q=Number(b.qtyCars);
  return String(b.pickupId)==='D03'&&String(b.dropoffId)==='F01'&&before!==null&&after!==null&&after<before&&saving!==null&&saving>0&&Number.isSafeInteger(q)&&q>0?q:0;
}
function VA_preferCorridorReturns_(plans){
  function cars(p){return (p.trips||[]).reduce(function(sum,t){return sum+VA_corridorBackhaulCars_(t);},0);}
  if(!plans.length)return plans;
  var max=Math.max.apply(null,plans.map(cars));
  return max>0?plans.filter(function(p){return cars(p)===max;}):plans;
}
function VA_returnUsage_(rows){
  var used=0,slots=0,known=0,withReturn=0;
  (rows||[]).forEach(function(r){var q=VA_returnKmV50_(r.returnCars),c=VA_returnKmV50_(r.slots);if(q!==null&&q>0){withReturn++;used+=q;if(c!==null&&c>=q&&c>0){slots+=c;known+=q;}}});
  return {returnCars:used,withReturnTrips:withReturn,returnSlotsOnLoadedTrips:slots,returnSlotFillPercent:slots>0&&known===used?100*used/slots:null};
}
// Quantity-based reservations: only M1 requests may be split across saved plans.
// Existing plans without this explicit protocol retain the whole-order lock.
function VA_M2_m1Allocation_(trips,decision){
  var a=Object.create(null),decl=decision&&decision.m1Allocation;
  if(!decl)return a;
  if(!decl||typeof decl!=='object'||Array.isArray(decl))throw Error('M2: sổ phân bổ không hợp lệ');
  Object.keys(decl).forEach(function(id){if(!/^M1BAL-/.test(id)||!Number.isSafeInteger(decl[id])||decl[id]<=0)throw Error('M2: lượng phân bổ không hợp lệ');a[id]=0;});
  (trips||[]).forEach(function(t){(t.stops||[]).forEach(function(st){var id=String(st.orderId),q=Number(st.qtyCars);if(!Object.prototype.hasOwnProperty.call(a,id))return;if(!Number.isSafeInteger(q)||q<=0)throw Error('M2: số xe trong chuyến không hợp lệ');a[id]+=q;});});
  Object.keys(a).forEach(function(id){if(a[id]!==decl[id])throw Error('M2: sổ phân bổ không khớp chuyến '+id);});
  return a;
}
// Capacity-profile split seed: heterogeneous fleet, one candidate trip per available resource.
// Quantities are preserved. Every resulting trip must still pass the existing route/load/quota checks.
function VA_M2_capacityPieces_(qty,caps){
  if(!Number.isSafeInteger(qty)||qty<=0)throw Error('Số ô tô không hợp lệ');
  var a=caps.filter(function(c){return Number.isSafeInteger(c)&&c>0;}).sort(function(x,y){return y-x;});
  if(!a.length)return [];
  var left=qty,out=[];
  a.forEach(function(c){if(left>0){var q=Math.min(c,left);out.push(q);left-=q;}});
  while(left>0){var q=Math.min(a[0],left);out.push(q);left-=q;}
  return out;
}
// V51: three-objective minimization on a comparable, feasible pool.
// Missing external/own distance is NOT zero. Drop the distance objective for the
// entire comparison if any relevant candidate is unknown (never per-candidate).
function VA_emptyTripV51_(t){
  if(!t||/^3PL/.test(String(t.mode||t.kind||''))||t.quoteId)return null;
  return VA_returnKmV50_(t.emptyKm);
}
function VA_emptySumV51_(trips){
  var sum=0;for(var i=0;i<trips.length;i++){var e=VA_emptyTripV51_(trips[i]);if(e===null)return null;sum+=e;}return Math.round(sum*1000)/1000;
}
function VA_objectiveFrontV51_(rows,vector,useEmpty){
  var a=rows.map(function(r,i){var v=vector(r);return {r:r,c:v[0],t:v[1],e:useEmpty?v[2]:0,i:i};});
  a.sort(function(x,y){return x.c-y.c||x.t-y.t||x.e-y.e||x.i-y.i;});
  var ts=Array.from(new Set(a.map(function(x){return x.t;}))).sort(function(x,y){return x-y;}),ix=new Map(ts.map(function(t,i){return [t,i+1];})),tree=new Array(ts.length+1).fill(Infinity),out=[];
  a.forEach(function(x){var k=ix.get(x.t),best=Infinity;for(var j=k;j>0;j-=j&-j)best=Math.min(best,tree[j]);if(best<=x.e)return;out.push(x.r);for(var j=k;j<tree.length;j+=j&-j)tree[j]=Math.min(tree[j],x.e);});
  return out;
}
function VA_compareV51_(a,b,useEmpty){return a[0]<=b[0]&&a[1]<=b[1]&&(!useEmpty||a[2]<=b[2]);}
function VA_objectivePickV51_(rows,vector,goal,w,useEmpty){
  if(!rows.length)return null;
  var a=rows.map(function(r,i){return {r:r,v:vector(r),i:i};}),n=useEmpty?3:2;
  var lo=Array.from({length:n},function(_,j){return Math.min.apply(null,a.map(function(x){return x.v[j];}));}),hi=Array.from({length:n},function(_,j){return Math.max.apply(null,a.map(function(x){return x.v[j];}));});
  function norm(v,j){return hi[j]===lo[j]?0:(v[j]-lo[j])/(hi[j]-lo[j]);}
  // Equal relative coefficients by default; distance retains 1/3 of normalized weight.
  // w adjusts the ratio of the remaining cost/time weights. Policy, not fitted weights.
  function score(v){if(goal==='COST')return v[0];if(goal==='TIME'||goal==='SERVICE')return v[1];if(goal==='EMPTY')return useEmpty?v[2]:v[0];return Math.max(w*norm(v,0),(1-w)*norm(v,1),useEmpty?0.5*norm(v,2):0);}
  a.sort(function(x,y){var d=score(x.v)-score(y.v);if(d)return d;if(goal==='BALANCED'){var sum=function(v){return w*norm(v,0)+(1-w)*norm(v,1)+(useEmpty?0.5*norm(v,2):0);};d=sum(x.v)-sum(y.v);if(d)return d;}return (goal==='TIME'||goal==='SERVICE'?x.v[0]-y.v[0]:goal==='COST'?x.v[1]-y.v[1]:0)||(useEmpty?x.v[2]-y.v[2]:0)||x.v[0]-y.v[0]||x.v[1]-y.v[1]||x.i-y.i;});
  return {row:a[0].r,score:score(a[0].v),min:lo,max:hi};
}
// Shared metrics; targetPercent/targetMet are legacy reference fields only (not solver constraints).
// V55: meaningful operating profiles; alternative solutions may be dominated.
// Distinguish load partitions, carrier types, stop sequences and return assignments.
function VA_M2_strategyShapeV55_(trips){
  return JSON.stringify((trips||[]).map(function(t){return JSON.stringify([t.mode,t.typeId||t.slots,t.originId,t.mode==='3PL'?(t.quoteId||''):'',(t.stops||[]).map(function(st){return [st.orderId,st.id,Number(st.qtyCars)];}),t.backhaul?[t.backhaul.returnId,t.backhaul.qtyCars]:null]);}).sort());
}
// Keep best feasible representatives per operational shape for cost, time and empty distance.
// Bounded archive; it is NOT the Pareto frontier. Do not use it to claim global optimality.
function VA_M2_archiveV55_(){
  var groups=new Map(),limit=96,discarded=0;
  function cmp(a,b,goal){var at=a.time===null?Infinity:a.time,bt=b.time===null?Infinity:b.time,ae=a.empty===null?Infinity:a.empty,be=b.empty===null?Infinity:b.empty;return (goal==='TIME'?at-bt||a.c-b.c:goal==='EMPTY'?ae-be||a.c-b.c||at-bt:a.c-b.c||at-bt)||ae-be||0;}
  return {add:function(p){if(p.time===null)return;var k=VA_M2_strategyShapeV55_(p.trips),g=groups.get(k);if(!g){if(groups.size>=limit){discarded++;return;}g={};groups.set(k,g);}['COST','TIME','EMPTY'].forEach(function(goal){if(!g[goal]||cmp(p,g[goal],goal)<0)g[goal]=p;});},rows:function(){var out=new Set();groups.forEach(function(g){Object.keys(g).forEach(function(k){out.add(g[k]);});});return Array.from(out);},stats:function(){return {shapes:groups.size,discarded:discarded,limit:limit};}};
}
// Preserve the unconstrained cost endpoint, then optimize the service and balanced
// objectives independently on distinct operating profiles. Prefer distinct KPI vectors
// if possible; otherwise keep a real operational difference, or report no alternative.
// A dominated alternative is explicitly labelled, with its regret against the independent optimum.
// V56: only meaningful nondominated trade-offs; no expensive copy labelled faster.
function VA_M2_diverseChoicesV55_(comparable,front,useEmpty){
  var timed=comparable.filter(function(p){return p.summary.deliveryMakespanMin!==null&&Number.isFinite(p.summary.deliveryMakespanMin);});
  var vec=function(p){var x=p.summary;return [x.costVnd,x.deliveryMakespanMin,x.optimizationEmptyKm];};
  var base=front.length?front:timed, chosen={};
  if(!base.length){var first=comparable.slice().sort(function(a,b){return a.summary.costVnd-b.summary.costVnd;})[0];if(!first)throw Error('M2: không có nghiệm khả thi');['COST','SERVICE','BALANCED'].forEach(function(g){chosen[g]={row:first,reference:first,score:first.summary.costVnd,min:[],max:[],alternative:false,dominated:false,objectiveGap:0,costDelta:0,timeDelta:null,emptyDelta:null,distinctCandidates:0};});return chosen;}
  var cost=VA_objectivePickV51_(base,vec,'COST',0.5,useEmpty),fast=VA_objectivePickV51_(base,vec,'SERVICE',0.5,useEmpty),balance=VA_objectivePickV51_(base,vec,'BALANCED',0.5,useEmpty);
  [['COST',cost],['SERVICE',fast],['BALANCED',balance]].forEach(function(pair){var r=pair[1];chosen[pair[0]]={row:r.row,reference:r.row,score:r.score,min:r.min,max:r.max,alternative:false,dominated:false,objectiveGap:0,costDelta:0,timeDelta:0,emptyDelta:useEmpty?0:null,distinctCandidates:base.length};});
  return chosen;
}
// Throughput is read from the VA simulation, not inferred from the objective name.
function VA_M2_handlingMinV56_(node,qty,minimum){
  var q=Number(qty),r=Number(node&&node.handling_cars_hour),m=Number(minimum);
  if(!Number.isFinite(m)||m<0)m=0;
  return Math.max(m,Number.isSafeInteger(q)&&q>0&&Number.isFinite(r)&&r>0?Math.ceil(60*q/r):0);
}
// Cumulative interval capacity: half-open [start,end). A bay is used by one carrier at a time.
// Capacity in nodes/loading_bays or dealers/bays. Missing capacity is not silently set to 1.
function VA_M2_bayStartV56_(node,events,earliest,duration){
  var cap=Number(node&&(node.loading_bays!=null?node.loading_bays:node.bays));
  if(!Number.isSafeInteger(cap)||cap<1||!(duration>0))return earliest;
  var id=String(node.node_id||node.dealer_id),a=(events||[]).filter(function(e){return e.nodeId===id&&e.end>earliest&&e.end>e.start;});
  var t=earliest;
  for(var k=0;k<=a.length;k++){
    var points=[{at:t,d:1},{at:t+duration,d:-1}];a.forEach(function(e){if(e.start<t+duration&&e.end>t){points.push({at:Math.max(t,e.start),d:1},{at:Math.min(t+duration,e.end),d:-1});}});
    points.sort(function(x,y){return x.at-y.at||x.d-y.d;});var count=0,conflict=null;
    for(var i=0;i<points.length;i++){count+=points[i].d;if(count>cap){conflict=points[i].at;break;}}
    if(conflict===null)return t;
    var end=Math.min.apply(null,a.filter(function(e){return e.start<=conflict&&e.end>conflict;}).map(function(e){return e.end;}));if(!Number.isFinite(end)||end<=t)return Infinity;t=end;
  }return Infinity;
}
function VA_returnKmV50_(v){return v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;}
function VA_returnKpiV50_(rows,basis){
  var base=0,actual=0,missing=0;rows=rows||[];
  rows.forEach(function(r){var b=VA_returnKmV50_(r.baselineKm),a=VA_returnKmV50_(r.actualKm);if(b===null||a===null){missing++;return;}base+=b;actual+=a;});
  var valid=rows.length>0&&missing===0&&base>0,pct=valid?100*(base-actual)/base:null;
  return {targetPercent:50,tripCount:rows.length,coveredTrips:rows.length-missing,missingTrips:missing,baselineKm:missing?null:base,actualKm:missing?null:actual,reductionPercent:pct,targetMet:valid?pct>=50:null,basis:basis};
}
function VA_returnScopeCostV50_(t){
  var b=t.backhaul,credit=b&&VA_returnKmV50_(b.separateTripEstimateVnd),saving=b&&Number(b.estimatedSavingVnd),direct=b&&VA_returnKmV50_(b.emptyKmWithoutPickup),combined=b&&VA_returnKmV50_(b.emptyKmCombined);
  return Number(t.costVnd)-(credit!==null&&credit!==undefined&&Number.isFinite(saving)&&saving>0&&direct!==null&&combined!==null&&combined<direct?credit:0);
}
// Shared incremental cost model. Blank fields are unknown, NOT zero.
function VA_multiDayExtraV48_(profiles,typeId,departure,end){
  var days=Math.max(0,Math.floor(end/1440)-Math.floor(departure/1440));
  if(!days)return {complete:true,extra:0,overnights:0,occupiedDays:1};
  var p=(profiles||[]).find(function(r){return String(r.type_id)===String(typeId);})||{};
  function valid(x){return x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x))&&Number(x)>=0;}
  if(!valid(p.incremental_overnight_vnd)||!valid(p.incremental_allowance_vnd_day))return {complete:false,extra:null,overnights:days,occupiedDays:days+1};
  return {complete:true,extra:days*Number(p.incremental_overnight_vnd)+(days+1)*Number(p.incremental_allowance_vnd_day),overnights:days,occupiedDays:days+1};
}
// V48: windows relative to the planning date, never repeat a dated order every day.
function VA_returnWindowV48_(r,day){
  function val(x){return x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x));}
  function offset(x){if(x===null||x===undefined||x==='')return 0;var d;if(x instanceof Date)d=Utilities.formatDate(x,'Asia/Ho_Chi_Minh','yyyy-MM-dd');else{var text=String(x).trim();if(/^\d{4}-\d{2}-\d{2}T/.test(text)){var stamp=Date.parse(text);if(!Number.isFinite(stamp))return NaN;d=Utilities.formatDate(new Date(stamp),'Asia/Ho_Chi_Minh','yyyy-MM-dd');}else d=text;}if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return NaN;var t=Date.parse(d+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===d?(t-Date.parse(day+'T00:00:00Z'))/60000:NaN;}
  function abs(x,d){if(!val(x))return NaN;var n=Number(x);return d!==null&&d!==undefined&&d!==''?(n>=0&&n<=1440?offset(d)+n:NaN):n;}
  var start=abs(r.earliest_min,r.ready_date||r.planning_date),end=abs(r.latest_min,r.pickup_deadline_date||r.ready_date||r.planning_date),due=val(r.return_deadline_min)?abs(r.return_deadline_min,r.return_deadline_date):null,svc=val(r.service_min)?Number(r.service_min):NaN,unload=val(r.return_unload_min)?Number(r.return_unload_min):null;
  if(![start,end,svc].every(Number.isFinite)||end<start||end<0||svc<0||due!==null&&!Number.isFinite(due)||unload!==null&&unload<0)return null;
  return {start:start,end:end,due:due,service:svc,unload:unload};
}

// V29: common cost and 3PL schedule contract for M2/M3. No external bookings.
function VA_costRatesV29_(type, profiles) {
  var p=(profiles||[]).find(function(r){return String(r.type_id)===String(type.type_id);});
  if(!p)throw new Error('Thiếu vehicle_cost_profiles: '+type.type_id);
  var out=Object.assign({},type), keys={loaded_rate_vnd_km:'run_vnd_km',empty_rate_vnd_km:'empty_run_vnd_km',fixed_trip_vnd:'fixed_vnd',handling_vnd_car:'handling_vnd_car',waiting_vnd_hour:'waiting_vnd_hour'};
  Object.keys(keys).forEach(function(k){var v=p[k];if(v==null||v===''||!Number.isFinite(Number(v))||Number(v)<0)throw new Error('Định mức chi phí thiếu/sai: '+type.type_id+'.'+k);out[keys[k]]=Number(v);});
  return out;
}
function VA_quoteDateV29_(v){
  if(v instanceof Date)return Utilities.formatDate(v,'Asia/Ho_Chi_Minh','yyyy-MM-dd');
  if(typeof v==='number'&&v>20000&&v<80000)return new Date(Date.UTC(1899,11,30)+Math.floor(v)*86400000).toISOString().slice(0,10);
  var s=String(v||'');return /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(s)?s.slice(0,10):'';
}
function VA_quoteSimulationV40_(q,c){
  return !!(q&&c&&String(q.source_type)==='SIMULATED_SERVICE_NOT_COMMERCIAL_OFFER'&&String(c.status)==='SIMULATION_ONLY'&&String(c.commercial_confirmed)==='0'&&['1','true'].includes(String(q.approval_target_sim).toLowerCase())&&String(q.charging_unit)==='CAR'&&/^SHARED_/.test(String(q.service_level))&&String(c.allowed_sku_ids_sim||'').trim());
}
function VA_quoteSkuV40_(spec,skuId){return !!spec&&(!spec.skuIds.length||spec.skuIds.includes(String(skuId)));}
function VA_quoteSpecV29_(q,c){
  if(!q||!c)return null;
  if(c.reserved_slots instanceof Date||/^\d{4}-\d{2}-\d{2}/.test(String(c.reserved_slots)))throw new Error('[M2] reserved_slots '+q.quote_id+' không phải số chỗ nguyên; kiểm tra giá trị gốc, không tự ghi đè.');
  var reserved=Number(c.reserved_slots),capacity=Number(q.capacity_cars);
  if(c.reserved_slots==null||c.reserved_slots===''||!Number.isSafeInteger(reserved)||reserved<=0||!Number.isSafeInteger(capacity)||capacity<=0||reserved>capacity)throw new Error('[M2] reserved_slots '+q.quote_id+' không hợp lệ so với capacity_cars.');
  var sim=VA_quoteSimulationV40_(q,c),approved=['1','true'].includes(String(q.approved).toLowerCase());
  if(!approved&&!sim)return null;
  var skuIds=String(c.allowed_sku_ids_sim||'').split(';').map(function(x){return x.trim();}).filter(Boolean);
  // New simulated shared offers are never eligible without explicit SKU scope.
  if(['Q-001-G','Q-002-G','Q-002-S'].includes(String(q.quote_id))&&!skuIds.length)return null;
  var validFrom=VA_quoteDateV29_(q.valid_from),validTo=VA_quoteDateV29_(q.valid_to);
  var fields=['quota_trips','used_trips','capacity_cars','pickup_min','cutoff_min','lead_hours'];
  if(!validFrom||!validTo||validFrom>validTo||fields.some(function(k){return q[k]==null||q[k]===''||!Number.isFinite(Number(q[k]))||Number(q[k])<0;}))return null;
  if(!['TRIP','CAR'].includes(String(q.charging_unit))||q.cost_scope!=='DOOR_TO_DOOR_PRE_VAT'||String(q.capacity_pool_id)!==String(c.capacity_pool_id)||String(c.quota_period)!=='MONTH')return null;
  var quota=Number(q.quota_trips),used=Number(q.used_trips),cap=Math.min(Number(q.capacity_cars),Number(c.reserved_slots));
  var pickup=Number(q.pickup_min),cutoff=Number(q.cutoff_min),lead=Number(q.lead_hours)*60;
  if(c.reserved_slots==null||c.reserved_slots===''||![quota,used,cap,pickup,cutoff,lead].every(Number.isSafeInteger)||quota!==Number(c.quota_trips)||quota<=used||cap<=0||pickup>=1440||cutoff>pickup||lead<=0||!q.capacity_pool_id)return null;
  var price=Number(q.charging_unit==='CAR'?q.rate_vnd_car:q.price_trip_vnd),min=q.charging_unit==='CAR'?Number(q.min_billable_cars):1;
  if(!Number.isSafeInteger(price)||price<=0||!Number.isSafeInteger(min)||min<1||min>cap)return null;
  var days=String(q.service_days||'').toUpperCase(),week=['SUN','MON','TUE','WED','THU','FRI','SAT'];
  if(days!=='MON-SUN'&&!days.split(/[;,]/).every(function(k){return week.includes(k.trim());}))return null;
  return {from:validFrom,to:validTo,quota:quota,used:used,cap:cap,pickup:pickup,cutoff:cutoff,lead:lead,price:price,min:min,unit:String(q.charging_unit),days:days,pool:String(q.capacity_pool_id),power:String(c.allowed_powertrain_sim||'').split(';'),condition:String(c.allowed_condition_sim||'').split(';'),skuIds:skuIds,simulationOnly:sim};
}
function VA_quoteCostV29_(spec,qty){return spec.unit==='CAR'?Math.max(qty,spec.min)*spec.price:spec.price;}
// V33: time objective = completion of handover, not truck arrival.
function VA_completionMinV33_(s){
  if(!s)return null;
  if(s.completionMin!=null&&s.completionMin!==''&&Number.isFinite(Number(s.completionMin))&&Number(s.completionMin)>=0)return Number(s.completionMin);
  var a=s.arrivalMin==null?s.estimatedArrivalMin:s.arrivalMin,v=s.serviceMin;
  return a!=null&&a!==''&&v!=null&&v!==''&&Number.isFinite(Number(a))&&Number.isFinite(Number(v))&&Number(a)>=0&&Number(v)>=0?Number(a)+Number(v):null;
}
// Latest completed outbound handover (minutes from planning D0), not sum of trip durations.
function VA_deliveryFinishV53_(stops){
  if(!Array.isArray(stops)||!stops.length)return null;
  var latest=0;for(var i=0;i<stops.length;i++){var t=VA_completionMinV33_(stops[i]),q=Number(stops[i].qtyCars);if(t===null||!Number.isFinite(t)||!Number.isSafeInteger(q)||q<=0)return null;latest=Math.max(latest,t);}return latest;
}
function VA_quoteScheduleV29_(spec,day,stops,origin,dest,bookingMin){
  // Planning origin D0 00:00 local; booking clock distinct from cargo ready. No real-time booking claim.
  if(!spec||!origin||!dest||!stops.length)return null;
  var base=Date.parse(day+'T00:00:00Z'),week=['SUN','MON','TUE','WED','THU','FRI','SAT'];
  if(!Number.isFinite(base))return null;
  for(var d=0;d<32;d++){
    var dt=new Date(base+d*86400000),date=dt.toISOString().slice(0,10),p=d*1440+spec.pickup,a=p+spec.lead;
    if(date<spec.from||date>spec.to||d*1440+spec.cutoff<bookingMin||spec.days!=='MON-SUN'&&!spec.days.split(/[;,]/).map(function(k){return k.trim();}).includes(week[dt.getUTCDay()]))continue;
    if(spec.pickup<Number(origin.open_min)||spec.pickup>=Number(origin.close_min))continue;
    // Unconfirmed simulated lead scope: conservatively model lead as arrival, then service once.
    // Do not claim that this is a verified carrier SLA.
    var am=a%1440, open=Number(dest.open_min), close=Number(dest.close_min), clock=a, times=[];
    if(!Number.isFinite(open)||!Number.isFinite(close)||am<open||am>=close)continue;
    var ok=stops.every(function(s){
      var due=Date.parse(s.needBy+'T00:00:00Z'), raw=s.service==null?s.serviceMin:s.service;
      if(raw==null||raw===''||!Number.isFinite(Number(raw))||Number(raw)<0)return false;
      var service=VA_M2_handlingMinV56_(dest,s.qtyCars,Math.max(Number(raw),Number(dest.service_min||0))),end=clock+service;
      if(!Number.isFinite(due)||!Number.isFinite(Number(s.ready))||!Number.isFinite(Number(s.deadline))||p<Number(s.ready)||end>(due-base)/60000+Number(s.deadline)||end>Math.floor(a/1440)*1440+close)return false;
      times.push({arrival:clock,completion:end,service:service});clock=end;return true;
    });
    if(ok)return {pickup:p,arrival:a,completion:clock,times:times,timeBasis:'LEAD_AS_ARRIVAL_SIM_CONSERVATIVE'};
  }return null;
}
/**
 * VA Logistics / M2 — Gom đơn, phân xe, so sánh và bàn giao M3.
 */
var VA_M2 = (function () {
  'use strict';
  var TZ='Asia/Ho_Chi_Minh', MAX_TASKS=72, MAX_STOPS=4, MAX_PLANS=250;
  var SCENARIOS=['BALANCED','COST','SERVICE'];
  var TABLES=['orders','returns','vehicles','vehicle_types','drivers','shifts',
    'maintenance','compatibility','skus','nodes','dealers','road_arcs',
    'carrier_quotes','carrier_service_constraints','carrier_partners','vehicle_cost_profiles','m1_transfer_requests','WORKFLOW_LINKS','VA_CONFIG'];
  var PLAN_HEADERS=['plan_id','planning_date','scenario','status','created_at',
    'approved_at','approved_by','source_hash','request_id','summary_json','trips_json','unserved_json'];
  function fail_(s) { throw new Error('[M2] ' + s); }
  function num_(x, field, allowZero) {
    if (x === '' || x == null || typeof x === 'boolean') fail_('Thiếu số ' + field);
    var n = Number(x);
    if (!Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) fail_('Số không hợp lệ: ' + field);
    return n;
  }
  function flag_(x) { return x === true || x === 1 || String(x).trim().toUpperCase() === 'TRUE' || String(x).trim() === '1'; }
  function localDate_(v) {
    if (v==null || v==='') return '';
    if (v instanceof Date) return Utilities.formatDate(v,TZ,'yyyy-MM-dd');
    if(typeof v==='number'&&v>=20000&&v<80000)return new Date(Date.UTC(1899,11,30)+Math.round(v*86400000)).toISOString().slice(0,10);
    var s=String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var d=new Date(s);
    return isNaN(d.getTime())?'':Utilities.formatDate(d,TZ,'yyyy-MM-dd');
  }
  function date_(x) {
    var s = localDate_(x);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) fail_('Ngày phải dạng YYYY-MM-DD');
    var d = new Date(s + 'T00:00:00Z');
    if (isNaN(d.getTime()) || d.toISOString().slice(0,10) !== s) fail_('Ngày không tồn tại');
    return s;
  }
  function local_(v) {
    if (v == null || v === '') return null;
    var d;
    if (v instanceof Date) d = v;
    else if (typeof v === 'number') {if(v<20000||v>=80000)return null;d = new Date(Date.UTC(1899,11,30)+Math.round(v*86400000)-7*3600000);}
    else d = new Date(v);
    if (isNaN(d.getTime())) return null;
    return {date:Utilities.formatDate(d,TZ,'yyyy-MM-dd'),min:Number(Utilities.formatDate(d,TZ,'HH'))*60+Number(Utilities.formatDate(d,TZ,'mm'))};
  }
  function all_(id,max) {
    var v = VA_readTable_(id,{offset:0,limit:max||3000});
    if (v.total !== v.rows.length) fail_('Bảng '+id+' vượt giới hạn đọc '+(max||3000));
    return v.rows;
  }
  function by_(rows,key) { var o={}; rows.forEach(function(r){o[String(r[key])]=r;});return o; }
  function rnd_(n){return Math.round(n*10)/10;}
  // Keep original estimate; disclose actual inputs and explicit rounding adjustment.
  function waitingCost_(type,minutes,billing){
    return (billing==='CEIL_HOUR'?Math.ceil(minutes/60):minutes/60)*Number(type.waiting_vnd_hour);
  }
  function ownCost_(type,km,emptyKm,units,returnUnits,tolls,wait,billing){
    wait=wait==null?0:wait;
    var waiting=waitingCost_(type,wait,billing);
    var rate=Number(type.run_vnd_km),emptyRate=Number(type.empty_run_vnd_km),handlingRate=Number(type.handling_vnd_car);
    var fixed=Number(type.fixed_vnd), loaded=km-emptyKm;
    if(![rate,emptyRate,handlingRate,fixed,km,emptyKm,units,returnUnits,tolls,wait,waiting].every(function(x){return Number.isFinite(x)&&x>=0;})||loaded<-1e-7)fail_('Chi phi chuyen khong hop le: '+type.type_id);
    var total=Math.round(fixed+Math.max(0,loaded)*rate+emptyKm*emptyRate+(units+returnUnits)*handlingRate+tolls+waiting);
    var p={basis:'OWN_OD_ESTIMATE',totalVnd:total,fixedVnd:Math.round(fixed),distanceVnd:Math.round(Math.max(0,loaded)*rate+emptyKm*emptyRate),
      loadedDistanceVnd:Math.round(Math.max(0,loaded)*rate),emptyDistanceVnd:Math.round(emptyKm*emptyRate),
      outboundHandlingVnd:Math.round(units*handlingRate),returnHandlingVnd:Math.round(returnUnits*handlingRate),tollsVnd:Math.round(tolls),
      waitingVnd:Math.round(waiting),waitMin:wait,waitingRateVndHour:Number(type.waiting_vnd_hour),waitBilling:billing||'PER_MINUTE',rateVndKm:rate,emptyRateVndKm:emptyRate,handlingVndCar:handlingRate,calculationKm:km,calculationEmptyKm:emptyKm};
    p.roundingVnd=total-p.fixedVnd-p.distanceVnd-p.outboundHandlingVnd-p.returnHandlingVnd-p.tollsVnd-p.waitingVnd;
    return {total:total,breakdown:p};
  }
  function summarizeCosts_(trips){
    var s={fixedVnd:0,distanceVnd:0,loadedDistanceVnd:0,emptyDistanceVnd:0,outboundHandlingVnd:0,returnHandlingVnd:0,tollsVnd:0,waitingVnd:0,quotedVnd:0,incrementalMultiDayVnd:0,roundingVnd:0,unclassifiedVnd:0,totalVnd:0};
    trips.forEach(function(t){var p=t.costBreakdown;s.totalVnd+=Number(t.costVnd);if(!p){s.unclassifiedVnd+=Number(t.costVnd);return;}
      Object.keys(s).forEach(function(k){if(k!=='totalVnd'&&k!=='unclassifiedVnd'&&p[k]!=null)s[k]+=Number(p[k]);});});
    return s;
  }
  function hash_(x){var bytes=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,JSON.stringify(x),Utilities.Charset.UTF_8);return bytes.map(function(b){return ('0'+(b&255).toString(16)).slice(-2);}).join('');}
  function load_(date) {
    var data={}; TABLES.forEach(function(id){data[id]=all_(id,id==='road_arcs'?8000:6000);});
    data.nodesById=by_(data.nodes,'node_id');
    data.dealersById=by_(data.dealers,'dealer_id');
    data.skusById=by_(data.skus,'sku_id');
    var specText=PropertiesService.getScriptProperties().getProperty('M3_TRUCK_SPECS_JSON')||'{}',specs;
    try{specs=JSON.parse(specText);}catch(e){fail_('M3_TRUCK_SPECS_JSON phải là JSON hợp lệ');}
    if(!specs||Array.isArray(specs)||typeof specs!=='object')fail_('Thông số xe phải là JSON object');
    data.vehicle_types=VA_M3_effectivePayloadTypes_(data.vehicle_types,specs).map(function(t){return VA_costRatesV29_(t,data.vehicle_cost_profiles);});
    data.quoteConstraints=by_(data.carrier_service_constraints,"quote_id");data.carrierById=by_(data.carrier_partners,"carrier_id");
    data.vehicle_types.forEach(function(t){
      ['fixed_vnd','run_vnd_km','handling_vnd_car','waiting_vnd_hour','payload_kg','slots'].forEach(function(k){num_(t[k],'vehicle_types '+t.type_id+'.'+k,['fixed_vnd','handling_vnd_car','waiting_vnd_hour'].indexOf(k)>=0);});
    });
    data.typeById=by_(data.vehicle_types,'type_id');
    var billing=String(PropertiesService.getScriptProperties().getProperty('M3_WAIT_BILLING')||'');
    data.waitBilling=billing==='CEIL_HOUR'?'CEIL_HOUR':'PER_MINUTE';
    // Strictly reject broken numeric inputs; never silently convert a spreadsheet error to zero.
    data.invalidArcs=[];
    data.road_arcs.forEach(function(a){
      var key=String(a.from_id)+'>'+String(a.to_id);
      var km=num_(a.km,'road_arcs '+key+'.km',true),minutes=num_(a.drive_min,'road_arcs '+key+'.drive_min',true);num_(a.toll_vnd,'road_arcs '+key+'.toll_vnd',true);
      if(km===0||minutes===0)data.invalidArcs.push(key);
    });
    // Chính sách mô phỏng có thể cấu hình trong VA_CONFIG.
    // Không áp một luật cấm ghép EV/ICE chung nếu hồ sơ vận tải không quy định.
    var settings=by_(data.VA_CONFIG,'key');
    data.separateEnergy=String(settings.M2_NO_MIX_ENERGY&&settings.M2_NO_MIX_ENERGY.value||'0').trim()==='1';
    // Hồ sơ tầng/slot là dữ liệu bổ sung tùy chọn. Không có thì vẫn vẽ minh họa,
    // nhưng M3 phải đối chiếu hồ sơ xếp tải đã phê duyệt trước khi thực thi.
    data.deckSpecs={};
    var conf=String(settings.M2_DECK_LAYOUT_JSON&&settings.M2_DECK_LAYOUT_JSON.value||'').trim();
    if(conf){
      try{ data.deckSpecs=JSON.parse(conf); }
      catch(e){fail_('VA_CONFIG.M2_DECK_LAYOUT_JSON không phải JSON hợp lệ');}
      if(!data.deckSpecs||Array.isArray(data.deckSpecs)||typeof data.deckSpecs!=='object')
        fail_('Cấu hình tầng xe lồng phải là object theo type_id');
    }
    data.arcsByPair={};
    data.road_arcs.forEach(function(r){
      var key=String(r.from_id)+'>'+String(r.to_id);
      if(!data.arcsByPair[key] && Number(r.km)>0) data.arcsByPair[key]=r;
    });
    data.compatByKey={};
    data.compatibility.forEach(function(r){data.compatByKey[String(r.type_id)+'|'+String(r.sku_id)+'|'+String(r.condition)]=r;});
    data.shiftsByDriver={};
    data.shifts.forEach(function(r){
      var a=local_(r.start_at),b=local_(r.end_at);
      if(a && b && a.date===date && b.date===date && b.min>a.min){
        var id=String(r.driver_id);
        if(!data.shiftsByDriver[id])data.shiftsByDriver[id]=[];
        data.shiftsByDriver[id].push({start:a.min,end:b.min});
      }
    });
    function absolute_(v){var t=local_(v);return t?Math.round((Date.parse(t.date+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86400000)*1440+t.min:null;}
    data.multiShiftsByDriver={};data.multiMaintenanceByVehicle={};
    data.shifts.forEach(function(x){var a=absolute_(x.start_at),b=absolute_(x.end_at),id=String(x.driver_id);if(a!==null&&b!==null&&a>=0&&b>a&&Math.floor(a/1440)===Math.floor((b-1e-8)/1440)){(data.multiShiftsByDriver[id]||(data.multiShiftsByDriver[id]=[])).push({start:a,end:b});}});
    Object.keys(data.multiShiftsByDriver).forEach(function(id){data.multiShiftsByDriver[id].sort(function(a,b){return a.start-b.start;});});
    data.maintenance.forEach(function(x){var a=absolute_(x.start_at),b=absolute_(x.end_at),id=String(x.vehicle_id);if(a!==null&&b!==null&&b>a)(data.multiMaintenanceByVehicle[id]||(data.multiMaintenanceByVehicle[id]=[])).push({start:a,end:b});});
    data.maintenanceByVehicle={};
    data.maintenance.forEach(function(r){
      var a=local_(r.start_at),b=local_(r.end_at);
      if(a&&b&&a.date===date&&b.date===date){
        var id=String(r.vehicle_id);
        if(!data.maintenanceByVehicle[id])data.maintenanceByVehicle[id]=[];
        data.maintenanceByVehicle[id].push([a.min,b.min]);
      }
    });
    // M2 đã lưu trước đây: không phân trùng M1, đơn bán hàng, xe, tài xế hoặc quota 3PL.
    data.committed=[];
    var old=VA_readTable_('m2_plans',{limit:MAX_PLANS});
    if(old.total>MAX_PLANS)fail_('Đã có quá nhiều phương án lưu; cần lưu trữ phân trang');
    old.rows.forEach(function(r){
      if(['PROPOSED_TO_M3','APPROVED_FOR_M3','ROUTE_APPROVED'].indexOf(String(r.status))<0)return;
      var trips=[];
      try {trips=JSON.parse(String(r.trips_json||'[]'));}catch(e){fail_('Dữ liệu chuyến kế hoạch '+r.plan_id+' không đọc được');}
      if(!Array.isArray(trips))fail_('Chuyến kế hoạch '+r.plan_id+' không hợp lệ');
      var decision;try{decision=JSON.parse(String(r.summary_json||'{}')).decision||{};}catch(e){fail_('M2: không đọc được tóm tắt '+r.plan_id);}
      data.committed.push({planId:String(r.plan_id),date:localDate_(r.planning_date),trips:trips,m1Allocation:VA_M2_m1Allocation_(trips,decision)});
    });
    data.usedRequestIds=Object.create(null);data.usedVehicles=Object.create(null);
    data.usedDrivers=Object.create(null);data.usedReturns=Object.create(null);data.usedQuotes=Object.create(null);data.m1Allocated=Object.create(null);data.m1AllocationPlans=Object.create(null);
    data.committed.forEach(function(p){Object.keys(p.m1Allocation).forEach(function(id){data.m1Allocated[id]=(data.m1Allocated[id]||0)+p.m1Allocation[id];(data.m1AllocationPlans[id]||(data.m1AllocationPlans[id]=[])).push(p.planId);});});
    data.committed.forEach(function(p){p.trips.forEach(function(t){
      (t.requestIds||[]).forEach(function(id){var parent=String(id).split('#')[0];if(!p.m1Allocation[parent])data.usedRequestIds[parent]=p.planId;});
      // Các phần tách từ một đơn có ID con; dùng orderIds để giữ chỗ theo đơn gốc.
      (t.orderIds||[]).forEach(function(id){if(!p.m1Allocation[String(id)])data.usedRequestIds[String(id)]=p.planId;});
      // Quote quota có hiệu lực theo cả kỳ báo giá, không reset mỗi ngày.
      if(t.quoteId)data.usedQuotes[t.quoteId]=(data.usedQuotes[t.quoteId]||0)+1;
      var within=p.date===date;
      if(t.mode==='OWN_LONGHAUL_TENTATIVE' && t.vehicleId){
        var start=new Date(p.date+'T00:00:00Z').getTime();
        var selectedTime=new Date(date+'T00:00:00Z').getTime();
        var days=Number.isFinite(Number(t.estimatedReturnMin))&&t.estimatedReturnMin!=null?Math.ceil(Number(t.estimatedReturnMin)/1440):Math.max(2,Number(t.leadDays)||2)*2;
        if(selectedTime>=start&&selectedTime<=start+days*86400000)within=true;
      }
      if(t.backhaul)data.usedReturns[t.backhaul.returnId]=p.planId;
      if(within){
        if(t.vehicleId)data.usedVehicles[t.vehicleId]=p.planId;
        if(t.driverId)data.usedDrivers[t.driverId]=p.planId;
        if(t.backhaul)data.usedReturns[t.backhaul.returnId]=p.planId;
      }
    });});
    // Liên kết M1→M2 có thể còn khi DATA_EVENTS lỗi giữa chừng; không tái lập yêu cầu.
    data.WORKFLOW_LINKS.forEach(function(l){
      if(['m1_transfer_requests','orders'].indexOf(String(l.source_type))>=0 && String(l.target_type)==='m2_plans')
        if(!(data.m1AllocationPlans[String(l.source_id)]||[]).includes(String(l.target_id)))data.usedRequestIds[String(l.source_id)]=String(l.target_id);
    });
    data.sourceHash=hash_([TABLES.map(function(t){return [t,data[t]];}),data.committed,data.waitBilling]);
    return data;
  }
  function quotePool_(d,q){return String(q.capacity_pool_id||q.quote_id);}
  function quoteLeft_(d,q,used){
    var pool=quotePool_(d,q),rows=d.carrier_quotes.filter(function(r){return quotePool_(d,r)===pool;});
    var quota=Math.min.apply(null,rows.map(function(r){return Number(r.quota_trips);}));
    var consumed=rows.reduce(function(n,r){return n+Number(r.used_trips)+(Number(used[String(r.quote_id)])||0);},0);
    return quota-consumed;
  }
  function quoteEligible_(d,q,o,date,used){
    if(d._ownOnly)return null;
    var sp=VA_quoteSpecV29_(q,d.quoteConstraints[String(q.quote_id)]),sku=d.skusById[o.sku_id];
    if(!sp||quoteLeft_(d,q,used)<=0||!sku||!VA_quoteSkuV40_(sp,o.sku_id)||!sp.power.includes(String(sku.powertrain))||!sp.condition.includes(String(o.condition))||String(q.origin_id)!==o.origin_id||String(q.destination_id)!==o.destination_id||!compat_(d,String(q.type_id),o))return null;
    return VA_quoteScheduleV29_(sp,date,[o],node_(d,o.origin_id),node_(d,o.destination_id),0)?sp:null;
  }
  function node_(data,id) { return data.nodesById[id]||data.dealersById[id]||null; }
  function bayStart_(data,node,t,minutes){return VA_M2_bayStartV56_(node,data._bayEventsV56||[],t,minutes);}
  function handleEvent_(events,node,start,duration,kind){if(duration>0&&node)events.push({nodeId:String(node.node_id||node.dealer_id),start:start,end:start+duration,kind:kind});}
  function loadStart_(data,node,earliest,duration,latest){var t=bayStart_(data,node,earliest,duration);return Number.isFinite(t)&&t+duration<=latest?t:null;}
  function serviceMin_(o,node){return VA_M2_handlingMinV56_(node,o.qtyCars,Math.max(Number(o.service)||0,Number(node&&node.service_min)||0));}

  function label_(data,id){var row=node_(data,id);return row?String(row.name||id):id;}
  function arc_(data,a,b,date) {
    var r=data.arcsByPair[String(a)+'>'+String(b)];
    if (!r || !(Number(r.km)>0) || !(Number(r.drive_min)>0)) return null;
    var start=localDate_(r.valid_from),end=localDate_(r.valid_to);
    if (start && date<start || end && date>end) return null;
    return r;
  }
  function compat_(data,type,order) {
    var t=data.typeById[type],sku=data.skusById[order.sku_id];
    var c=data.compatByKey[type+'|'+order.sku_id+'|'+order.condition];
    if(!t||!sku||!c||!flag_(c.allowed))return false;
    if(flag_(c.requires_quality_approval)&&!flag_(order.quality_approved))return false;
    // Kiểm tra kích thước ô xe mô phỏng, không thay thế biên bản đo hình học xe lồng.
    return Number(sku.length_mm)<=Number(t.slot_length_mm) && Number(sku.width_mm)<=Number(t.slot_width_mm) && Number(sku.height_mm)<=Number(t.slot_height_mm);
  }
  // Bản bố trí xe lồng 2 tầng. Chỉ là bản nháp kỹ thuật trừ khi có hồ sơ
  // tầng, tải/tầng và kích thước slot được xác minh cho từng loại xe lồng.
  // Không dùng tỷ lệ nặng hơn 20-35% làm hệ số: đọc khối lượng từng SKU.
  function buildLoad_(d,typeId,orders){
    var type=d.typeById[typeId];
    if(!type||!orders.length)return null;
    var count=0,weight=0,units=[];
    orders.forEach(function(o){
      if(!compat_(d,typeId,o))return;
      var sku=d.skusById[o.sku_id];
      var mass=Number(sku&&sku.curb_weight_kg);
      if(!Number.isFinite(mass)||mass<=0)return;
      var n=Number(o.qtyCars);
      if(!Number.isSafeInteger(n)||n<1)return;
      for(var k=0;k<n;k++)units.push({requestId:String(o.requestId||o.orderId),
        orderId:String(o.orderId),skuId:String(o.sku_id),destinationId:String(o.destination_id),
        powertrain:String(sku.powertrain||'UNKNOWN').toUpperCase(),massKg:mass,
        lengthMm:Number(sku.length_mm),widthMm:Number(sku.width_mm),heightMm:Number(sku.height_mm)});
      count+=n;weight+=n*mass;
    });
    if(count!==orders.reduce(function(a,o){return a+Number(o.qtyCars||0);},0)||
       count>Number(type.slots)||weight>Number(type.payload_kg))return null;
    var energyKinds={};units.forEach(function(u){
      var g=u.powertrain==='BEV'?'BEV':u.powertrain==='ICE'?'ICE':
        (u.powertrain==='HEV'||u.powertrain==='PHEV'?'HYBRID':'UNKNOWN');
      u.energyGroup=g;energyKinds[g]=true;
    });
    if(d.separateEnergy && Object.keys(energyKinds).length>1)return null;
    var base=d.deckSpecs&&d.deckSpecs[typeId]||{};
    // Hạn mức BEV theo nhà vận tải/chứng nhận loại xe, nếu có trong master data.
    var evQuota=Number(base.max_ev_slots||type.max_ev_slots||0);
    if(evQuota>0 && units.filter(function(u){return u.energyGroup==='BEV';}).length>evQuota)return null;
    var slots=Number(type.slots),lower=Number(base.lower_slots);
    if(!Number.isSafeInteger(lower)||lower<1||lower>slots)lower=Math.ceil(slots/2);
    var upper=slots-lower;
    var maxLo=Number(base.lower_payload_kg),maxUp=Number(base.upper_payload_kg);
    if(!(maxLo>0))maxLo=Infinity;
    if(!(maxUp>0))maxUp=Infinity;
    // Xe nặng ưu tiên bố trí tầng dưới; không khẳng định đây là chứng nhận
    // phân bố tải trục hoặc độ ổn định của xe lồng ngoài thực địa.
    units.sort(function(a,b){return b.massKg-a.massKg || a.skuId.localeCompare(b.skuId);});
    var lowerUnits=[],upperUnits=[],loMass=0,upMass=0;
    for(var j=0;j<units.length;j++){
      var u=units[j];
      if(lowerUnits.length<lower&&loMass+u.massKg<=maxLo){lowerUnits.push(u);loMass+=u.massKg;}
      else if(upperUnits.length<upper&&upMass+u.massKg<=maxUp){upperUnits.push(u);upMass+=u.massKg;}
      else return null;
    }
    // Nếu có tải/tầng cụ thể, thuật toán vẫn còn cần kiểm tra dầm, trục,
    // lối lên xuống, giữ xe và thứ tự dỡ; khối này không thay thế giấy tờ xe.
    var arr=[];
    lowerUnits.forEach(function(u,i){arr.push(Object.assign({deck:'LOWER',slot:i+1},u));});
    upperUnits.forEach(function(u,i){arr.push(Object.assign({deck:'UPPER',slot:i+1},u));});
    var deckVerified=Number.isFinite(Number(base.lower_payload_kg))&&Number(base.lower_payload_kg)>0&&
      (upper===0||(Number.isFinite(Number(base.upper_payload_kg))&&Number(base.upper_payload_kg)>0))&&
      String(base.verified||'').toUpperCase()==='TRUE';
    return {placements:arr,units:count,payloadKg:Math.round(weight),payloadPercent:rnd_(100*weight/Number(type.payload_kg)),
      lowerKg:Math.round(loMass),upperKg:Math.round(upMass),lowerSlots:lower,upperSlots:upper,
      bevs:units.filter(function(u){return u.energyGroup==='BEV';}).length,
      isMixed:Object.keys(energyKinds).length>1,policy:d.separateEnergy?'NO_MIX_CONFIGURED':'MIX_PROVISIONAL',
      deckStatus:deckVerified?'CAPACITY_SPEC_PROVIDED_STILL_VERIFY_LOADING':'DECK_LIMITS_UNVERIFIED',
      physicalLoadingApproved:false};
  }
  // Đơn đầu vào: chỉ APPROVED từ ORDERS + REQUESTED đã xác nhận ở M1.
  function sourceOrders_(d,date){
    var all=[],rejected=[],already=[],eligibleIds=Object.create(null);
    function add_(o){
      var id=String(o.orderId);
      if(eligibleIds[id])fail_('Trùng mã yêu cầu đầu vào: '+id);
      eligibleIds[id]=true;
      if(d.usedRequestIds[id]){already.push({id:id,planId:d.usedRequestIds[id]});return;}
      if(!d.skusById[o.sku_id]||!node_(d,o.origin_id)||!node_(d,o.destination_id)){
        rejected.push({id:id,origin:o.origin_id,destination:o.destination_id,qtyCars:o.qtyCars,reason:'Thiếu SKU hoặc điểm giao nhận'});return;
      }
      if(!Number.isSafeInteger(o.qtyCars)||o.qtyCars<1){
        rejected.push({id:id,qtyCars:o.qtyCars,reason:'Số lượng không hợp lệ'});return;
      }
      all.push(o);
    }
    d.orders.forEach(function(r){
      if(String(r.status)!=='APPROVED'||!['CORE',''].includes(String(r.scenario_id||'')))return;
      var id=String(r.order_id),q=Number(r.qty_cars);
      if(!flag_(r.quality_approved)){
        rejected.push({id:id,qtyCars:q,reason:'Chưa phê duyệt chất lượng ô tô'});return;
      }
      add_({orderId:id,kind:'ORDER',origin_id:String(r.origin_id),destination_id:String(r.destination_id),
        sku_id:String(r.sku_id),qtyCars:q,condition:String(r.condition||'NORMAL'),
        quality_approved:true,ready:Number(r.ready_min),deadline:Number(r.deadline_min),
        service:Number(r.service_min)||15,priority:Number(r.priority)||3,needBy:localDate_(r.need_by)||date,
        allowSplit:r.allow_split==null||r.allow_split===''?true:flag_(r.allow_split)});
    });
    // Check against already reserved M1 demand as well, so separate runs cannot silently double count a competing forecast.
    var historicalM1=d.m1_transfer_requests.filter(function(r){return String(r.status)==='REQUESTED'&&(d.usedRequestIds[String(r.request_id)]||d.m1Allocated[String(r.request_id)]);}).map(function(r){return {kind:'M1',orderId:String(r.request_id),destination_id:String(r.to_dc_id),sku_id:String(r.sku_id),stockSnapshot:localDate_(r.stock_snapshot_date),planningStart:localDate_(r.planning_date),needBy:localDate_(r.need_by),inputHash:String(r.input_hash||'')};});
    d.m1_transfer_requests.forEach(function(r){
      if(String(r.status)!=='REQUESTED')return;
      var id=String(r.request_id),originalQty=Number(r.qty_cars),allocated=Number(d.m1Allocated[id]||0),q=originalQty-allocated,need=localDate_(r.need_by);
      if(allocated>originalQty||allocated&&(!Number.isSafeInteger(originalQty)||originalQty<1))fail_('M2: phân bổ vượt số lượng M1 '+id);
      if(allocated&&q===0){already.push({id:id,planId:(d.m1AllocationPlans[id]||[]).join(',')});return;}
      if(d.usedRequestIds[id]){already.push({id:id,planId:d.usedRequestIds[id]});return;}
      var start=localDate_(r.planning_date);
      if(!need||!start||need<start){rejected.push({id:id,qtyCars:q,reason:'M1 thiếu kỳ kế hoạch/hạn hàng hợp lệ'});return;}
      if(start>date){rejected.push({id:id,qtyCars:q,reason:'Yêu cầu M1 thuộc kỳ từ '+start+'; chọn ngày lập kế hoạch phù hợp'});return;}
      if(need<date){rejected.push({id:id,qtyCars:q,reason:'Yêu cầu M1 đã quá hạn '+need+'; rà soát tại M1'});return;}
      var probe={kind:'M1',orderId:id,destination_id:String(r.to_dc_id),sku_id:String(r.sku_id),stockSnapshot:localDate_(r.stock_snapshot_date),planningStart:start,needBy:need,inputHash:String(r.input_hash||'')};
      var oldConflict=historicalM1.find(function(old){return overlapPairs_([probe,old]).length>0;});
      if(oldConflict){rejected.push({id:id,qtyCars:q,reason:'Kỳ dự báo chồng lấn với yêu cầu M1 đã giữ chỗ '+oldConflict.orderId+'; đối soát M1 trước khi tạo thêm'});return;}
      // Không tự suy luận quãng đường/tồn kho: nguồn cấp đã được xác nhận ở M1.
      add_({orderId:id,kind:'M1',origin_id:String(r.from_node_id),destination_id:String(r.to_dc_id),
        sku_id:String(r.sku_id),qtyCars:d.scopeQuantities&&d.scopeQuantities[id]!==undefined?d.scopeQuantities[id]:q,originalQtyCars:originalQty,remainingQtyCars:q,allocatedQtyCars:allocated,condition:'NORMAL',quality_approved:false,
        qualityBasis:'REPLENISHMENT_APPROVAL_IS_NOT_VEHICLE_INSPECTION',
        planningStart:start,stockSnapshot:localDate_(r.stock_snapshot_date),inputHash:String(r.input_hash||''),
        ready:Number(d.nodesById[String(r.from_node_id)]&&d.nodesById[String(r.from_node_id)].open_min)||480,
        deadline:1380,service:Number((d.nodesById[String(r.to_dc_id)]||{}).handling_cars_hour)>0?0:30,priority:2,needBy:need,allowSplit:true});
    });
    if(all.length>MAX_TASKS)fail_('Có '+all.length+' yêu cầu, giới hạn '+MAX_TASKS+' yêu cầu/lượt; cần chia kỳ lập kế hoạch');
    return {all:all,rejected:rejected,already:already};
  }
  function overlapPairs_(orders){
    var pairs=[];
    for(var i=0;i<orders.length;i++)for(var j=i+1;j<orders.length;j++){
      var a=orders[i],b=orders[j];
      if(a.kind==='M1'&&b.kind==='M1'&&a.destination_id===b.destination_id&&a.sku_id===b.sku_id&&a.stockSnapshot&&a.stockSnapshot===b.stockSnapshot&&a.inputHash&&b.inputHash&&a.inputHash!==b.inputHash&&a.planningStart<=b.needBy&&b.planningStart<=a.needBy)pairs.push({a:a.orderId,b:b.orderId,dc:a.destination_id,sku:a.sku_id,snapshot:a.stockSnapshot});
    }return pairs;
  }
  function overlapMessage_(p){return 'Yêu cầu M1 chồng lấn ('+p.sku+' / '+p.dc+'). Kiểm tra tại M1.';}
  function normalized_(d,src,selected,date,splitCap){
    var all=src.all.filter(function(o){return !selected || selected.indexOf(o.orderId)>=0;});
    var tasks=[],excluded=[];
    all.forEach(function(o){
      if(o.needBy<date){excluded.push({id:o.orderId,qtyCars:o.qtyCars,reason:'Hạn cần hàng đã qua ngày lập kế hoạch'});return;}
      // Dựa trên phương tiện THỰC SỰ sẵn sàng tại điểm xuất phát.
      // Một loại C8 chỉ có trong danh mục không chứng minh có xe C8 khả dụng.
      var sku=d.skusById[o.sku_id], mass=Number(sku.curb_weight_kg);
      var ownCaps=d.vehicles.filter(function(v){
        if(String(v.status)!=='READY'||String(v.base_id)!==o.origin_id||
           d.usedVehicles[String(v.vehicle_id)])return false;
        var vt=String(v.type_id);
        if(!compat_(d,vt,o))return false;
        // Không coi xe khả dụng nếu không có tài xế đủ bằng/ca tại cùng điểm.
        return d.drivers.some(function(dr){
          if(String(dr.base_id)!==o.origin_id||d.usedDrivers[String(dr.driver_id)])return false;
          var canDrive=String(dr.licensed_types||'').split(',').map(function(x){return x.trim();}).indexOf(vt)>=0;
          return canDrive&&((d.shiftsByDriver[String(dr.driver_id)]||[]).length>0||(d.multiShiftsByDriver[String(dr.driver_id)]||[]).length>0);
        });
      }).map(function(v){
        var t=d.typeById[String(v.type_id)];
        return Math.min(Number(t.slots),Math.floor(Number(t.payload_kg)/mass));
      });
      var quoteCaps=d.carrier_quotes.filter(function(q){return !!quoteEligible_(d,q,o,date,d.usedQuotes);}).map(function(q){
        var t=d.typeById[String(q.type_id)],sp=VA_quoteSpecV29_(q,d.quoteConstraints[String(q.quote_id)]);
        return Math.min(sp.cap,Number(t.slots),Math.floor(Number(t.payload_kg)/mass));
      });
      var caps=ownCaps.concat(quoteCaps).filter(function(x){return Number.isInteger(x)&&x>0;});
      var cap=caps.length?Math.max.apply(null,caps):0;
      if(cap<1){excluded.push({id:o.orderId,qtyCars:o.qtyCars,
        reason:d._ownOnly?'Không có xe, tài xế/ca nội bộ khả dụng cho SKU, nơi nhận và hạn giao':'Không có xe, tài xế/ca hoặc báo giá 3PL khả dụng cho SKU, nơi nhận và hạn giao'});return;}
      if(o.qtyCars>cap && o.allowSplit===false){
        excluded.push({id:o.orderId,qtyCars:o.qtyCars,reason:'Đơn không cho chia nhưng không xe lồng nào đủ sức chứa'});return;
      }
      // Alternative partitions only for divisible transfer orders; preserve original order quantity.
      var pieces=[];
      if(o.allowSplit!==false&&splitCap==='FLEET_CAPACITY'){
        var profile=ownCaps.slice();
        d.carrier_quotes.forEach(function(q){
          if(!quoteEligible_(d,q,o,date,d.usedQuotes))return;
          var t=d.typeById[String(q.type_id)],sp=VA_quoteSpecV29_(q,d.quoteConstraints[String(q.quote_id)]);
          var c=Math.min(sp.cap,Number(t.slots),Math.floor(Number(t.payload_kg)/mass));
          // Shared pools may overlap here; actual assignment checks the shared quota, never this seed alone.
          var n=Math.min(Math.max(0,quoteLeft_(d,q,d.usedQuotes)),Math.ceil(o.qtyCars/Math.max(1,c)));
          for(var j=0;j<n;j++)profile.push(c);
        });
        pieces=VA_M2_capacityPieces_(o.qtyCars,profile);
      }else{
        if(o.allowSplit!==false&&splitCap>0)cap=Math.min(cap,splitCap);
        for(var n=o.qtyCars;n>0;){var take=Math.min(cap,n);n-=take;pieces.push(take);}
      }
      pieces.forEach(function(take,k){tasks.push(Object.assign({},o,{qtyCars:take,requestId:o.orderId+'#'+(k+1),piece:k+1}));});
    });
    if(tasks.length>180)fail_('Số phần đơn quá lớn; chia nhỏ kỳ lập kế hoạch');
    return {tasks:tasks,excluded:excluded};
  }
  function perms_(arr){
    if(arr.length<2)return [arr.slice()];
    var result=[];
    function walk(pre,left){if(!left.length){result.push(pre);return;}
      for(var i=0;i<left.length;i++)walk(pre.concat([left[i]]),left.slice(0,i).concat(left.slice(i+1)));}
    walk([],arr);return result;
  }
  // Objective measures: actual predicted delivery clock per car; unknown clocks stay unknown.
  function deliveryMean_(t){
    var stops=t.stops||[],count=0,total=0;
    for(var i=0;i<stops.length;i++){
      var st=stops[i],q=Number(st.qtyCars);
      var arrival=VA_completionMinV33_(st);
      if(arrival==null||!Number.isFinite(Number(arrival))||!(q>0))return null;
      total+=q*Number(arrival);count+=q;
    }
    return count?total/count:null;
  }
  // Weighted Tchebycheff; zero range contributes zero.
  function balanceScore_(cost,time,c0,c1,t0,t1){
    if(![cost,time,c0,c1,t0,t1].every(Number.isFinite))return Infinity;
    return Math.max(0.5*(c1===c0?0:(cost-c0)/(c1-c0)),0.5*(t1===t0?0:(time-t0)/(t1-t0)));
  }
  function deliveryFinish_(t){return t?VA_deliveryFinishV53_(t.stops):null;}
  function chooseRoute_(candidates,scenario,cheby){
    if(!candidates.length)return null;
    var timed=candidates.filter(function(t){return deliveryFinish_(t)!==null;});
    if(!timed.length)return candidates.slice().sort(function(a,b){return a.costVnd-b.costVnd;})[0];
    var use=timed.every(function(t){return VA_emptyTripV51_(t)!==null;});
    var vec=function(t){return [t.costVnd,deliveryFinish_(t),VA_emptyTripV51_(t)];};
    return VA_objectivePickV51_(VA_objectiveFrontV51_(timed,vec,use),vec,['SERVICE','BALANCED','EMPTY'].indexOf(scenario)>=0?scenario:'COST',0.5,use).row;
  }
  function route_(list,vehicle,driver,shift,d,opt,date,usedReturns,departureFloor,returnAll) {
    if(!list.length||list.length>MAX_STOPS||list.some(function(o){return o.needBy<date;}))return null;
    var type=d.typeById[String(vehicle.type_id)];if(!type)return null;
    var origin=list[0].origin_id;
    if(String(vehicle.base_id)!==origin||!list.every(function(o){return o.origin_id===origin&&compat_(d,String(vehicle.type_id),o);}))return null;
    var units=list.reduce(function(s,o){return s+o.qtyCars;},0);
    var weight=list.reduce(function(s,o){return s+o.qtyCars*Number(d.skusById[o.sku_id].curb_weight_kg);},0);
    if(units>Number(type.slots)||weight>Number(type.payload_kg))return null;
    var loadPlan=buildLoad_(d,String(type.type_id),list);if(!loadPlan)return null;
    if(!String(driver.licensed_types).split(',').map(function(x){return x.trim();}).includes(String(vehicle.type_id)))return null;
    var home=node_(d,origin);var homeOpen=Number(home&&home.open_min||0),homeClose=Number(home&&home.close_min||1440);
    var loadMin=VA_M2_handlingMinV56_(home,units,0),ready=Math.max.apply(null,[shift.start,homeOpen].concat(list.map(function(o){return o.ready;})));
    var loadStart=loadStart_(d,home,Math.max(ready,(departureFloor||0)-loadMin),loadMin,Math.min(shift.end,homeClose));
    if(loadStart===null)return null;var departure=loadStart+loadMin;
    if(!Number.isFinite(departure)||departure>=shift.end||departure>=homeClose)return null;
    var candidates=[];
    perms_(list).forEach(function(seq){
      var now=departure,km=0,drive=0,tolls=0,cur=origin,stops=[],ok=true,minSlack=1440,events=[];handleEvent_(events,home,loadStart,loadMin,'LOAD');
      var remain=weight; // tải còn trên xe; giảm dần sau mỗi điểm giao (giới hạn tải của cung áp theo tải thực tế đang chở)
      var continuous=0,wait=0;
      var contLimit=num_(driver.max_continuous_min,'max_continuous_min');
      var breakMinutes=num_(driver.break_min,'break_min',true);
      function addLeg_(arc) {
        km+=Number(arc.km);tolls+=Number(arc.toll_vnd)||0;
        var rest=Number(arc.drive_min);
        while(rest>0){
          if(continuous>=contLimit){now+=breakMinutes;continuous=0;}
          var segment=Math.min(rest,contLimit-continuous);
          now+=segment;drive+=segment;continuous+=segment;rest-=segment;
        }
      }
      seq.forEach(function(o){
        if(!ok)return;
        // Hai đơn liên tiếp cùng một điểm giao: không có cung X→X trong bảng đường, quãng đường = 0.
        var a=String(cur)===String(o.destination_id)?{km:0,drive_min:0,toll_vnd:0,max_payload_kg:0}:arc_(d,cur,o.destination_id,date);
        if(!a){ok=false;return;}
        if(Number(a.max_payload_kg)>0&&remain>Number(a.max_payload_kg)){ok=false;return;}
        addLeg_(a);
        var dest=node_(d,o.destination_id);
        var opening=Number(dest&&dest.open_min||0),service=serviceMin_(o,dest),slot=bayStart_(d,dest,Math.max(now,opening),service);wait+=slot-now;now=slot;
        var close=Math.min(Number(dest&&dest.close_min||1440),o.needBy===date?o.deadline:1440);
        if(!Number.isFinite(service)||service<0||now+service>close){ok=false;return;}
        minSlack=Math.min(minSlack,close-now-service);
        stops.push({id:o.destination_id,label:label_(d,o.destination_id),requestId:o.requestId,
          orderId:o.orderId,skuId:o.sku_id,qtyCars:o.qtyCars,arrivalMin:Math.round(now),completionMin:Math.round(now+service),serviceMin:service,needBy:o.needBy,deadlineMin:o.deadline,readyMin:o.ready});
        handleEvent_(events,dest,now,service,'UNLOAD');now+=service;cur=o.destination_id;
        remain-=o.qtyCars*Number(d.skusById[o.sku_id].curb_weight_kg);
      });
      if(!ok)return;
      var emptyArc=arc_(d,cur,origin,date);if(!emptyArc)return;
      var emptyKm=Number(emptyArc.km),backhaul=null,used=usedReturns||{};
      // Candidate pickup on return corridor: evaluate actual directed arcs, time and payload.
      // A separate same-type round trip is a counterfactual cost estimate, not a booking.
      var state0={now:now,km:km,drive:drive,tolls:tolls,continuous:continuous,wait:wait,events:events.slice()};
      var maxDriveForReturn=num_(driver.max_drive_min_day,'max_drive_min_day');
      function restore_(){now=state0.now;km=state0.km;drive=state0.drive;tolls=state0.tolls;continuous=state0.continuous;wait=state0.wait;events=state0.events.slice();}
      var bestReturn=null;
      d.returns.forEach(function(r){
        var rid=String(r.return_id),pick=String(r.pickup_id),sku=d.skusById[String(r.sku_id)];
        if(used[rid]||String(r.status)!=='APPROVED'||!flag_(r.quality_approved)||String(r.dropoff_id)!==origin||!sku||!compat_(d,String(vehicle.type_id),r))return;
        if(String(sku.powertrain)==='BEV'&&!flag_(r.ev_safety_approved))return;
        var q=Number(r.qty_cars),mass=q*Number(sku.curb_weight_kg);
        if(!Number.isSafeInteger(q)||q<=0||q>Number(type.slots)||!(mass>0)||mass>Number(type.payload_kg))return;
        var toPick=pick===cur?{km:0,drive_min:0,toll_vnd:0}:arc_(d,cur,pick,date),toBase=arc_(d,pick,origin,date),solo=arc_(d,origin,pick,date);
        if(!toPick||!toBase||!solo||Number(toBase.max_payload_kg)>0&&mass>Number(toBase.max_payload_kg))return;
        var retLoad=buildLoad_(d,String(vehicle.type_id),[{sku_id:String(r.sku_id),qtyCars:q,condition:String(r.condition||'NORMAL'),quality_approved:true,destination_id:origin,orderId:rid,requestId:rid}]);
        if(!retLoad)return;
        var baseCost=ownCost_(type,state0.km+Number(emptyArc.km),Number(emptyArc.km),units,0,state0.tolls+Number(emptyArc.toll_vnd||0),state0.wait,d.waitBilling).total;
        var separate=ownCost_(type,Number(solo.km)+Number(toBase.km),Number(solo.km),0,q,Number(solo.toll_vnd||0)+Number(toBase.toll_vnd||0),0,d.waitBilling).total;
        if(Number(toPick.km)>=Number(emptyArc.km))return;
        restore_();addLeg_(toPick);
        var rw=VA_returnWindowV48_(r,date);if(!rw){restore_();return;}
        var pickNode=node_(d,pick);var pickup=Math.max(now,rw.start,Number(pickNode&&pickNode.open_min||0));
        var close=Math.min(rw.end,Number(pickNode&&pickNode.close_min||1440));var svc=rw.service;pickup=bayStart_(d,pickNode,pickup,svc);
        if(!Number.isFinite(pickup)||!Number.isFinite(close)||!Number.isFinite(svc)||svc<0||pickup+svc>close){restore_();return;}
        wait+=Math.max(0,pickup-now);
        handleEvent_(events,pickNode,pickup,svc,'RETURN_LOAD');now=pickup+svc;addLeg_(toBase);if(rw.unload!==null){var unload=rw.unload,at=bayStart_(d,home,Math.max(now,homeOpen),unload);wait+=at-now;now=at+unload;handleEvent_(events,home,at,unload,'RETURN_UNLOAD');}
        var extra=ownCost_(type,km,Number(toPick.km),units,q,tolls,wait,d.waitBilling).total-baseCost;
        if(separate<=extra){restore_();return;}
        if(rw.due!==null&&now>rw.due||drive>maxDriveForReturn||now>shift.end||now>1440||now>homeClose||(d.maintenanceByVehicle[String(vehicle.vehicle_id)]||[]).some(function(t){return departure<t[1]&&now>t[0];})){restore_();return;}
        var candidate={returnId:rid,skuId:String(r.sku_id),condition:String(r.condition||''),qtyCars:q,pickupId:pick,dropoffId:origin,
          emptyKmWithoutPickup:Number(emptyArc.km),emptyKmSeparate:Number(solo.km),emptyKmCombined:Number(toPick.km),emptyKmAvoided:Number(emptyArc.km)+Number(solo.km)-Number(toPick.km),separateScheduleVerified:false,benefitVerified:false,economicBasis:'SIMULATED_SEPARATE_ROUND_TRIP',incrementalCostVnd:Math.round(extra),separateTripEstimateVnd:Math.round(separate),
          estimatedSavingVnd:Math.round(separate-extra),pickupMin:pickup,emptyKm:Number(toPick.km),
          state:{now:now,km:km,drive:drive,tolls:tolls,continuous:continuous,wait:wait,events:events.slice()}};
        if(!bestReturn||candidate.estimatedSavingVnd>bestReturn.estimatedSavingVnd||candidate.estimatedSavingVnd===bestReturn.estimatedSavingVnd&&candidate.emptyKm<bestReturn.emptyKm)bestReturn=candidate;
        restore_();
      });
      restore_();
      if(bestReturn){now=bestReturn.state.now;km=bestReturn.state.km;drive=bestReturn.state.drive;tolls=bestReturn.state.tolls;continuous=bestReturn.state.continuous;wait=bestReturn.state.wait;events=bestReturn.state.events.slice();emptyKm=bestReturn.emptyKm;delete bestReturn.state;backhaul=bestReturn;}
      else addLeg_(emptyArc);
      var maxDrive=num_(driver.max_drive_min_day,'max_drive_min_day');
      if(drive>maxDrive||now>shift.end||now>1440)return;
      var blocks=d.maintenanceByVehicle[String(vehicle.vehicle_id)]||[];
      if(blocks.some(function(t){return loadStart<t[1]&&now>t[0];}))return;
      var estimate=ownCost_(type,km,emptyKm,units,backhaul?backhaul.qtyCars:0,tolls,wait,d.waitBilling);
      var cost=estimate.total;
      var obj={vehicleId:String(vehicle.vehicle_id),driverId:String(driver.driver_id),typeId:String(type.type_id),
        originId:origin,originLabel:label_(d,origin),orderIds:seq.map(function(o){return o.orderId;}),requestKinds:seq.map(function(o){return o.kind;}),
        requestIds:seq.map(function(o){return o.requestId;}),stops:stops,carCount:units,payloadKg:weight,
        slots:Number(type.slots),fillPercent:rnd_(units/Number(type.slots)*100),loadPlan:loadPlan,distanceKm:rnd_(km),
        driveMin:Math.round(drive),waitMin:Math.round(wait),endMin:Math.round(now),departureMin:Math.round(departure),
        emptyKm:rnd_(emptyKm),costVnd:Math.round(cost),costBreakdown:estimate.breakdown,minSlackMin:Math.round(minSlack),backhaul:backhaul,
        estimatedRoad:true,loadingStartMin:loadStart,loadingMin:loadMin,handlingEvents:events,sourceType:'SIMULATED_OD_MATRIX_NOT_ROUTING_API'};
      candidates.push(obj);
    });
    return returnAll?candidates:chooseRoute_(candidates,opt,!!d._balanceChebySeed);
  }
  function multiDaySchedule_(data,date,seed,v,driver,selected,there,back,departure){
    var zero=Date.parse(date+'T00:00:00Z'),did=String(driver.driver_id),vid=String(v.vehicle_id);
    var shifts=(data.multiShiftsByDriver[did]||[]), blocks=data.multiMaintenanceByVehicle[vid]||[];
    var maxDay=Number(driver.max_drive_min_day),maxCont=Number(driver.max_continuous_min),br=Number(driver.break_min);
    if(!(maxDay>0&&maxCont>0&&br>0))return null;
    var i=shifts.findIndex(function(x){return departure>=x.start&&departure<x.end;});if(i<0)return null;
    var homeNode=node_(data,seed.origin_id),loadQty=selected.reduce(function(a,o){return a+o.qtyCars;},0),loadMin=VA_M2_handlingMinV56_(homeNode,loadQty,0),loadStart=departure-loadMin,events=[];
    var offset=Math.floor(departure/1440)*1440,ready=Math.max.apply(null,[shifts[i].start,offset+Number(homeNode.open_min)].concat(selected.map(function(o){return Number(o.ready);})));
    if(loadStart<ready||bayStart_(data,homeNode,loadStart,loadMin)!==loadStart)return null;
    handleEvent_(events,homeNode,loadStart,loadMin,'LOAD');
    var clock=departure,dayDrive=0,cont=0,wait=0,rest=0,rosterWait=0;
    function next_(){var prev=shifts[i];while(++i<shifts.length){var n=shifts[i];if(n.start>=clock&&Math.floor(n.start/1440)>Math.floor(prev.start/1440)){rosterWait+=n.start-clock;clock=n.start;dayDrive=0;cont=0;return true;}}return false;}
    function drive_(a){var remaining=Number(a.drive_min);if(!(remaining>0))return false;
      var validFrom=localDate_(a.valid_from),validTo=localDate_(a.valid_to);
      function valid_(){var day=new Date(zero+Math.floor(clock/1440)*86400000).toISOString().slice(0,10);return (!validFrom||day>=validFrom)&&(!validTo||day<=validTo);}
      while(remaining>1e-8){if(dayDrive>=maxDay||clock>=shifts[i].end){if(!next_())return false;}
        if(!valid_())return false;
        if(cont>=maxCont){if(clock+br>=shifts[i].end){if(!next_())return false;}else{clock+=br;rest+=br;cont=0;}}
        if(!valid_())return false;
        var step=Math.min(remaining,maxDay-dayDrive,maxCont-cont,shifts[i].end-clock);if(!(step>0))return false;
        remaining-=step;clock+=step;dayDrive+=step;cont+=step;
      }return true;}
    // V36: visit every destination in order, using the actual remaining payload on each arc.
    var home=node_(data,seed.origin_id),stops=[],cur=seed.origin_id,km=0,tolls=0,driveMin=0;
    var remainingKg=selected.reduce(function(n,o){return n+o.qtyCars*Number(data.skusById[o.sku_id].curb_weight_kg);},0);
    function leg_(to,kg){
      if(cur===to)return {km:0};
      var a=arc_(data,cur,to,date);if(!a||Number(a.max_payload_kg)>0&&kg>Number(a.max_payload_kg)||!drive_(a))return null;
      km+=Number(a.km);tolls+=Number(a.toll_vnd||0);driveMin+=Number(a.drive_min);cur=to;return a;
    }
    function serviceWindow_(node,svc,deadline,ready){
      if(!node)return false;
      var open=Number(node.open_min),close=Number(node.close_min);
      if(!Number.isFinite(open)||!Number.isFinite(close)||close<=open||!Number.isFinite(svc)||svc<0)return false;
      while(true){
        var local=clock%1440,delay=Math.max(0,open-local,(ready==null?clock:ready)-clock);
        var at=bayStart_(data,node,clock+delay,svc);delay=at-clock;
        if(clock+delay+svc>deadline)return false;
        if(local+delay+svc<=close&&clock+delay+svc<=shifts[i].end){clock+=delay;wait+=delay;return true;}
        if(!next_())return false;
      }
    }
    for(var j=0;j<selected.length;j++){
      var o=selected[j],dest=node_(data,o.destination_id);if(!dest||!leg_(o.destination_id,remainingKg))return null;
      var svc=serviceMin_(o,dest);
      var deadline=Math.round((Date.parse(o.needBy+'T00:00:00Z')-zero)/86400000)*1440+Number(o.deadline);
      if(!Number.isFinite(deadline)||!serviceWindow_(dest,svc,deadline))return null;
      stops.push({id:o.destination_id,label:label_(data,o.destination_id),orderId:o.orderId,requestId:o.requestId,skuId:o.sku_id,qtyCars:o.qtyCars,arrivalMin:null,estimatedArrivalMin:Math.round(clock),completionMin:Math.round(clock+svc),serviceMin:svc,needBy:o.needBy,deadlineMin:o.deadline,readyMin:o.ready});
      handleEvent_(events,dest,clock,svc,'UNLOAD');clock+=svc;remainingKg-=o.qtyCars*Number(data.skusById[o.sku_id].curb_weight_kg);
    }
    var deliveredDay=Math.floor((clock-1e-8)/1440)+1;
    // V48: all outbound deliveries first, then one approved return pickup.
    var emptyKm=0,pickupMin=null,returnCompletion=null;
    if(back){
      var window=VA_returnWindowV48_(back,date),retSku=data.skusById[String(back.sku_id)],pickup=node_(data,String(back.pickup_id));
      if(!window||window.due===null||window.unload===null||!retSku||!pickup)return null;
      var retLoad=window.service,retUnload=window.unload;
      var a=leg_(String(back.pickup_id),0);if(!a||!serviceWindow_(pickup,retLoad,window.end,window.start))return null;
      emptyKm=Number(a.km);pickupMin=clock;handleEvent_(events,pickup,clock,retLoad,'RETURN_LOAD');clock+=retLoad;
      var mass=Number(back.qty_cars)*Number(retSku.curb_weight_kg);
      if(!(mass>0)||!leg_(seed.origin_id,mass)||!serviceWindow_(home,retUnload,window.due))return null;
      handleEvent_(events,home,clock,retUnload,'RETURN_UNLOAD');clock+=retUnload;returnCompletion=clock;
    }else{var backArc=leg_(seed.origin_id,0);if(!backArc||!serviceWindow_(home,0,Infinity))return null;emptyKm=Number(backArc.km);}

    if(blocks.some(function(b){return loadStart<b.end&&clock>b.start;}))return null;
    if(data.committed.some(function(p){var offset=(Date.parse(p.date+'T00:00:00Z')-zero)/86400000*1440;if(!Number.isFinite(offset))return p.trips.some(function(t){return t.vehicleId===vid||t.driverId===did;});return p.trips.some(function(t){if(t.vehicleId!==vid&&t.driverId!==did)return false;var a=t.departureMin==null?0:Number(t.departureMin),b=t.estimatedReturnMin!=null?Number(t.estimatedReturnMin):t.endMin!=null?Number(t.endMin):t.mode==='OWN_LONGHAUL_TENTATIVE'?Math.max(2,Number(t.leadDays)||2)*2*1440:1440;return !Number.isFinite(a)||!Number.isFinite(b)||loadStart<offset+b&&clock>offset+a;});}))return null;
    return {stops:stops,loadingStartMin:loadStart,loadingMin:loadMin,handlingEvents:events,returnMin:Math.round(clock),leadDays:deliveredDay,waitMin:wait,restMin:rest,rosterWaitMin:rosterWait,km:km,emptyKm:emptyKm,tolls:tolls,driveMin:driveMin,pickupMin:pickupMin,returnCompletion: returnCompletion};
  }
  // Dài tuyến: chỉ lập PHƯƠNG ÁN xe/tài xế dự kiến; ca nhiều ngày và cổng đường bộ M3 chưa xác minh.
  function longHaul_(data,seed,v,driver,allTasks,date,scenario,departureOverride,usedReturns,requiredReturn,preferCorridor,preferMixedOrders){
    if(String(v.base_id)!==seed.origin_id||String(v.status)!=='READY'||String(driver.base_id)!==seed.origin_id)return null;
    var ty=data.typeById[String(v.type_id)],sku=data.skusById[seed.sku_id],home=node_(data,seed.origin_id);
    if(!ty||!sku||!home||!compat_(data,String(v.type_id),seed)||String(driver.licensed_types||'').split(',').map(function(x){return x.trim();}).indexOf(String(v.type_id))<0)return null;
    var dayCap=Number(driver.max_drive_min_day);if(!(dayCap>0))return null;
    var shifts=data.multiShiftsByDriver[String(driver.driver_id)]||[];
    var open=Number(home.open_min),close=Number(home.close_min);
    if(!shifts.length||!Number.isFinite(open)||!Number.isFinite(close)||close<=open)return null;
    var zero=Date.parse(date+'T00:00:00Z');
    var direct=arc_(data,seed.origin_id,seed.destination_id,date),directBack=arc_(data,seed.destination_id,seed.origin_id,date);
    if(!direct||!directBack)return null;
    // Do not run the expensive multi-day search for every short regional seed unless a long compatible order exists.
    var others=scenario==='BASELINE'?[]:allTasks.filter(function(o){return o!==seed&&o.origin_id===seed.origin_id&&compat_(data,String(v.type_id),o)&&o.qtyCars+seed.qtyCars<=Number(ty.slots);});
    var longPossible=Number(direct.drive_min)+Number(directBack.drive_min)>dayCap||others.some(function(o){var a=arc_(data,o.origin_id,o.destination_id,date),b=arc_(data,o.destination_id,o.origin_id,date);return a&&b&&Number(a.drive_min)+Number(b.drive_min)>dayCap;});
    if(!longPossible)return null;
    var used=usedReturns||data.usedReturns||{}, returnRows=(data.returns||[]).filter(function(r){
      var rid=String(r.return_id),q=Number(r.qty_cars),sk=data.skusById[String(r.sku_id)],w=VA_returnWindowV48_(r,date);
      if(!rid||used[rid]||requiredReturn!==undefined&&String(requiredReturn)!==rid||String(r.status)!=='APPROVED'||!flag_(r.quality_approved)||String(r.dropoff_id)!==seed.origin_id||!sk||!w||!(r.ready_date||r.planning_date)||!r.return_deadline_date||w.due===null||w.unload===null||!Number.isSafeInteger(q)||q<=0)return false;
      if(String(sk.powertrain)==='BEV'&&!flag_(r.ev_safety_approved))return false;
      return !!buildLoad_(data,String(ty.type_id),[{sku_id:String(r.sku_id),qtyCars:q,condition:String(r.condition||'NORMAL'),quality_approved:r.quality_approved,destination_id:seed.origin_id,orderId:rid,requestId:rid}]);
    });
    function make_(list){
      var units=list.reduce(function(n,o){return n+o.qtyCars;},0),weight=list.reduce(function(n,o){return n+o.qtyCars*Number(data.skusById[o.sku_id].curb_weight_kg);},0);
      var loadPlan=buildLoad_(data,String(ty.type_id),list);if(!loadPlan)return null;
      var ready=Math.max.apply(null,list.map(function(o){return Number(o.ready);}));
      var due=Math.min.apply(null,list.map(function(o){return (Date.parse(o.needBy+'T00:00:00Z')-zero)/60000+Number(o.deadline);}));
      if(!Number.isFinite(ready)||!Number.isFinite(due))return null;
      // Event-based departures: explicit roster starts after cargo is ready. No predicted future orders.
      // Keep a bounded first three feasible shift starts; departureOverride belongs to existing schedule search.
      var deps=[],loadMin=VA_M2_handlingMinV56_(home,units,0);shifts.forEach(function(sh){var offset=Math.floor(sh.start/1440)*1440,earliest=Math.max(ready,sh.start,offset+open),latest=Math.min(sh.end,offset+close,due),start=loadStart_(data,home,departureOverride==null?earliest:Math.max(earliest,Number(departureOverride)-loadMin),loadMin,latest),dep=start===null?Infinity:start+loadMin;
        if(departureOverride!=null&&dep!==Number(departureOverride))return;
        if(dep>=ready&&dep>=sh.start&&dep<sh.end&&dep>=offset+open&&dep<offset+close&&dep<due&&deps.indexOf(dep)<0)deps.push(dep);});
      deps=deps.slice(0,departureOverride==null?3:1);
      var trips=[];
      // Enumerate stop order for at most MAX_STOPS; this does not imply physical deck unloading certification.
      perms_(list).forEach(function(seq){deps.forEach(function(dep){
        var base=multiDaySchedule_(data,date,seed,v,driver,seq,null,null,dep);
        var variants=requiredReturn?returnRows.slice():[null].concat(returnRows);
        variants.forEach(function(ret){
        var sch=ret?multiDaySchedule_(data,date,seed,v,driver,seq,null,ret,dep):base;
        if(!sch||Math.floor(sch.returnMin/1440)===Math.floor(dep/1440)&&dep<1440)return;
        function priced_(sched,returnQty){var e=ownCost_(ty,sched.km,sched.emptyKm,units,returnQty,sched.tolls,sched.waitMin,data.waitBilling),x=VA_multiDayExtraV48_(data.vehicle_cost_profiles,ty.type_id,dep,sched.returnMin);e.breakdown.costComplete=x.complete;e.breakdown.overnightCount=x.overnights;e.breakdown.occupiedDays=x.occupiedDays;if(x.extra!==null){e.breakdown.incrementalMultiDayVnd=Math.round(x.extra);e.total+=e.breakdown.incrementalMultiDayVnd;e.breakdown.totalVnd=e.total;}return e;}
        var est=priced_(sch,ret?Number(ret.qty_cars):0),bh=null;
        if(ret){
          var pickup=String(ret.pickup_id),last=seq[seq.length-1].destination_id,solo=arc_(data,seed.origin_id,pickup,date),retArc=arc_(data,pickup,seed.origin_id,date);
          var baseCost=base?priced_(base,0).total:null;
          var knownCost=est.total;
          var extra=baseCost===null?null:knownCost-baseCost;
          var separate=solo&&retArc?ownCost_(ty,Number(solo.km)+Number(retArc.km),Number(solo.km),0,Number(ret.qty_cars),Number(solo.toll_vnd)+Number(retArc.toll_vnd),0,data.waitBilling).total:null;
          // An independent pickup is only an OD counterfactual, not a feasible scheduled trip.
          // Do not filter a required same-scope return using a different service scope.
          if(!requiredReturn&&(extra===null||separate===null||extra>=separate||!base||sch.emptyKm>=base.emptyKm))return;
          bh={returnId:String(ret.return_id),skuId:String(ret.sku_id),condition:String(ret.condition||''),qtyCars:Number(ret.qty_cars),pickupId:pickup,dropoffId:seed.origin_id,pickupMin:sch.pickupMin,completionMin:sch.returnCompletion,emptyKm:sch.emptyKm,emptyKmCombined:sch.emptyKm,emptyKmWithoutPickup:base?base.emptyKm:null,emptyKmSeparate:solo?Number(solo.km):null,emptyKmAvoided:base&&solo?base.emptyKm+Number(solo.km)-sch.emptyKm:null,incrementalCostVnd:extra,separateTripEstimateVnd:separate,estimatedSavingVnd:extra!==null&&separate!==null?separate-extra:null,separateScheduleVerified:false,benefitVerified:false,economicBasis:'SIMULATED_SEPARATE_ROUND_TRIP_KNOWN_COST_ONLY'};
        }
        est.breakdown.basis='OWN_OD_MULTI_DAY_ROSTER_ESTIMATE';
        trips.push({tripId:'',mode:'OWN_LONGHAUL_TENTATIVE',vehicleId:String(v.vehicle_id),driverId:String(driver.driver_id),driverTentative:true,typeId:String(ty.type_id),quoteId:'',originId:seed.origin_id,originLabel:label_(data,seed.origin_id),orderIds:seq.map(function(x){return x.orderId;}),requestKinds:seq.map(function(x){return x.kind;}),requestIds:seq.map(function(x){return x.requestId;}),stops:sch.stops,loadingStartMin:sch.loadingStartMin,loadingMin:sch.loadingMin,handlingEvents:sch.handlingEvents,carCount:units,payloadKg:weight,slots:Number(ty.slots),fillPercent:rnd_(100*units/Number(ty.slots)),loadPlan:loadPlan,distanceKm:rnd_(sch.km),emptyKm:rnd_(sch.emptyKm),driveMin:sch.driveMin,endMin:null,departureMin:dep,minSlackMin:null,costVnd:Math.round(est.total),costBreakdown:est.breakdown,leadDays:sch.leadDays,estimatedReturnMin:sch.returnMin,estimatedRestMin:sch.restMin,estimatedRosterWaitMin:sch.rosterWaitMin,waitMin:sch.waitMin,needBy:seq.map(function(x){return x.needBy;}).sort().pop(),estimatedRoad:true,backhaul:bh,sourceType:'SIMULATED_OD_MULTI_DAY_ROSTER_UNCONFIRMED',verification:'REQUIRES_M3_MULTI_DAY_ROSTER_ROUTE_AND_VEHICLE_CHECK'});
        });
      });});
      // V50: compare candidate service scopes using a declared independent-pickup
      // operating-cost counterfactual, not a reward per returned vehicle. Do not
      // compare raw prices across unequal service scopes. This is a heuristic
      // screening proxy, not a booked/feasible independent pickup schedule.
      var best=trips.slice().sort(function(a,b){return (preferCorridor&&requiredReturn===undefined?VA_corridorBackhaulCars_(b)-VA_corridorBackhaulCars_(a):0)||VA_returnScopeCostV50_(a)-VA_returnScopeCostV50_(b)||deliveryFinish_(a)-deliveryFinish_(b)||a.emptyKm-b.emptyKm||a.costVnd-b.costVnd;})[0];
      if(!best)return null;
      var id=String(best.backhaul&&best.backhaul.returnId||'');
      return chooseRoute_(trips.filter(function(t){return String(t.backhaul&&t.backhaul.returnId||'')===id;}),scenario,!!data._balanceChebySeed);
    }
    if(departureOverride!=null){var fixed=make_(allTasks);return fixed?{trip:fixed,chosen:allTasks.slice()}:null;}
    var selected=[seed],current=make_(selected),variants=[];
    if(current)variants.push({trip:current,chosen:selected.slice()});
    // Feasible insertion on same-origin confirmed orders, including different destinations.
    // Nearest directed arcs bound the search; retain the singleton as a real alternative.
    others.sort(function(a,b){function near(o){if(o.destination_id===seed.destination_id)return 0;var x=arc_(data,seed.destination_id,o.destination_id,date),y=arc_(data,o.destination_id,seed.destination_id,date);return Math.min(x?Number(x.km):Infinity,y?Number(y.km):Infinity);}return (preferMixedOrders?Number(a.orderId===seed.orderId)-Number(b.orderId===seed.orderId):0)||near(a)-near(b)||a.needBy.localeCompare(b.needBy)||a.orderId.localeCompare(b.orderId);});
    others=others.slice(0,6);
    // V38: distinct feasible load groups, not just a greedy chain. Enumerate the
    // full subset family for at most four orders (seed plus three partners).
    // For larger neighborhoods preserve all feasible pairs and the bounded greedy chain.
    // No extra pricing rule; every column is validated by make_().
    var seenGroups=Object.create(null);
    function remember_(list,t){if(!t)return;var key=JSON.stringify(list.map(function(o){return o.requestId;}).sort());if(seenGroups[key])return;seenGroups[key]=true;variants.push({trip:t,chosen:list.slice()});}
    if(others.length<=3){
      for(var mask=1;mask<(1<<others.length);mask++){
        var list=[seed];others.forEach(function(o,j){if(mask&(1<<j))list.push(o);});
        if(list.length<=MAX_STOPS)remember_(list,make_(list));
      }
    }else for(var k=1;k<MAX_STOPS&&others.length;k++){
      var trials=[];others.forEach(function(o){var list=selected.concat([o]),t=make_(list);if(t){remember_(list,t);trials.push({o:o,trip:t,chosen:list,cost:t.costVnd/t.carCount,time:deliveryFinish_(t)});}});
      if(!trials.length)break;
      var best=rankCandidates_(trials,scenario,!!data._balanceChebySeed);selected=best.chosen;current=best.trip;
      others=others.filter(function(o){return o!==best.o;});
    }
    if(!variants.length)return null;
    var ranked=variants.map(function(x){return {trip:x.trip,chosen:x.chosen,cost:x.trip.costVnd/x.trip.carCount,time:deliveryFinish_(x.trip)};});
    var result=rankCandidates_(ranked,scenario,!!data._balanceChebySeed);result.variants=variants;return result;
  }
  /**
   * M2: bounded local search for all three objectives over complete OWN trip assignments.
   * Neighborhoods: merge, 1-task relocation, and 1-task swap.
   * Each changed truckload is rebuilt with the original route_ feasibility checks:
   * capacity/deck, vehicle+driver, time windows, work shift, road OD and returns.
   * Objective: strict improvement of the whole-plan cost / delivery time / balanced score.
   * No penalty weights, no invented savings, no claim of global optimality.
   * Other modes (3PL, provisional multi-day) remain unchanged in this patch.
   */
  function refinePlan_(data,date,inputTrips,normalizedTasks,scenario){
    function tm(t){return deliveryFinish_(t);}
    var initialCost=inputTrips.reduce(function(a,t){return a+t.costVnd;},0);
    var completeTime=inputTrips.every(function(t){return tm(t)!==null;});
    var initialTime=completeTime?inputTrips.reduce(function(a,t){return Math.max(a,tm(t));},0):null;
    var initialEmpty=VA_emptySumV51_(inputTrips),useEmpty=initialEmpty!==null;
    var cRef=Math.max(1,initialCost),tRef=Math.max(1,initialTime||1),eRef=Math.max(1,initialEmpty||1);
    // Cost or speed optimization is meaningful on the same covered outbound AND return demand.
    // Unknown multi-day/3PL delivery time is not silently replaced by zero.
    var objective=scenario==='EMPTY'?(useEmpty?'EMPTY':'COST'):scenario==='COST'?'COST':completeTime?scenario:'COST_FALLBACK_TIME_UNKNOWN';
    var cheby=objective==='BALANCED'&&!!data._balanceChebySeed;
    // Fixed seed scales for the local surrogate; final selection uses Pareto min/max.
    function rank(c,t,e){
      var x=c/cRef,y=completeTime?t/tRef:0,z=useEmpty?e/eRef:0;
      if(objective==='SERVICE')return [y,x,z];
      if(objective==='EMPTY')return [z,x,y];
      if(objective==='BALANCED')return [cheby?Math.max(x,y,z):x+y+z,z,x,y];
      return [x,y,z];
    }
    function cmp(a,b){for(var k=0;k<a.length;k++){var d=a[k]-b[k];if(Math.abs(d)>1e-12)return d;}return 0;}
    var currentCost=initialCost,currentTime=initialTime,currentEmpty=initialEmpty;
    var trips=inputTrips.slice(),taskById=Object.create(null);
    normalizedTasks.forEach(function(t){taskById[String(t.requestId)]=t;});
    var vehicles=by_(data.vehicles,'vehicle_id'),drivers=by_(data.drivers,'driver_id');
    var steps=0,attempts=0,MAX_ATTEMPTS=160,MAX_STEPS=6;
    function taskList_(t){
      var ids=t.requestIds||[],out=[];
      for(var k=0;k<ids.length;k++){
        var row=taskById[String(ids[k])];
        if(!row)return null;
        out.push(row);
      }
      return out;
    }
    function reservations_(i,j){
      var ret=Object.assign({},data.usedReturns);
      trips.forEach(function(t,k){
        if(k!==i&&k!==j&&t.backhaul&&t.backhaul.returnId)ret[t.backhaul.returnId]=true;
      });
      return ret;
    }
    function rebuild_(list,original,reserved){
      if(!list.length)return null;
      if(list.length>MAX_STOPS)return null;
      var vehicle=vehicles[String(original.vehicleId)],driver=drivers[String(original.driverId)];
      if(!vehicle||!driver)return null;
      var shiftList=data.shiftsByDriver[String(original.driverId)]||[],result=null;
      shiftList.forEach(function(shift){
        var test=route_(list,vehicle,driver,shift,data,objective==='SERVICE'?'SERVICE':objective==='BALANCED'?'BALANCED':objective==='EMPTY'?'EMPTY':'COST',date,reserved);
        if(test&&(!result||cmp(rank(test.costVnd,tm(test),test.emptyKm),rank(result.costVnd,tm(result),result.emptyKm))<0))result=test;
      });
      if(result){result.mode='OWN';result.verification='REQUIRES_M3_ROUTE_CHECK';
        result.tripId=original.tripId;}
      return result;
    }
    function candidate_(i,j,first,second){
      var oldA=trips[i],oldB=trips[j],reserved=reservations_(i,j);
      var newA=first.length?rebuild_(first,oldA,reserved):null;
      if(first.length&&!newA)return null;
      if(newA&&newA.backhaul)reserved[newA.backhaul.returnId]=true;
      var newB=second.length?rebuild_(second,oldB,reserved):null;
      if(second.length&&!newB)return null;
      // Both trips had their resources separately reserved in the original plan.
      // Reusing either one's own vehicle and driver cannot create conflicts.
      var returnKey=function(a,b){return [a,b].filter(function(t){return t&&t.backhaul;}).map(function(t){return String(t.backhaul.returnId);}).sort().join("|");};
      if(returnKey(oldA,oldB)!==returnKey(newA,newB))return null;
      var before=Number(oldA.costVnd)+Number(oldB.costVnd);
      var after=Number(newA?newA.costVnd:0)+Number(newB?newB.costVnd:0);
      var nextTime=completeTime?Math.max.apply(null,[0].concat(trips.filter(function(t,k){return k!==i&&k!==j;}).map(tm),newA?[tm(newA)]:[],newB?[tm(newB)]:[])):null;
      if(completeTime&&(tm(oldA)===null||tm(oldB)===null||(newA&&tm(newA)===null)||(newB&&tm(newB)===null)))return null;
      // Max is non-additive: evaluate the whole-plan objective.
      var oldE=oldA.emptyKm+oldB.emptyKm,newE=(newA?newA.emptyKm:0)+(newB?newB.emptyKm:0);
      var beforeRank=rank(currentCost,currentTime,currentEmpty),afterRank=rank(currentCost-before+after,completeTime?nextTime:null,useEmpty?currentEmpty-oldE+newE:null);
      if(!afterRank.every(Number.isFinite)||cmp(afterRank,beforeRank)>=0)return null;
      return {i:i,j:j,a:newA,b:newB,rank:afterRank};
    }
    while(steps<MAX_STEPS && attempts<MAX_ATTEMPTS){
      var best=null;
      outer: for(var i=0;i<trips.length;i++){
        if(trips[i].mode!=='OWN')continue;
        var aa=taskList_(trips[i]);if(!aa)continue;
        for(var j=i+1;j<trips.length;j++){
          if(trips[j].mode!=='OWN'||trips[i].originId!==trips[j].originId)continue;
          var bb=taskList_(trips[j]);if(!bb)continue;
          function consider_(x,y){
            if(attempts>=MAX_ATTEMPTS)return;
            attempts++;
            var c=candidate_(i,j,x,y);
            if(c&&(!best||cmp(c.rank,best.rank)<0))best=c;
          }
          // Merge entire loads, preserving every assigned request.
          if(aa.length+bb.length<=MAX_STOPS){consider_(aa.concat(bb),[]);consider_([],aa.concat(bb));}
          // Relocate an indivisible request fragment; do not duplicate/lose it.
          for(var x=0;x<aa.length;x++)if(bb.length<MAX_STOPS)
            consider_(aa.filter(function(_,k){return k!==x;}),bb.concat([aa[x]]));
          for(var y=0;y<bb.length;y++)if(aa.length<MAX_STOPS)
            consider_(aa.concat([bb[y]]),bb.filter(function(_,k){return k!==y;}));
          // Exchange one request fragment between two already assigned trucks.
          for(var x2=0;x2<aa.length;x2++)for(var y2=0;y2<bb.length;y2++){
            var a2=aa.slice(),b2=bb.slice();a2[x2]=bb[y2];b2[y2]=aa[x2];
            consider_(a2,b2);
          }
          if(attempts>=MAX_ATTEMPTS)break outer;
        }
      }
      if(!best)break;
      var next=[];
      trips.forEach(function(t,k){
        if(k===best.i){if(best.a)next.push(best.a);}
        else if(k===best.j){if(best.b)next.push(best.b);}
        else next.push(t);
      });
      trips=next;steps++;
      currentCost=trips.reduce(function(a,t){return a+t.costVnd;},0);
      if(completeTime)currentTime=trips.reduce(function(a,t){return Math.max(a,tm(t));},0);
      if(useEmpty)currentEmpty=VA_emptySumV51_(trips);
    }
    trips.forEach(function(t,k){trips[k]=Object.assign({},t,{tripId:'M2-'+scenario+'-'+String(k+1).padStart(3,'0')});});
    var finalCost=trips.reduce(function(sum,t){return sum+Number(t.costVnd||0);},0);
    return {trips:trips,diagnostic:{method:'BOUNDED_LOCAL_SEARCH_MERGE_RELOCATE_SWAP',
      attempts:attempts,steps:steps,objective:objective,balanceSearchMethod:objective==='BALANCED'?(cheby?'TCHEBYCHEFF_SEED_SCALE':'WEIGHTED_SUM_DIVERSITY_SEED'):null,referenceCostVnd:cRef,referenceMakespanMin:completeTime?tRef:null,emptyObjective:useEmpty,constructiveEmptyKm:initialEmpty,finalEmptyKm:VA_emptySumV51_(trips),constructiveCostVnd:initialCost,finalCostVnd:finalCost,constructiveMakespanMin:initialTime,finalMakespanMin:completeTime?trips.reduce(function(a,t){return Math.max(a,tm(t));},0):null,
      improvementVnd:initialCost-finalCost,notGlobalOptimalityProof:true}};
  }
  // Repair an uncovered fragment by inserting it into a feasible already-assigned trip.
  // Uses real delivery stops, not an invented waypoint or zero-length OD between distinct nodes.
  // Fixed vehicle/driver and return scope; no duplicate resources or orders.
  function repairUnserved_(d,date,trips,unserved,normalized,scenario){
    var result=trips.slice(),pending=unserved.slice(),byTask=by_(normalized,'requestId');
    var vehicles=by_(d.vehicles,'vehicle_id'),drivers=by_(d.drivers,'driver_id');
    var attempts=0,added=0;
    for(var k=0;k<pending.length&&attempts<100;){
      var task=byTask[String(pending[k].requestId||'')],best=null;
      if(!task){k++;continue;}
      for(var i=0;i<result.length&&attempts<100;i++){
        var t=result[i];if(t.mode!=='OWN'||t.originId!==task.origin_id||t.requestIds.length>=MAX_STOPS)continue;
        var list=t.requestIds.map(function(id){return byTask[id];});if(list.some(function(x){return !x;}))continue;
        var reserved=Object.assign({},d.usedReturns);result.forEach(function(x,j){if(j!==i&&x.backhaul)reserved[x.backhaul.returnId]=true;});
        var v=vehicles[t.vehicleId],dr=drivers[t.driverId];if(!v||!dr)continue;
        (d.shiftsByDriver[t.driverId]||[]).forEach(function(shift){
          if(attempts>=100)return;attempts++;
          var n=route_(list.concat([task]),v,dr,shift,d,scenario,date,reserved);
          if(!n||String(n.backhaul&&n.backhaul.returnId||'')!==String(t.backhaul&&t.backhaul.returnId||''))return;
          var delta=n.costVnd-t.costVnd;
          if(!best||delta<best.delta){n.mode='OWN';n.verification='REQUIRES_M3_ROUTE_CHECK';n.tripId=t.tripId;best={index:i,trip:n,delta:delta};}
        });
      }
      if(best){result[best.index]=best.trip;pending.splice(k,1);added+=task.qtyCars;}else k++;
    }
    return {trips:result,unserved:pending,addedCars:added,attempts:attempts};
  }
  function sameCoveredRequests_(x,y){
    var ids=function(plan){var qty={},returns=[];plan.trips.forEach(function(t){(t.stops||[]).forEach(function(st){var id=String(st.orderId);qty[id]=(qty[id]||0)+Number(st.qtyCars||0);});if(t.backhaul)returns.push(String(t.backhaul.returnId)+':'+String(t.backhaul.qtyCars));});return JSON.stringify([Object.keys(qty).sort().map(function(k){return [k,qty[k]];}),returns.sort()]);};
    return ids(x)===ids(y);
  }
  // Balanced scores are dimensionless, computed within the current feasible candidate pool.
  // Equal weight is a declared demo preference, not an empirically calibrated coefficient.
  function rankCandidates_(pool,scenario,cheby){
    if(!pool.length)return null;
    if(scenario==='BASELINE'||scenario==='MANUAL_GROUP')return pool[0];
    var known=pool.filter(function(x){return x.time!==null&&Number.isFinite(x.time);});
    if(!known.length)return pool.slice().sort(function(a,b){return a.cost-b.cost||b.trip.carCount-a.trip.carCount;})[0];
    if(scenario==='COST'&&known.length!==pool.length)return pool.slice().sort(function(a,b){return a.cost-b.cost||b.trip.carCount-a.trip.carCount;})[0];
    var use=known.every(function(x){return VA_emptyTripV51_(x.trip)!==null;});
    var vec=function(x){return [x.cost,x.time,use?VA_emptyTripV51_(x.trip)/Math.max(1,x.trip.carCount):null];};
    return VA_objectivePickV51_(VA_objectiveFrontV51_(known,vec,use),vec,scenario,0.5,use).row;
  }
  function evaluate_(data,scenario,date,selected,splitCap,longFirst,construction,recommendOnly){
    var src=sourceOrders_(data,date), normalized=normalized_(data,src,selected,date,splitCap);
    var tasks=normalized.tasks.slice(),unserved=normalized.excluded.slice();
    var usedVehicles=Object.assign({},data.usedVehicles),usedDrivers=Object.assign({},data.usedDrivers);
    var usedReturns=Object.assign({},data.usedReturns),usedQuotes=Object.assign({},data.usedQuotes);
    if(construction==='NO_RETURN')(data.returns||[]).forEach(function(r){usedReturns[String(r.return_id)]=true;});
    var trips=[],MAX_PER_ORIGIN=30;
    function bearing(o){var a=node_(data,o.origin_id),b=node_(data,o.destination_id);if(!a||!b)return Infinity;
      var rad=Math.PI/180,lat1=Number(a.latitude)*rad,lat2=Number(b.latitude)*rad,dl=(Number(b.longitude)-Number(a.longitude))*rad;
      if(![lat1,lat2,dl].every(Number.isFinite))return Infinity;
      return (Math.atan2(Math.sin(dl)*Math.cos(lat2),Math.cos(lat1)*Math.sin(lat2)-Math.sin(lat1)*Math.cos(lat2)*Math.cos(dl))+2*Math.PI)%(2*Math.PI);}
    tasks.sort(function(a,b){
      if(construction==='SWEEP'){var origin=a.origin_id.localeCompare(b.origin_id);if(origin)return origin;var angle=bearing(a)-bearing(b);if(Number.isFinite(angle)&&angle)return angle;}
      if(construction==='SLACK'){
        function slack(o){var z=arc_(data,o.origin_id,o.destination_id,date);return z?(Date.parse(o.needBy+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/60000+Number(o.deadline)-Number(o.ready)-Number(z.drive_min)-Number(o.service):Infinity;}
        var deltaSlack=slack(a)-slack(b);if(deltaSlack)return deltaSlack;
      }
      if(construction==='LARGEST'&&a.qtyCars!==b.qtyCars)return b.qtyCars-a.qtyCars;
      if(longFirst){var aa=arc_(data,a.origin_id,a.destination_id,date),bb=arc_(data,b.origin_id,b.destination_id,date);var delta=(bb?Number(bb.drive_min):0)-(aa?Number(aa.drive_min):0);if(delta)return delta;}
      if(scenario==='BASELINE')return a.orderId.localeCompare(b.orderId);
      if(scenario==='MANUAL_GROUP')return a.origin_id.localeCompare(b.origin_id)||a.destination_id.localeCompare(b.destination_id)||a.orderId.localeCompare(b.orderId);
      if(scenario==='SERVICE')return a.needBy.localeCompare(b.needBy)||a.deadline-b.deadline||a.priority-b.priority;
      if(scenario==='COST')return a.origin_id.localeCompare(b.origin_id)||a.destination_id.localeCompare(b.destination_id)||a.needBy.localeCompare(b.needBy);
      return a.priority-b.priority||a.needBy.localeCompare(b.needBy)||a.origin_id.localeCompare(b.origin_id);
    });
    function quoteCandidates_(seed){return data.carrier_quotes.filter(function(q){return !!quoteEligible_(data,q,seed,date,usedQuotes);});}
    function buildQuote_(q,seed,partners){
      var type=data.typeById[String(q.type_id)],sku=data.skusById[seed.sku_id],sp=quoteEligible_(data,q,seed,date,usedQuotes);
      if(!sp)return null;
      var capacity=Math.min(Number(type.slots),sp.cap);
      if(!Number.isInteger(capacity)||capacity<seed.qtyCars)return null;
      var chosen=[seed],total=seed.qtyCars,totalWeight=seed.qtyCars*Number(sku.curb_weight_kg);
      if(scenario!=='BASELINE'){
        // Route-specific approved quote only; enumerate provided partner candidates.
        (partners||[]).forEach(function(x){
          if(x===seed||x.origin_id!==seed.origin_id||x.destination_id!==seed.destination_id)return;
          if(!quoteEligible_(data,q,x,date,usedQuotes))return;
          var wt=Number(data.skusById[x.sku_id].curb_weight_kg)*x.qtyCars;
          if(total+x.qtyCars<=capacity && totalWeight+wt<=Number(type.payload_kg)&&
             buildLoad_(data,String(type.type_id),chosen.concat([x]))&&VA_quoteScheduleV29_(sp,date,chosen.concat([x]),node_(data,seed.origin_id),node_(data,seed.destination_id),0)){
            chosen.push(x);total+=x.qtyCars;totalWeight+=wt;
          }
        });
      }
      var loadPlan=buildLoad_(data,String(type.type_id),chosen);if(!loadPlan)return null;
      var schedule=VA_quoteScheduleV29_(sp,date,chosen,node_(data,seed.origin_id),node_(data,seed.destination_id),0);if(!schedule)return null;
      var quoted=VA_quoteCostV29_(sp,total);
      var arc=arc_(data,seed.origin_id,seed.destination_id,date);
      // Báo giá có thể tồn tại dù chưa có arc; ghi rõ tuyến chưa xác minh, không bịa quãng đường.
      var km=arc?Number(arc.km):null;
      var drive=arc?Number(arc.drive_min):null;
      return {tripId:'',mode:'3PL',quoteId:String(q.quote_id),carrierId:String(q.carrier_id),
        vehicleId:'',driverId:'',carrierName:String(((data.carrierById||{})[String(q.carrier_id)]||{}).display_name||q.carrier_id),typeId:String(q.type_id),originId:seed.origin_id,
        originLabel:label_(data,seed.origin_id),orderIds:chosen.map(function(o){return o.orderId;}),
        requestKinds:chosen.map(function(o){return o.kind;}),requestIds:chosen.map(function(o){return o.requestId;}),
        stops:chosen.map(function(o,i){return {id:o.destination_id,label:label_(data,o.destination_id),
          qtyCars:o.qtyCars,requestId:o.requestId,orderId:o.orderId,skuId:o.sku_id,arrivalMin:null,estimatedArrivalMin:schedule.times[i].arrival,completionMin:schedule.times[i].completion,serviceMin:schedule.times[i].service,needBy:o.needBy,deadlineMin:o.deadline,readyMin:o.ready,condition:o.condition};}),
        carCount:total,payloadKg:totalWeight,slots:capacity,loadPlan:loadPlan,
        fillPercent:rnd_(100*total/capacity),distanceKm:km===null?null:rnd_(km),
        emptyKm:null,driveMin:null,endMin:null,departureMin:schedule.pickup,handlingEvents:schedule.times.map(function(t){return {nodeId:seed.destination_id,start:t.arrival,end:t.completion,kind:'UNLOAD'};}),
        costVnd:quoted,quoteService:{simulationOnly:sp.simulationOnly,poolId:sp.pool,chargingUnit:sp.unit,serviceLevel:String(q.service_level),pickupMin:schedule.pickup,arrivalMin:schedule.arrival,completionMin:schedule.completion,timeBasis:schedule.timeBasis,bookingMin:0,costScope:String(q.cost_scope)},costBreakdown:{basis:'3PL_QUOTE_SIMULATED',totalVnd:quoted,quotedVnd:quoted},minSlackMin:null,backhaul:null,
        leadDays:Number(q.lead_days),needBy:seed.needBy,
        verification:'REQUIRES_M3_ROUTE_AND_CARRIER_CONFIRMATION',
        sourceType:'3PL_QUOTE_SIMULATED_NOT_BOOKED',estimatedRoad:true};
    }
    var loops=0;
    while(tasks.length){
      if(++loops>185)fail_('Thuật toán vượt giới hạn vòng; không phát sinh kế hoạch');
      var seed=tasks[0],best=null,pool=[],soloPool=[];
      // Xe nội bộ: chốt theo ca có dữ liệu. Chỉ xếp một chuyến/xe/tài xế/lượt tính.
      data.vehicles.forEach(function(v){
        if(usedVehicles[String(v.vehicle_id)]||String(v.status)!=='READY'||String(v.base_id)!==seed.origin_id)return;
        data.drivers.forEach(function(driver){
          if(usedDrivers[String(driver.driver_id)]||String(driver.base_id)!==seed.origin_id)return;
          (data.shiftsByDriver[String(driver.driver_id)]||[]).forEach(function(shift){
            var chosen=[seed],trip=route_(chosen,v,driver,shift,data,scenario,date,usedReturns);
            if(!trip)return;
            if(recommendOnly){
              trip.mode='OWN';trip.verification='REQUIRES_M3_ROUTE_CHECK';
              soloPool.push({trip:trip,cost:trip.costVnd/Math.max(1,trip.carCount),time:deliveryFinish_(trip)});
            }
            if(scenario!=='BASELINE'&&construction!=='PARALLEL'){
              var others=tasks.slice(1).filter(function(o){return o.origin_id===seed.origin_id;});
              function near_(o){if(o.destination_id===seed.destination_id)return 0;var a=arc_(data,seed.destination_id,o.destination_id,date),b=arc_(data,o.destination_id,seed.destination_id,date);return Math.min(a?Number(a.km):Infinity,b?Number(b.km):Infinity);}
              others.sort(function(a,b){if(construction==='SWEEP'){var base=bearing(seed),dist=function(o){var x=Math.abs(bearing(o)-base);return Math.min(x,2*Math.PI-x);};var delta=dist(a)-dist(b);if(Number.isFinite(delta)&&delta)return delta;}return (construction==='MERGE_PARTS'?Number(a.orderId===seed.orderId)-Number(b.orderId===seed.orderId):0)||(near_(a)-near_(b))||a.orderId.localeCompare(b.orderId);});others=others.slice(0,MAX_PER_ORIGIN);
              for(var add=0;add<MAX_STOPS-1;add++){
                var candidate=null,insertions=[];
                others.forEach(function(o){
                  if(chosen.indexOf(o)>=0)return;
                  var attempt=route_(chosen.concat([o]),v,driver,shift,data,scenario,date,usedReturns);
                  if(!attempt)return;
                  var alone=route_([o],v,driver,shift,data,null,date,usedReturns);
                  // Generalized savings: C(current)+C(single)-C(merged), on identical vehicle type.
                  // When a standalone route is not feasible, do not invent its cost.
                  var outboundCost=function(t){return t.costVnd-(t.backhaul?Number(t.backhaul.incrementalCostVnd)||0:0);};
                  var saving=alone?outboundCost(trip)+outboundCost(alone)-outboundCost(attempt):null;
                  if((scenario==='COST'||scenario==='BALANCED')&&saving!==null&&saving<=0)return;
                  if(scenario==='SERVICE'){
                    var oldArrival={};trip.stops.forEach(function(st){oldArrival[st.requestId]=VA_completionMinV33_(st);});
                    if(attempt.stops.some(function(st){return oldArrival[st.requestId]!=null&&VA_completionMinV33_(st)>oldArrival[st.requestId];}))return;
                  }
                  var inc=attempt.costVnd-trip.costVnd;
                  insertions.push({o:o,trip:attempt,cost:(saving===null?inc:-saving)/Math.max(1,o.qtyCars),time:deliveryFinish_(attempt)});
                });
                candidate=rankCandidates_(insertions,scenario,!!data._balanceChebySeed);
                if(!candidate)break;
                chosen.push(candidate.o);trip=candidate.trip;
              }
            }
            trip.mode='OWN',trip.verification='REQUIRES_M3_ROUTE_CHECK';
            pool.push({trip:trip,cost:trip.costVnd/Math.max(1,trip.carCount),time:deliveryFinish_(trip),chosen:chosen});
          });
        });
      });
      // Tuyến Bắc–Nam: phương án xe nhà nhiều ngày CHỈ TẠM TÍNH, không dùng ca một ngày để xác nhận.
      data.vehicles.forEach(function(v){
        if(usedVehicles[String(v.vehicle_id)]||String(v.status)!=='READY'||String(v.base_id)!==seed.origin_id)return;
        data.drivers.forEach(function(driver){
          if(usedDrivers[String(driver.driver_id)])return;
          var provisional=longHaul_(data,seed,v,driver,tasks,date,construction==='PARALLEL'?'BASELINE':scenario,null,usedReturns,undefined,construction==='BACKHAUL_CORRIDOR',construction==='MERGE_PARTS');
          if(!provisional)return;
          (provisional.variants||[provisional]).forEach(function(x){var t=x.trip;pool.push({trip:t,cost:t.costVnd/Math.max(1,t.carCount),time:deliveryFinish_(t),chosen:x.chosen});});
        });
      });
      // Nhà vận tải thuê là ứng viên khác; chỉ đề xuất theo báo giá, không khẳng định đã đặt.
      quoteCandidates_(seed).forEach(function(q){
        var partners=scenario==='BASELINE'?[]:tasks.filter(function(o){return o!==seed&&o.origin_id===seed.origin_id&&o.destination_id===seed.destination_id&&quoteEligible_(data,q,o,date,usedQuotes);});
        var subsets=[[]],seenQuote=Object.create(null);
        if(partners.length<=3){for(var mask=1;mask<(1<<partners.length);mask++)subsets.push(partners.filter(function(o,j){return !!(mask&(1<<j));}));}
        else {partners.slice(0,6).forEach(function(o){subsets.push([o]);});subsets.push(partners);}
        subsets.forEach(function(group){var t=buildQuote_(q,seed,group);if(!t)return;
          var key=JSON.stringify(t.requestIds.slice().sort());if(seenQuote[key])return;seenQuote[key]=true;
          if(data._quotePoolV29&&data._quotePoolV29.length<1000)data._quotePoolV29.push(t);
          pool.push({trip:t,cost:t.costVnd/Math.max(1,t.carCount),time:deliveryFinish_(t),chosen:tasks.filter(function(o){return t.requestIds.indexOf(o.requestId)>=0;})});
        });
      });
      // Retain actual feasible alternatives for restricted recommendation MILP, rather than
      // just the trips selected by the two greedy starts. Bound per-seed and total columns.
      if(recommendOnly&&data._recommendPoolV33){
        var allOptions=pool.concat(soloPool), keep=[], cap=120;
        var costOrder=function(a,b){return a.cost-b.cost||b.trip.carCount-a.trip.carCount||(a.time==null?Infinity:a.time)-(b.time==null?Infinity:b.time);};
        var timeOrder=function(a,b){return (a.time==null?Infinity:a.time)-(b.time==null?Infinity:b.time)||costOrder(a,b);};
        var loadOrder=function(a,b){return b.trip.carCount-a.trip.carCount||costOrder(a,b);};
        [costOrder,timeOrder,loadOrder].forEach(function(cmp){keep=keep.concat(allOptions.slice().sort(cmp).slice(0,4));});
        // Keep the best column per distinct order allocation, within the original pool cap.
        var distinct=Object.create(null);allOptions.slice().sort(costOrder).forEach(function(c){var k=JSON.stringify(c.trip.stops.map(function(st){return [String(st.orderId),String(st.requestId),Number(st.qtyCars)];}).sort(function(a,b){return JSON.stringify(a).localeCompare(JSON.stringify(b));}));if(!distinct[k])distinct[k]=c;});
        keep=keep.concat(Object.keys(distinct).slice(0,12).map(function(k){return distinct[k];}));
        keep.forEach(function(c){var t=c.trip,key=JSON.stringify([t.mode,t.vehicleId,t.driverId,t.quoteId,t.departureMin,t.costVnd,t.stops.map(function(st){return [st.orderId,st.qtyCars,VA_completionMinV33_(st)];}),t.backhaul&&t.backhaul.returnId]);
          if(data._recommendPoolV33.length<cap&&!data._recommendSeenV33[key]){data._recommendSeenV33[key]=true;data._recommendPoolV33.push(t);}
        });
      }
      // Independent constructive start: maximum feasible load first, then objective ranking.
      // This is a search variant, NOT the objective of the final plan.
      if(construction==='LARGEST'&&pool.length){var maxLoad=Math.max.apply(null,pool.map(function(x){return x.trip.carCount;}));pool=pool.filter(function(x){return x.trip.carCount===maxLoad;});}
      if(construction==='BACKHAUL_CORRIDOR'){var corridor=pool.filter(function(x){return VA_corridorBackhaulCars_(x.trip)>0;});if(corridor.length)pool=corridor;}
      best=rankCandidates_(scenario==='COST'&&construction!=='NO_RETURN'?pool.map(function(x){return Object.assign({},x,{cost:VA_returnScopeCostV50_(x.trip)/Math.max(1,x.trip.carCount)});}):pool,scenario,!!data._balanceChebySeed);
      if(!best){
        unserved.push({id:seed.orderId,requestId:seed.requestId,qtyCars:seed.qtyCars,
          reason:(data.invalidArcs.indexOf(seed.origin_id+'>'+seed.destination_id)>=0||data.invalidArcs.indexOf(seed.destination_id+'>'+seed.origin_id)>=0?'Cung OD trực tiếp có km/phút bằng 0 do dữ liệu mô phỏng chưa đủ; chưa tìm được chuyến ghép hợp lệ.':(data._ownOnly?'Chưa có xe/ca nội bộ phù hợp; kiểm tra ca, hạn giao và nguồn xe':'Chưa có xe/ca phù hợp hoặc báo giá 3PL đủ điều kiện; kiểm tra ca, hạn giao và nguồn xe'))});
        tasks.shift();continue;
      }
      best.trip.tripId='M2-'+scenario+'-'+String(trips.length+1).padStart(3,'0');
      trips.push(best.trip);
      if(best.trip.vehicleId)usedVehicles[best.trip.vehicleId]=true;
      if(best.trip.driverId)usedDrivers[best.trip.driverId]=true;
      if(best.trip.backhaul)usedReturns[best.trip.backhaul.returnId]=true;
      if(best.trip.quoteId)usedQuotes[best.trip.quoteId]=(usedQuotes[best.trip.quoteId]||0)+1;
      var taken={};best.chosen.forEach(function(x){taken[x.requestId]=true;});
      tasks=tasks.filter(function(o){return !taken[o.requestId];});
    }
    // COST local improvement is applied after the full feasible plan is built.
    // Coverage and unserved requests are invariant under its neighborhood moves.
    var costDiagnostic=null;
    var repair=null;
    if(!recommendOnly&&SCENARIOS.indexOf(scenario)>=0){repair=repairUnserved_(data,date,trips,unserved,normalized.tasks,scenario);trips=repair.trips;unserved=repair.unserved;}
    var constructed=trips.slice();
    if(!recommendOnly&&SCENARIOS.indexOf(scenario)>=0){
      var improved=refinePlan_(data,date,trips,normalized.tasks,scenario);
      trips=improved.trips;costDiagnostic=improved.diagnostic;costDiagnostic.repairCars=repair.addedCars;costDiagnostic.repairAttempts=repair.attempts;
    }
    var all=src.all.filter(function(o){return !selected || selected.indexOf(o.orderId)>=0;});
    return {scenario:scenario,splitCap:splitCap||0,summary:summary_(trips,all,unserved,scenario,costDiagnostic),trips:trips,unserved:unserved,constructed:SCENARIOS.indexOf(scenario)>=0?{scenario:scenario,splitCap:splitCap||0,summary:summary_(constructed,all,unserved,scenario,null),trips:constructed,unserved:unserved}:null};
  }
  // Management KPI, never a feasibility constraint. Same outbound trip, no pickup counterfactual.
  function returnKpiV49_(trips){
    var own=(trips||[]).filter(function(t){return t.mode==='OWN'||t.mode==='OWN_LONGHAUL_TENTATIVE';});
    function rows(ts){return ts.map(function(t){return {baselineKm:t.backhaul?t.backhaul.emptyKmWithoutPickup:t.emptyKm,actualKm:t.emptyKm};});}
    var result=VA_returnKpiV50_(rows(own),'M2_OD_SAME_OUTBOUND_NO_PICKUP');
    result.longhaul=VA_returnKpiV50_(rows(own.filter(function(t){return t.mode==='OWN_LONGHAUL_TENTATIVE';})),'M2_OD_SAME_OUTBOUND_NO_PICKUP');
    var northSouth=own.filter(function(t){return String(t.originId)==='F01'&&(t.stops||[]).some(function(st){return String(st.id)==='D03';});});
    result.northSouth=Object.assign(VA_returnKpiV50_(rows(northSouth),'M2_OD_SAME_OUTBOUND_NO_PICKUP'),VA_returnUsage_(northSouth.map(function(t){return {returnCars:t.backhaul?Number(t.backhaul.qtyCars):0,slots:t.slots};})));
    Object.assign(result,VA_returnUsage_(own.map(function(t){return {returnCars:t.backhaul?Number(t.backhaul.qtyCars):0,slots:t.slots};})));return result;
  }
  function summary_(trips,all,unserved,scenario,costDiagnostic){
    var units=trips.reduce(function(s,t){return s+t.carCount;},0);
    var total=all.reduce(function(s,o){return s+o.qtyCars;},0);
    var cost=trips.reduce(function(s,t){return s+t.costVnd;},0);
    var knownKm=trips.filter(function(t){return t.distanceKm!==null&&t.distanceKm!==undefined;});
    var own=trips.filter(function(t){return t.mode==='OWN'||t.mode==='OWN_LONGHAUL_TENTATIVE';});
    var quantityByOrder=Object.create(null);
    trips.forEach(function(t){t.stops.forEach(function(st){
      quantityByOrder[st.orderId]=(quantityByOrder[st.orderId]||0)+Number(st.qtyCars||0);
    });});
    var complete=all.filter(function(o){return Number(quantityByOrder[o.orderId]||0)===o.qtyCars;}).length;
    var partial=all.filter(function(o){var n=Number(quantityByOrder[o.orderId]||0);return n>0&&n<o.qtyCars;}).length;
    var knownDelivery=trips.every(function(t){return deliveryMean_(t)!==null&&deliveryFinish_(t)!==null;});
    var carMinutes=units&&knownDelivery?trips.reduce(function(a,t){return a+t.stops.reduce(function(n,st){return n+Number(st.qtyCars)*VA_completionMinV33_(st);},0);},0):null;
    var summary={timeMetric:"MAKESPAN",deliveryMakespanMin:units&&knownDelivery?trips.reduce(function(a,t){return Math.max(a,deliveryFinish_(t));},0):null,deliveryCarMinutes:carMinutes,deliveryMeanMin:carMinutes===null?null:carMinutes/units,scenario:scenario,ordersTotal:all.length,ordersServed:complete,partialOrders:partial,
      carsTotal:total,carsServed:units,trips:trips.length,ownTrips:own.length,
      thirdPartyTrips:trips.length-own.length,driversUsed:own.length,costVnd:Math.round(cost),
      distanceKm:rnd_(knownKm.reduce(function(s,t){return s+Number(t.distanceKm);},0)),
      distanceKnownTrips:knownKm.length,emptyKm:rnd_(own.reduce(function(s,t){return s+Number(t.emptyKm||0);},0)),
      fillPercent:trips.length?rnd_(100*units/trips.reduce(function(s,t){return s+Number(t.slots||0);},0)):0,
      servicePercent:total?rnd_(100*units/total):0,
      backhaulCount:trips.filter(function(t){return !!t.backhaul;}).length,
      unservedCount:unserved.length,unservedCars:unserved.reduce(function(s,t){return s+Number(t.qtyCars||0);},0),
      pendingM3Count:trips.length,estimatedRoad:true,
      bevCars:trips.reduce(function(s,t){return s+Number(t.loadPlan&&t.loadPlan.bevs||0);},0),
      mixedTrips:trips.filter(function(t){return t.loadPlan&&t.loadPlan.isMixed;}).length,
      illustrativeLoadTrips:trips.filter(function(t){return !t.loadPlan||!t.loadPlan.physicalLoadingApproved;}).length};
    summary.returnKpi=returnKpiV49_(trips);
    summary.optimizationEmptyKm=VA_emptySumV51_(trips);
    summary.costBreakdown=summarizeCosts_(trips);
    summary.flowCosts=Object.keys(trips.reduce(function(m,t){var key=t.originId+'>'+Array.from(new Set(t.stops.map(function(x){return x.id;}))).sort().join(',');m[key]=true;return m;},{})).map(function(key){var list=trips.filter(function(t){return t.originId+'>'+Array.from(new Set(t.stops.map(function(x){return x.id;}))).sort().join(',')===key;});var cars=list.reduce(function(a,t){return a+t.carCount;},0),c=list.reduce(function(a,t){return a+t.costVnd;},0);return {flow:key,cars:cars,trips:list.length,costVnd:c,costPerCarVnd:cars?Math.round(c/cars):null,km:list.reduce(function(a,t){return a+Number(t.distanceKm||0);},0),emptyVnd:summarizeCosts_(list).emptyDistanceVnd};});
    summary.multiDayTrips=trips.filter(function(t){return t.mode==='OWN_LONGHAUL_TENTATIVE';}).length;
    summary.costIncompleteTrips=trips.filter(function(t){return t.mode==='3PL'||t.mode==='OWN_LONGHAUL_TENTATIVE'&&(!t.costBreakdown||t.costBreakdown.costComplete!==true);}).length;
    summary.costComplete=summary.costIncompleteTrips===0;
    summary.costPerOutboundCarVnd=units?Math.round(cost/units):null;
    if(costDiagnostic)summary.costSearch=costDiagnostic;
    return summary;
  }
  // Whole-order closure: never reserve a partially allocated original order.
  // Dropping a mixed trip may make another order incomplete; iterate until stable.
  function handoff_(plan,orders){
    var wanted=Object.create(null);orders.forEach(function(o){wanted[o.orderId]=o.qtyCars;});
    var trips=plan.trips.slice(),changed=true;
    while(changed){
      var qty=Object.create(null);trips.forEach(function(t){t.stops.forEach(function(st){qty[st.orderId]=(qty[st.orderId]||0)+Number(st.qtyCars);});});
      var next=trips.filter(function(t){return t.stops.every(function(st){return wanted[st.orderId]===qty[st.orderId];});});
      changed=next.length!==trips.length;trips=next;
    }
    var ids=Array.from(new Set(trips.reduce(function(a,t){return a.concat(t.orderIds);},[]))).sort();
    var cars=trips.reduce(function(a,t){return a+t.carCount;},0),slots=trips.reduce(function(a,t){return a+Number(t.slots);},0);
    var cost=trips.reduce(function(a,t){return a+t.costVnd;},0),own=trips.filter(function(t){return t.mode!=='3PL';});
    var pending=orders.filter(function(o){return ids.indexOf(o.orderId)<0;}).map(function(o){return {id:o.orderId,qtyCars:o.qtyCars,reason:'Chưa chuyển: cần hoàn thành số lượng đã chọn hoặc tổ hợp chuyến liên quan'};});
    var summary={scenario:plan.scenario,ordersTotal:ids.length,ordersServed:ids.length,partialOrders:0,carsTotal:cars,carsServed:cars,trips:trips.length,
      ownTrips:own.length,thirdPartyTrips:trips.length-own.length,driversUsed:own.length,costVnd:Math.round(cost),fillPercent:slots?rnd_(100*cars/slots):0,
      distanceKm:rnd_(trips.reduce(function(a,t){return a+Number(t.distanceKm||0);},0)),distanceKnownTrips:trips.filter(function(t){return t.distanceKm!=null;}).length,
      emptyKm:rnd_(own.reduce(function(a,t){return a+Number(t.emptyKm||0);},0)),backhaulCount:trips.filter(function(t){return !!t.backhaul;}).length,
      unservedCars:0,unservedCount:0,servicePercent:cars?100:0,pendingM3Count:trips.length,estimatedRoad:true,
      deferredCars:pending.reduce(function(a,o){return a+o.qtyCars;},0),deferredOrders:pending.length};
    summary.returnKpi=returnKpiV49_(trips);
    summary.costBreakdown=summarizeCosts_(trips);
    summary.costPerOutboundCarVnd=cars?Math.round(cost/cars):null;
    return {ids:ids,trips:trips,summary:summary,pending:pending};
  }
  function resourceNeighbors_(data,date,anchor,tasks,orders){
    var byTask=by_(tasks,'requestId'),result=[],attempts=0,small=orders.reduce(function(a,o){return a+Number(o.qtyCars);},0)<=12,limit=small?96:48,base=anchor.trips;
    var items=base.map(function(t,i){return {t:t,i:i};}).filter(function(x){return x.t.mode==='OWN'||x.t.mode==='OWN_LONGHAUL_TENTATIVE';});
    items.sort(function(a,b){return b.t.costVnd-a.t.costVnd||a.i-b.i;});
    items.forEach(function(e){
      if(attempts>=limit)return;
      var t=e.t,i=e.i,list=(t.requestIds||[]).map(function(id){return byTask[id];});
      if(!list.length||list.some(function(x){return !x;}))return;
      var uv=Object.assign({},data.usedVehicles),ud=Object.assign({},data.usedDrivers),ur=Object.assign({},data.usedReturns);
      base.forEach(function(x,j){if(i===j)return;if(x.vehicleId)uv[x.vehicleId]=true;if(x.driverId)ud[x.driverId]=true;if(x.backhaul)ur[x.backhaul.returnId]=true;});
      var pairs=[];
      data.vehicles.forEach(function(v){if(uv[String(v.vehicle_id)]||String(v.status)!=='READY'||String(v.base_id)!==t.originId||!buildLoad_(data,String(v.type_id),list))return;
        var ty=data.typeById[String(v.type_id)];if(!ty)return;
        data.drivers.forEach(function(d){var did=String(d.driver_id),sh=data.shiftsByDriver[did]||[];
          if(ud[did]||String(d.base_id)!==t.originId||!sh.length||String(d.licensed_types||'').split(',').map(function(z){return z.trim();}).indexOf(String(v.type_id))<0)return;
          pairs.push({v:v,d:d,c:Number(ty.fixed_vnd)+Number(ty.run_vnd_km)*Number(t.distanceKm)+Number(ty.handling_vnd_car)*t.carCount,start:sh[0].start,drive:Number(d.max_drive_min_day)});
        });});
      var cheap=pairs.slice().sort(function(a,b){return a.c-b.c||a.start-b.start||b.drive-a.drive;}),fast=pairs.slice().sort(function(a,b){return a.start-b.start||b.drive-a.drive||a.c-b.c;});
      var seen={},queue=[],per=Math.min(small?24:8,Math.max(2,Math.floor(limit/Math.max(1,items.length))));
      // Cover distinct types first; avoid exhausting the budget on interchangeable drivers of one vehicle.
      if(small){var tc={},tf={};[cheap,fast].forEach(function(arr,ix){var covered=ix?tf:tc;arr.forEach(function(x){var typ=String(x.v.type_id),key=x.v.vehicle_id+'|'+x.d.driver_id;if(covered[typ]||queue.length>=per)return;covered[typ]=true;if(!seen[key]){seen[key]=true;queue.push(x);}});});}
      for(var k=0;k<pairs.length&&queue.length<per;k++){[cheap[k],fast[k]].forEach(function(x){if(!x||queue.length>=per)return;var key=x.v.vehicle_id+'|'+x.d.driver_id;if(!seen[key]){seen[key]=true;queue.push(x);}});}
      var bestC=null,bestT=null,bestE=null,resourceTrips=Object.create(null);
      queue.forEach(function(x){if(attempts>=limit)return;attempts++;
        ['COST','SERVICE'].forEach(function(goal){var ns=[];
          if(t.mode==='OWN_LONGHAUL_TENTATIVE'){var r=longHaul_(data,list[0],x.v,x.d,list,date,goal,null,ur,t.backhaul?String(t.backhaul.returnId):'');if(r)(r.variants||[r]).forEach(function(z){ns.push(z.trip);});}
          else (data.shiftsByDriver[String(x.d.driver_id)]||[]).forEach(function(sh){var n=route_(list,x.v,x.d,sh,data,goal,date,ur);if(n){n.mode='OWN';n.verification='REQUIRES_M3_ROUTE_CHECK';ns.push(n);}});
          ns.forEach(function(n){if(n.carCount!==t.carCount||!sameCoveredRequests_({trips:[t]},{trips:[n]}))return;
            n.tripId=t.tripId;var nc=n.costVnd,nt=deliveryFinish_(n);
            if(small){var rk=JSON.stringify([n.vehicleId,n.driverId,n.departureMin,n.costVnd,n.emptyKm,(n.stops||[]).map(function(st){return [st.requestId,st.arrivalMin,st.estimatedArrivalMin];}),n.backhaul&&n.backhaul.returnId]);resourceTrips[rk]=n;}
            // Equal cost/ETA does not imply interchangeable resources in a whole-plan combination.
            if(nc===t.costVnd&&nt===deliveryFinish_(t)&&n.emptyKm===t.emptyKm)return;
            if(VA_emptyTripV51_(n)!==null&&(!bestE||n.emptyKm<bestE.emptyKm||n.emptyKm===bestE.emptyKm&&nc<bestE.costVnd))bestE=n;
            if(!bestC||nc<bestC.costVnd||nc===bestC.costVnd&&nt<deliveryFinish_(bestC))bestC=n;
            if(nt!==null&&(!bestT||nt<deliveryFinish_(bestT)||nt===deliveryFinish_(bestT)&&nc<bestT.costVnd))bestT=n;
          });});});
      var selected=[bestC,bestT,bestE].concat(small?Object.keys(resourceTrips).map(function(k){return resourceTrips[k];}):[]),added={};
      selected.forEach(function(n){if(!n)return;var k=JSON.stringify([n.vehicleId,n.driverId,n.departureMin,n.costVnd,n.emptyKm,n.stops.map(function(st){return [st.requestId,st.arrivalMin,st.estimatedArrivalMin];})]);if(added[k])return;added[k]=true;var tt=base.slice();tt[i]=n;result.push({scenario:'RESOURCE_REASSIGNMENT',trips:tt,unserved:anchor.unserved.slice(),summary:summary_(tt,orders,anchor.unserved,'RESOURCE_REASSIGNMENT',null)});});
    });return {plans:result,attempts:attempts};
  }
  // V28: actual feasible multi-day departure search, using the original cost and roster model.
  // For a single fully covered direct order, equivalent truck/driver profiles may be
  // collapsed because no other trip competes for those resources. Otherwise keep the
  // anchor assignment and test its departure neighborhood only. No invented prices/ETA.
  function multiDayNeighbors_(data,date,anchor,orders){
    var stats={stepMin:15,attempts:0,feasible:0,profiles:0,distinctPoints:0,paretoPoints:0,limited:false,scope:'ANCHOR_TRIPS',maxAttempts:12000};
    var result=[], points=Object.create(null), base=anchor.trips;
    function profileCommit_(v,d){return data.committed.map(function(p){return [p.date,p.trips.filter(function(t){return t.vehicleId===v||t.driverId===d;}).map(function(t){return [t.mode,t.departureMin,t.endMin,t.estimatedReturnMin,t.leadDays];})];}).filter(function(x){return x[1].length;});}
    base.forEach(function(t,i){
      if(t.mode!=='OWN_LONGHAUL_TENTATIVE')return;
      var list=t.stops.map(function(st){var o=orders.find(function(x){return x.orderId===st.orderId;});return o&&Object.assign({},o,{qtyCars:st.qtyCars,requestId:st.requestId});});
      if(!list.length||list.some(function(x){return !x;}))return;
      var seed=list[0],single=base.length===1&&orders.length===1&&anchor.summary.unservedCars===0&&!t.backhaul,profiles=Object.create(null),pairs=[];
      if(single)stats.scope='ALL_EQUIVALENT_RESOURCE_PROFILES_SINGLE_DIRECT_ORDER';
      data.vehicles.forEach(function(v){var vid=String(v.vehicle_id),type=String(v.type_id);
        if(!single&&vid!==t.vehicleId)return;
        if(data.usedVehicles[vid]||String(v.status)!=='READY'||String(v.base_id)!==t.originId||!buildLoad_(data,type,list))return;
        data.drivers.forEach(function(dr){var did=String(dr.driver_id),sh=data.shiftsByDriver[did]||[];
          if(!single&&did!==t.driverId)return;
          if(data.usedDrivers[did]||String(dr.base_id)!==t.originId||!sh.length||String(dr.licensed_types||'').split(',').map(function(z){return z.trim();}).indexOf(type)<0)return;
          var key=single?JSON.stringify([type,dr.max_drive_min_day,dr.max_continuous_min,dr.break_min,sh,data.multiShiftsByDriver[did]||[],data.maintenanceByVehicle[vid]||[],data.multiMaintenanceByVehicle[vid]||[],profileCommit_(vid,did)]):vid+'|'+did;
          if(profiles[key])return;profiles[key]=true;pairs.push({v:v,d:dr,sh:sh});
        });
      });
      stats.profiles+=pairs.length;
      var home=node_(data,t.originId), tripPoints=Object.create(null);
      // Exact minute grid for small single-order cases if it fits the same hard budget.
      // General multi-trip cases stay at 15-minute resolution.
      if(single){var minuteCount=pairs.reduce(function(sum,pair){return sum+pair.sh.reduce(function(n,sh){var a=Math.ceil(Math.max(sh.start,Number(home.open_min),Math.max.apply(null,list.map(function(o){return Number(o.ready);}))));var b=Math.min(sh.end,Number(home.close_min));return n+(Number.isFinite(a)&&Number.isFinite(b)?Math.max(0,Math.ceil(b-a)):0);},0);},0);if(minuteCount<=stats.maxAttempts)stats.stepMin=1;}
      pairs.forEach(function(pair){pair.sh.forEach(function(sh){
        var start=Math.ceil(Math.max(sh.start,Number(home.open_min),Math.max.apply(null,list.map(function(o){return Number(o.ready);}))));
        var end=Math.min(sh.end,Number(home.close_min));
        if(!Number.isFinite(start)||!Number.isFinite(end))return;
        for(var dep=start;dep<end;dep+=stats.stepMin){
          if(stats.attempts>=stats.maxAttempts){stats.limited=true;break;}
          stats.attempts++;
          var reserved=Object.assign({},data.usedReturns);base.forEach(function(x,j){if(j!==i&&x.backhaul)reserved[x.backhaul.returnId]=true;});
          var r=longHaul_(data,seed,pair.v,pair.d,list,date,'COST',dep,reserved,t.backhaul?String(t.backhaul.returnId):'');
          if(!r||!sameCoveredRequests_({trips:[t]},{trips:[r.trip]}))continue;
          stats.feasible++;var n=r.trip,eta=deliveryFinish_(n);if(eta===null)continue;
          var key=n.costVnd+'|'+eta+'|'+n.emptyKm;
          if(!tripPoints[key])tripPoints[key]=n;
          points[i+'|'+key]=true;
        }
      });});
      // A dominated replacement on identical other trips cannot improve either objective.
      // Sort then retain strictly decreasing ETA, avoiding quadratic full-pool growth.
      var tp=Object.keys(tripPoints).map(function(k){return tripPoints[k];}),use=tp.every(function(t){return VA_emptyTripV51_(t)!==null;});
      VA_objectiveFrontV51_(tp,function(t){return [t.costVnd,deliveryFinish_(t),VA_emptyTripV51_(t)];},use).forEach(function(n){
        stats.paretoPoints++;
        var tt=base.slice();tt[i]=Object.assign({},n,{tripId:t.tripId});
        result.push({scenario:'MULTI_DAY_SCHEDULE_NEIGHBOR',trips:tt,unserved:anchor.unserved.slice(),summary:summary_(tt,orders,anchor.unserved,'MULTI_DAY_SCHEDULE_NEIGHBOR',null)});
      });
    });
    stats.distinctPoints=Object.keys(points).length;
    return {plans:result,stats:stats};
  }
  // Restricted route-pool recombination. Every candidate is a previously evaluated trip.
  // Exact quantity equalities, one vehicle/driver per current plan, no duplicate split IDs,
  // exact return scope, quote quota. Deterministic node budget; not global VRP optimization.
  // V32: restricted set-partitioning MILP. Each column is an already checked trip.
  // A solver certificate covers ONLY these columns, never the entire routing problem.
  function nativePoolV32_(candidates,target,expectedReturns,stats,recommendOnly){
    var out=[],diag={method:'RESTRICTED_MILP_EPSILON',calls:[],limited:false};
    stats.native=diag;
    if(typeof LinearOptimizationService==='undefined'){diag.status='UNAVAILABLE';return out;}
    var cs=candidates.filter(function(c){return c.time!==null&&Number.isSafeInteger(c.time)&&c.time>=0&&Number.isSafeInteger(c.c)&&c.c>=0;});
    if(!cs.length){diag.status='NO_TIMED_COLUMNS';return out;}
    var start=Date.now(),names=cs.map(function(c,i){return 'x'+i;}),rows=[];
    function row(lo,hi,coef){var ix=[],v=[];cs.forEach(function(c,i){var z=coef(c);if(z){ix.push(names[i]);v.push(z);}});if(!ix.length){if(lo>0)throw new Error('Thiếu cột đáp ứng ràng buộc');return;}rows.push([lo,hi,ix,v]);}
    function unique(f){return Array.from(new Set(cs.map(f).filter(Boolean)));}
    try{
      Object.keys(target).forEach(function(k){row(target[k],target[k],function(c){return c.qty[k]||0;});});
      ['v','d','rid'].forEach(function(f){unique(function(c){return c[f];}).forEach(function(k){var lo=f==='rid'&&Object.prototype.hasOwnProperty.call(expectedReturns,k)?1:0;row(lo,1,function(c){return c[f]===k?1:0;});});});
      Object.keys(expectedReturns).forEach(function(k){if(!cs.some(function(c){return c.rid===k;}))throw new Error('Thiếu chuyến thu hồi cố định');});
      Array.from(new Set(cs.reduce(function(a,c){return a.concat(c.parts);},[]))).forEach(function(k){row(0,1,function(c){return c.parts.indexOf(k)>=0?1:0;});});
      unique(function(c){return c.q;}).forEach(function(k){var cap=Math.min.apply(null,cs.filter(function(c){return c.q===k;}).map(function(c){return c.quota;}));row(0,cap,function(c){return c.q===k?1:0;});});
      // A returned solution is independently checked against every model row.
      function solve(goal,maxT,maxC,maxE){
        if(maxE!=null&&!cs.every(function(c){return c.empty!=null&&Number.isFinite(c.empty);}))return null;
        if(Date.now()-start>20000){diag.limited=true;return null;}
        var engine=LinearOptimizationService.createEngine(), extra=rows.slice();
        cs.forEach(function(c,i){engine.addVariable(names[i],0,1,LinearOptimizationService.VariableType.INTEGER);engine.setObjectiveCoefficient(names[i],goal==='EMPTY'?Math.round(c.empty*1000):c.c);});
        if(maxT!==null)extra.push([0,0,names,cs.map(function(c){return c.time>maxT?1:0;})]);
        if(maxC!==null)extra.push([0,maxC,names,cs.map(function(c){return c.c;})]);
        if(maxE!=null)extra.push([0,maxE,names,cs.map(function(c){return Math.round(c.empty*1000);})]);
        engine.addConstraints(extra.map(function(r){return r[0];}),extra.map(function(r){return r[1];}),extra.map(function(r){return r[2];}),extra.map(function(r){return r[3];}));
        engine.setMinimization();var sol=engine.solve(3),status=String(sol.getStatus());
        diag.calls.push({goal:goal,maxTime:maxT,maxCost:maxC,maxEmptyMilliKm:maxE==null?null:maxE,status:status});
        // Do not adopt time-limited incumbents: preview/reconfirmation must be stable and status honest.
        if(status!=='OPTIMAL'||!sol.isValid()){if(status!=='INFEASIBLE')diag.limited=true;return null;}
        var values=Object.create(null),picked=[];
        names.forEach(function(k,i){var x=Number(sol.getVariableValue(k));if(!Number.isFinite(x)||Math.abs(x-Math.round(x))>1e-6||x<-1e-6||x>1+1e-6)throw new Error('MILP trả biến không nhị phân');values[k]=Math.round(x);if(values[k])picked.push(cs[i]);});
        extra.forEach(function(r){var v=r[2].reduce(function(a,k,i){return a+values[k]*r[3][i];},0);if(v<r[0]||v>r[1])throw new Error('MILP không đạt ràng buộc');});
        var result={c:picked.reduce(function(a,c){return a+c.c;},0),time:picked.reduce(function(a,c){return Math.max(a,c.time);},0),emptyMilliKm:picked.every(function(c){return c.empty!=null;})?picked.reduce(function(a,c){return a+Math.round(c.empty*1000);},0):null,searchGoal:'MILP_'+goal,trips:picked.map(function(c){return c.t;})};
        out.push(result);return result;
      }
      // Threshold feasibility is monotone in the maximum completion clock.
      // Search attained clocks; each subproblem minimizes real cost with a hard max-time bound.
      function solveTime(maxT,maxC){
        var clocks=Array.from(new Set(cs.map(function(c){return c.time;}))).filter(function(t){return maxT===null||t<=maxT;}).sort(function(a,b){return a-b;});
        var l=0,h=clocks.length-1,best=null;
        while(l<=h&&Date.now()-start<14000){var mid=Math.floor((l+h)/2),z=solve('COST',clocks[mid],maxC);if(z){best=z;h=mid-1;}else{var last=diag.calls[diag.calls.length-1];if(!last||last.status!=='INFEASIBLE'){diag.limited=true;break;}l=mid+1;}}
        if(l<=h)diag.limited=true;return best;
      }
      // Lexicographic endpoints: secondary objective removes weakly efficient ties.
      if(recommendOnly){
        var base=solve('COST',null,null),tie=base?solveTime(null,base.c):null;
        diag.status=base&&tie?'RESTRICTED_COST_COMPLETE':'PARTIAL_OR_TIMEOUT';return out;
      }
      var cheap=solve('COST',null,null),fast=solveTime(null,null),ct=null,fc=null;
      var leastEmpty=null; if(cs.every(function(c){return c.empty!==null&&c.empty!==undefined;})){leastEmpty=solve('EMPTY',null,null);diag.emptyEndpoint=!!leastEmpty;}
      if(cheap){ct=solveTime(null,cheap.c);if(ct)cheap=ct;}
      if(fast){fc=solve('COST',fast.time,null);if(fc)fast=fc;}
      // Bounded two-dimensional epsilon samples, using attained endpoint values, not business thresholds.
      diag.emptyEpsilonSteps=0;
      if(leastEmpty&&cheap&&fast){
        var low=leastEmpty.emptyMilliKm, high=Math.max(cheap.emptyMilliKm,fast.emptyMilliKm);
        var times=Array.from(new Set([null,Math.floor((cheap.time+fast.time)/2)]));
        var caps=Array.from(new Set([low,Math.floor((low+high)/2)]));
        caps.forEach(function(e){times.forEach(function(t){if(Date.now()-start<14000){solve('COST',t,null,e);diag.emptyEpsilonSteps++;}else diag.limited=true;});});
      }
      // Adaptive epsilon sweep on integer completion minutes. At each step, exclude the
      // previous ETA and minimize cost; then minimize ETA among equal-cost plans.
      // A complete sweep certifies the restricted frontier; bounded work is explicit.
      // No artificial SLA, cost multiplier or mandatory distinct outcome.
      diag.frontierComplete=false;diag.epsilonSteps=0;
      if(ct&&fc){
        var cursor=cheap.time;
        for(var k=0;k<4&&cursor>fast.time;k++){
          if(Date.now()-start>14000){diag.limited=true;break;}
          var limit=cursor-1,z=solve('COST',limit,null);
          if(!z){diag.limited=true;break;}
          var zz=solveTime(limit,z.c);
          if(!zz){diag.limited=true;break;}
          diag.epsilonSteps++;cursor=zz.time;
        }
        diag.frontierComplete=cursor===fast.time;
        if(!diag.frontierComplete)diag.limited=true;
      }else diag.limited=true;
      diag.costTimeFrontierComplete=diag.frontierComplete;
      if(diag.emptyEndpoint)diag.frontierComplete=false; // 2D sweep cannot certify a 3D frontier
      diag.status=diag.limited?'PARTIAL_OR_TIMEOUT':'RESTRICTED_SOLVES_COMPLETE';
    }catch(e){diag.status='FALLBACK';diag.error=String(e.message||e).slice(0,240);}
    return out;
  }
  function recombine_(data, pool, anchor, orders, full, maxNodes, useNative){
    var target=Object.create(null), expectedReturns=Object.create(null), original=by_(orders,'orderId');
    if(full)orders.forEach(function(o){target[o.orderId]=Number(o.qtyCars);});
    else anchor.trips.forEach(function(t){t.stops.forEach(function(s){var id=String(s.orderId);target[id]=(target[id]||0)+Number(s.qtyCars);});});
    anchor.trips.forEach(function(t){if(t.backhaul)expectedReturns[String(t.backhaul.returnId)]=Number(t.backhaul.qtyCars);});
    var ids=Object.keys(target).sort(), candidates=[], seen=Object.create(null), truncated=false, nodes=0, feasible=0, frontier=[], unknown=null, done=Object.create(null);
    var stats={nodes:0,candidates:0,feasible:0,limited:false,fullScope:!!full,objectiveSearch:{}};
    var diverseArchive=VA_M2_archiveV55_();
    if(!ids.length)return {plans:[],stats:stats};
    var quotes=by_(data.carrier_quotes||[],'quote_id');
    [anchor,{trips:data._quotePoolV29||[]}].concat(pool).forEach(function(p){(p.trips||[]).forEach(function(t){
      if(!t||!Array.isArray(t.stops)||!t.stops.length||!Number.isFinite(t.costVnd)||t.costVnd<0)return;
      var qty=Object.create(null), parts=[], valid=true, total=0;
      t.stops.forEach(function(s){var id=String(s.orderId),part=String(s.requestId||''),n=Number(s.qtyCars);if(!target[id]||!original[id]||!part||parts.indexOf(part)>=0||!Number.isSafeInteger(n)||n<=0){valid=false;return;}qty[id]=(qty[id]||0)+n;total+=n;parts.push(part);});
      if(!valid||total!==t.carCount||Object.keys(qty).some(function(id){return qty[id]>target[id]||original[id].allowSplit===false&&qty[id]!==Number(original[id].qtyCars);}))return;
      var rid=t.backhaul?String(t.backhaul.returnId):'',rv=t.backhaul?Number(t.backhaul.qtyCars):0;
      if(rid&&(!Object.prototype.hasOwnProperty.call(expectedReturns,rid)||expectedReturns[rid]!==rv))return;
      var v=String(t.vehicleId||''),d=String(t.driverId||''),q=String(t.quoteId||''),quota=0;
      if(t.mode==='3PL'){
        var rec=quotes[q];if(!q||!rec)return;quota=quoteLeft_(data,rec,data.usedQuotes||{});if(!Number.isFinite(quota)||quota<1)return;
      }else if(!v||!d||(data.usedVehicles||{})[v]||(data.usedDrivers||{})[d])return;
      if(rid&&(data.usedReturns||{})[rid])return;
      var time=deliveryFinish_(t);
      var key=JSON.stringify([t.mode,v,d,q,t.departureMin,t.estimatedReturnMin,t.endMin,t.costVnd,t.emptyKm,t.stops.map(function(s){return [s.orderId,s.requestId,s.id,s.qtyCars,s.arrivalMin,s.estimatedArrivalMin];}),rid,rv]);
      if(seen[key])return;seen[key]=true;
      if(candidates.length>=2400){truncated=true;return;}
      candidates.push({i:candidates.length,t:t,qty:qty,ids:Object.keys(qty),parts:parts,v:v,d:d,q:q?quotePool_(data,quotes[q]):"",quota:quota,rid:rid,c:t.costVnd,time:time,empty:VA_emptyTripV51_(t),cars:total,preferred:p===anchor});
    });});
    stats.generatedColumns=candidates.length;
    if(candidates.length>240){
      // Reserve all anchor columns, then interleave rankings per demand and resource.
      var chosenColumns=[],pickedColumns=new Set(),queues=[];
      function keepColumn(c){if(chosenColumns.length<240&&!pickedColumns.has(c.i)){pickedColumns.add(c.i);chosenColumns.push(c);}}
      candidates.filter(function(c){return c.preferred;}).forEach(keepColumn);
      ids.forEach(function(id){var group=candidates.filter(function(c){return c.qty[id]>0;});
        Array.from(new Set(group.map(function(c){return c.qty[id];}))).sort(function(a,b){return a-b;}).forEach(function(q){var stratum=group.filter(function(c){return c.qty[id]===q;});
          queues.push(stratum.slice().sort(function(a,b){return a.c-b.c||a.i-b.i;}));
          queues.push(stratum.slice().sort(function(a,b){return (a.time===null?Infinity:a.time)-(b.time===null?Infinity:b.time)||a.c-b.c||a.i-b.i;}));
        });
        queues.push(group.slice().sort(function(a,b){return a.c/a.cars-b.c/b.cars||a.i-b.i;}));
        queues.push(group.slice().sort(function(a,b){return (a.time===null?Infinity:a.time)-(b.time===null?Infinity:b.time)||a.c/a.cars-b.c/b.cars||a.i-b.i;}));
        queues.push(group.filter(function(c){return c.empty!==null;}).sort(function(a,b){return a.empty/a.cars-b.empty/b.cars||a.c/a.cars-b.c/b.cars||a.i-b.i;}));
        var resources=new Set();queues.push(group.filter(function(c){var k=[c.v,c.d,c.q,c.rid].join('|');if(resources.has(k))return false;resources.add(k);return true;}));
      });
      for(var ix=0;chosenColumns.length<240&&queues.some(function(q){return ix<q.length;});ix++)queues.forEach(function(q){if(q[ix])keepColumn(q[ix]);});
      candidates=chosenColumns;truncated=true;
    }
    stats.candidates=candidates.length;
    var useEmpty=candidates.every(function(c){return c.empty!==null;});stats.emptyObjective=useEmpty;
    var byOrder=Object.create(null);ids.forEach(function(id){byOrder[id]=candidates.filter(function(c){return c.qty[id]>0;});});
    if(ids.some(function(id){return !byOrder[id].length;})){stats.limited=truncated;return {plans:[],stats:stats};}
    var rem=Object.assign(Object.create(null),target),usedV=Object.create(null),usedD=Object.create(null),usedQ=Object.create(null),usedR=Object.create(null),usedP=Object.create(null),chosen=[];
    function available(c){return (!c.v||!usedV[c.v])&&(!c.d||!usedD[c.d])&&(!c.q||(usedQ[c.q]||0)<c.quota)&&(!c.rid||!usedR[c.rid])&&c.parts.every(function(k){return !usedP[k];})&&c.ids.every(function(k){return c.qty[k]<=rem[k];});}
    function mark(c,delta){c.ids.forEach(function(k){rem[k]-=delta*c.qty[k];});c.parts.forEach(function(k){usedP[k]=delta===1;});if(c.v)usedV[c.v]=delta===1;if(c.d)usedD[c.d]=delta===1;if(c.q)usedQ[c.q]=(usedQ[c.q]||0)+delta;if(c.rid)usedR[c.rid]=delta===1;}
    function record(cost,time,goal){
      if(Object.keys(expectedReturns).some(function(k){return !usedR[k];}))return;
      var key=chosen.map(function(x){return x.i;}).sort(function(a,b){return a-b;}).join(',');if(done[key])return;done[key]=true;feasible++;
      var p={c:cost,time:time,empty:useEmpty?chosen.reduce(function(a,c){return a+c.empty;},0):null,searchGoal:goal,trips:chosen.map(function(x){return x.t;})};
      if(time===null){if(!unknown||cost<unknown.c)unknown=p;return;}
      diverseArchive.add(p);
      if(frontier.some(function(x){return VA_compareV51_([x.c,x.time,x.empty],[p.c,p.time,p.empty],useEmpty);}))return;
      frontier=frontier.filter(function(x){return !VA_compareV51_([p.c,p.time,p.empty],[x.c,x.time,x.empty],useEmpty);});frontier.push(p);
    }
    // Choose the most constrained remaining original order; branch on a feasible trip containing it.
    // Distinct bounded traversals for cost, delivery time and balance, plus the original anchor traversal.
    // For branch ordering only, use the existing Tchebycheff score on trip cost/car and ETA/car.
    // The final score still uses the whole-plan Pareto bounds; no new cost formula or surcharge.
    var known=candidates.filter(function(c){return c.time!==null;});
    var cc=known.map(function(c){return c.c/c.cars;}), tt=known.map(function(c){return c.time;});
    var bc0=cc.length?Math.min.apply(null,cc):0,bc1=cc.length?Math.max.apply(null,cc):0;
    var bt0=tt.length?Math.min.apply(null,tt):0,bt1=tt.length?Math.max.apply(null,tt):0;
    function branchBalance(c){return c.time===null?Infinity:balanceScore_(c.c/c.cars,c.time,bc0,bc1,bt0,bt1);}
    var visited=Object.create(null),duplicateStates=0;
    function dfs(cost,time,goal,cap){
      if(nodes>=cap){truncated=true;return;}
      var stateKey=chosen.map(function(x){return x.i;}).sort(function(a,b){return a-b;}).join(',');
      if(visited[stateKey]){duplicateStates++;return;}visited[stateKey]=true;nodes++;
      var best=null;
      for(var j=0;j<ids.length;j++){var id=ids[j];if(rem[id]<=0)continue;var list=byOrder[id].filter(available);if(!list.length)return;if(!best||list.length<best.length)best=list;}
      if(!best){record(cost,time,goal);return;}
      best.sort(function(a,b){var ca=a.c/a.cars,cb=b.c/b.cars,ta=a.time===null?Infinity:a.time,tb=b.time===null?Infinity:b.time;return (goal==='ANCHOR'?(Number(b.preferred)-Number(a.preferred)||ca-cb||ta-tb):goal==='TIME'?(ta-tb||ca-cb):goal==='EMPTY'&&useEmpty?(a.empty/a.cars-b.empty/b.cars||ca-cb||ta-tb):goal==='BALANCED'?(branchBalance(a)-branchBalance(b)||ca-cb||ta-tb):(ca-cb||ta-tb))||b.cars-a.cars||a.i-b.i;});
      for(var k=0;k<best.length&&nodes<cap;k++){var c=best[k];mark(c,1);chosen.push(c);dfs(cost+c.c,time===null||c.time===null?null:Math.max(time,c.time),goal,cap);chosen.pop();mark(c,-1);}
      if(nodes>=cap)truncated=true;
    }
    var cap=maxNodes||12000, per=Math.floor(cap*0.8/(useEmpty?5:4));
    // Retain the original budget for the three existing traversals and add a separate bounded balance traversal.
    // Per-run budget is independent: an early-finishing traversal cannot change the next objective's allocation.
    ['ANCHOR','COST','TIME','BALANCED'].concat(useEmpty?['EMPTY']:[]).forEach(function(goal){
      var n0=nodes,f0=feasible;visited=Object.create(null);dfs(0,0,goal,n0+per);
      stats.objectiveSearch[goal]={nodes:nodes-n0,newFeasible:feasible-f0,limit:per,limited:nodes-n0>=per};
    });
    // Adaptive restricted-column large-neighborhood search: destroy 1-3 trips,
    // fix retained resources, repair by the existing constrained search. Deterministic
    // rewards for newly discovered frontier points; no random preview/save drift.
    var ops=[{name:'COST',weight:1},{name:'TIME',weight:1},{name:'BALANCED',weight:1}].concat(useEmpty?[{name:'EMPTY',weight:1}]:[]);
    stats.adaptiveRepair={attempts:0,newPoints:0,operators:{}};
    var colByTrip=new Map(candidates.map(function(c){return [c.t,c];}));
    for(var it=0;it<8&&nodes<cap&&frontier.length;it++){
      var op=ops.slice().sort(function(a,b){return b.weight/(1+(b.uses||0))-a.weight/(1+(a.uses||0))||a.name.localeCompare(b.name);})[0];op.uses=(op.uses||0)+1;
      var vec=function(x){return [x.c,x.time,x.empty];},base=VA_objectivePickV51_(frontier,vec,op.name,0.5,useEmpty).row;
      var cols=base.trips.map(function(t){return colByTrip.get(t);});if(cols.some(function(c){return !c;})||!cols.length)continue;
      var sorted=cols.slice().sort(function(a,b){return op.name==='TIME'?b.time-a.time||a.i-b.i:op.name==='EMPTY'?b.empty-a.empty||a.i-b.i:b.c/b.cars-a.c/a.cars||a.i-b.i;});
      var count=Math.min(cols.length,1+it%3),drop=new Set(Array.from({length:count},function(_,k){return sorted[(k+Math.floor(it/3))%sorted.length];}));
      var retained=cols.filter(function(c){return !drop.has(c);});retained.forEach(function(c){mark(c,1);chosen.push(c);});
      var prior=new Set(frontier.map(function(x){return x.trips.map(function(t){return colByTrip.get(t).i;}).sort(function(a,b){return a-b;}).join(',');}));
      visited=Object.create(null);var localCap=Math.min(cap,nodes+Math.max(1,Math.floor((cap-nodes)/(8-it))));
      dfs(retained.reduce(function(a,c){return a+c.c;},0),retained.reduce(function(a,c){return Math.max(a,c.time);},0),op.name,localCap);
      var gained=frontier.filter(function(x){return !prior.has(x.trips.map(function(t){return colByTrip.get(t).i;}).sort(function(a,b){return a-b;}).join(','));}).length;
      retained.slice().reverse().forEach(function(c){chosen.pop();mark(c,-1);});op.weight+=gained;stats.adaptiveRepair.attempts++;stats.adaptiveRepair.newPoints+=gained;
    }
    ops.forEach(function(o){stats.adaptiveRepair.operators[o.name]={uses:o.uses||0,reward:o.weight-1};});
    if(useNative){nativePoolV32_(candidates,target,expectedReturns,stats,useNative==='RECOMMEND').forEach(function(p){
      p.empty=useEmpty?VA_emptySumV51_(p.trips):null;
      diverseArchive.add(p);
      if(frontier.some(function(x){return VA_compareV51_([x.c,x.time,x.empty],[p.c,p.time,p.empty],useEmpty);}))return;
      frontier=frontier.filter(function(x){return !VA_compareV51_([p.c,p.time,p.empty],[x.c,x.time,x.empty],useEmpty);});frontier.push(p);
    });}
    function materialize(p){var trips=p.trips.map(function(t,i){return Object.assign({},t,{tripId:'M2-POOL-'+String(i+1).padStart(3,'0')});});var unserved=full?[]:anchor.unserved.slice();return {scenario:'ROUTE_POOL_'+p.searchGoal,trips:trips,unserved:unserved,summary:summary_(trips,orders,unserved,'ROUTE_POOL_'+p.searchGoal,null)};}
    var results=frontier.concat(unknown?[unknown]:[]).map(materialize);
    var alternatives=diverseArchive.rows().filter(function(p){return frontier.indexOf(p)<0;}).map(materialize);stats.diverseArchive=diverseArchive.stats();stats.diverseArchive.retained=alternatives.length;
    stats.nodes=nodes;stats.feasible=feasible;stats.limited=truncated;stats.duplicateStatesSkipped=duplicateStates;return {plans:results,alternatives:alternatives,stats:stats};
  }
  // V31: small same-origin, same-day own-fleet split-delivery route enumeration.
  // This augments (never replaces) V30. Enumerate integer quantities, not just fixed split caps.
  // Equivalent resources are grouped by the attributes consumed by route_ and restored to unique IDs.
  // No new costs, no synthetic times, no change to the common outbound/return scope.
  // V54: independent integer-load columns for a fully served divisible direct long-haul order.
  // No changes to charges, travel time, reservations or return scope. Bound the calls.
  function directLongColumns_(data,date,anchor,orders){
    var stats={scope:'DIRECT_LONGHAUL_INTEGER_LOADS',attempts:0,columns:0,limited:false,skipped:null,loads:[]},out=[];
    function skip(reason){stats.skipped=reason;return {trips:out,stats:stats};}
    if(orders.length!==1||anchor.summary.unservedCars!==0||anchor.trips.some(function(t){return t.backhaul;})||!anchor.trips.some(function(t){return t.mode==='OWN_LONGHAUL_TENTATIVE';}))return skip('SCOPE');
    var o=orders[0],total=Number(o.qtyCars);
    if(o.allowSplit===false||!Number.isSafeInteger(total)||total<2||total>24)return skip('SIZE_OR_SPLIT');
    var reserved=Object.assign({},data.usedReturns),pairs=[],limit=192;
    data.vehicles.forEach(function(v){
      var vid=String(v.vehicle_id),type=String(v.type_id),ty=data.typeById[type];
      if(!ty||data.usedVehicles[vid]||String(v.status)!=='READY'||String(v.base_id)!==o.origin_id||!compat_(data,type,o))return;
      var cap=Math.min(total,Number(ty.slots));if(!Number.isSafeInteger(cap)||cap<1)return;
      data.drivers.forEach(function(dr){var did=String(dr.driver_id),sh=data.multiShiftsByDriver[did]||[];
        if(data.usedDrivers[did]||String(dr.base_id)!==o.origin_id||!sh.length||String(dr.licensed_types||'').split(',').map(function(x){return x.trim();}).indexOf(type)<0)return;
        pairs.push({v:v,dr:dr,cap:cap,type:type,start:sh[0].start,drive:Number(dr.max_drive_min_day),cost:Number(ty.fixed_vnd)+Number(ty.run_vnd_km)*Number((arc_(data,o.origin_id,o.destination_id,date)||{}).km||0)*2});
      });
    });
    if(!pairs.length)return skip('NO_RESOURCES');
    var max=Math.max.apply(null,pairs.map(function(x){return x.cap;})),queues=[];
    // Round-robin quantity strata and distinct vehicle/driver choices; do not let the
    // cheapest vehicle with interchangeable drivers consume all column budget.
    for(var qty=1;qty<=max;qty++){
      var q=qty,valid=pairs.filter(function(x){return x.cap>=q&&buildLoad_(data,x.type,[Object.assign({},o,{qtyCars:q,requestId:o.orderId+'#V54TEST'})]);});
      var cheap=valid.slice().sort(function(a,b){return a.cost-b.cost||a.start-b.start||b.drive-a.drive;});
      var fast=valid.slice().sort(function(a,b){return a.start-b.start||b.drive-a.drive||a.cost-b.cost;});
      var seen=new Set(),queue=[],seenTypes=new Set(),seenVehicles=new Set(),seenDrivers=new Set();
      function add(x){if(!x)return;var k=x.v.vehicle_id+'|'+x.dr.driver_id;if(!seen.has(k)){seen.add(k);queue.push(x);}}
      [cheap,fast].forEach(function(arr){arr.forEach(function(x){if(!seenTypes.has(x.type)){seenTypes.add(x.type);add(x);}});});
      for(var i=0;i<valid.length;i++){[cheap[i],fast[i]].forEach(function(x){if(x&&(!seenVehicles.has(x.v.vehicle_id)||!seenDrivers.has(x.dr.driver_id))){seenVehicles.add(x.v.vehicle_id);seenDrivers.add(x.dr.driver_id);add(x);}});}
      for(var j=0;j<valid.length;j++){add(cheap[j]);add(fast[j]);}
      if(queue.length)queues.push({qty:q,pairs:queue});
    }
    var seenColumns=new Set();
    for(var ix=0;queues.some(function(q){return ix<q.pairs.length;})&&stats.attempts<limit;ix++){
      for(var qi=0;qi<queues.length&&stats.attempts<limit;qi++){
        var group=queues[qi],pair=group.pairs[ix];if(!pair)continue;
        var part=Object.assign({},o,{qtyCars:group.qty,requestId:o.orderId+'#V54_'+pair.v.vehicle_id+'_'+group.qty});
        ['COST','SERVICE'].forEach(function(goal){if(stats.attempts>=limit)return;stats.attempts++;
          var r=longHaul_(data,part,pair.v,pair.dr,[part],date,goal,null,reserved,'');if(!r)return;
          var t=r.trip,k=JSON.stringify([t.vehicleId,t.driverId,t.carCount,t.departureMin,t.costVnd,deliveryFinish_(t),t.emptyKm]);
          if(!seenColumns.has(k)){seenColumns.add(k);out.push(t);}
        });
      }
    }
    stats.columns=out.length;stats.loads=Array.from(new Set(out.map(function(t){return t.carCount;}))).sort(function(a,b){return a-b;});stats.limited=stats.attempts>=limit;
    return {trips:out,stats:stats};
  }
  function smallBatchSearch_(data,date,anchor,orders){
    var stats={scope:'SMALL_OWN_DAY',vectors:0,routeCalls:0,candidates:0,nodes:0,feasible:0,limited:false,skipped:null};
    var total=orders.reduce(function(a,o){return a+Number(o.qtyCars);},0);
    function skip(s){stats.skipped=s;return {plans:[],stats:stats};}
    if(!orders.length||orders.length>4||total>6||total<2||anchor.summary.unservedCars!==0)return skip('SIZE_OR_PARTIAL');
    if(anchor.trips.some(function(t){return !!t.backhaul;}))return skip('RETURN_SCOPE');
    var origin=orders[0].origin_id;
    if(orders.some(function(o){return o.origin_id!==origin||!Number.isSafeInteger(Number(o.qtyCars))||Number(o.qtyCars)<1;}))return skip('MULTI_ORIGIN');
    var home=node_(data,origin),reserved=Object.assign({},data.usedReturns);
    data.returns.forEach(function(r){reserved[String(r.return_id)]=true;}); // fixed no-return comparison scope
    var vg=[],dg=[];
    function group(rows,key,arr){var m=Object.create(null);rows.forEach(function(x){var k=key(x);if(!m[k]){m[k]=[];arr.push(m[k]);}m[k].push(x);});}
    group(data.vehicles.filter(function(v){return String(v.base_id)===origin&&String(v.status)==='READY'&&!data.usedVehicles[String(v.vehicle_id)];}),function(v){return JSON.stringify([v.type_id,data.maintenanceByVehicle[String(v.vehicle_id)]||[]]);},vg);
    group(data.drivers.filter(function(d){return String(d.base_id)===origin&&!data.usedDrivers[String(d.driver_id)]&&(data.shiftsByDriver[String(d.driver_id)]||[]).length;}),function(d){return JSON.stringify([d.licensed_types,d.max_drive_min_day,d.max_continuous_min,d.break_min,data.shiftsByDriver[String(d.driver_id)]]);},dg);
    if(!vg.length||!dg.length)return skip('NO_OWN_RESOURCES');
    var maxDrive=Math.max.apply(null,dg.map(function(g){return Number(g[0].max_drive_min_day);}));
    if(orders.some(function(o){var a=arc_(data,origin,o.destination_id,date),b=arc_(data,o.destination_id,origin,date);return !a||!b||Number(a.drive_min)+Number(b.drive_min)>maxDrive;}))return skip('NOT_DAY_ROUTE');
    var vectors=[],qty=orders.map(function(o){return Number(o.qtyCars);});
    function enumVec(i,vec,n){if(i===orders.length){if(n>0)vectors.push(vec.slice());return;}for(var k=0;k<=qty[i];k++){if(k>0&&k!==qty[i]&&orders[i].allowSplit===false)continue;vec.push(k);enumVec(i+1,vec,n+k);vec.pop();}}
    enumVec(0,[],0);stats.vectors=vectors.length;
    var candidates=[],routeLimit=4000,nodeLimit=60000;
    vectors.forEach(function(vec){
      var list=orders.map(function(o,i){return vec[i]?Object.assign({},o,{qtyCars:vec[i],requestId:o.orderId+'#V31TEMP'}):null;}).filter(Boolean);
      vg.forEach(function(vs,vi){var v=vs[0];if(!buildLoad_(data,String(v.type_id),list))return;
        dg.forEach(function(ds,di){var dr=ds[0];if(!String(dr.licensed_types).split(',').map(function(x){return x.trim();}).includes(String(v.type_id)))return;
          var routes=[];
          function evaluate(sh,dep){if(stats.routeCalls>=routeLimit){stats.limited=true;return;}stats.routeCalls++;var ts=route_(list,v,dr,sh,data,'COST',date,reserved,dep,true);(ts||[]).forEach(function(t){t.mode='OWN';t.verification='REQUIRES_M3_ROUTE_CHECK';routes.push(t);});}
          (data.shiftsByDriver[String(dr.driver_id)]||[]).forEach(function(sh){
            var start=routes.length;evaluate(sh,0);
            // Check actual waiting-induced schedule changes, as in V30; no artificial time offsets in scoring.
            var initial=routes.slice(start);var deps=Object.create(null);
            initial.forEach(function(t){if(t.waitMin>0)[0.25,0.5,0.75,1].forEach(function(f){var p=t.departureMin+Math.ceil(t.waitMin*f);if(p<sh.end)deps[p]=true;});});
            Object.keys(deps).forEach(function(p){evaluate(sh,Number(p));});
          });
          // Dominance is safe within identical quantity/resource group and no-return scope.
          // Keep only decreasing delivery objective as cost increases.
          VA_objectiveFrontV51_(routes.filter(function(t){return deliveryFinish_(t)!==null;}),function(t){return [t.costVnd,deliveryFinish_(t),t.emptyKm];},true).forEach(function(t){candidates.push({vec:vec,vi:vi,di:di,t:t,c:t.costVnd,time:deliveryFinish_(t),empty:t.emptyKm});});
        });
      });
    });
    stats.candidates=candidates.length;
    var byOrder=orders.map(function(o,i){return candidates.filter(function(c){return c.vec[i]>0;});});
    var rem=qty.slice(),uv=vg.map(function(){return 0;}),ud=dg.map(function(){return 0;}),stack=[],front=[];
    function feasible(c){return uv[c.vi]<vg[c.vi].length&&ud[c.di]<dg[c.di].length&&c.vec.every(function(n,i){return n<=rem[i];});}
    function record(cost,time,empty){stats.feasible++;if(front.some(function(p){return VA_compareV51_([p.cost,p.time,p.empty],[cost,time,empty],true);}))return;front=front.filter(function(p){return !VA_compareV51_([cost,time,empty],[p.cost,p.time,p.empty],true);});front.push({cost:cost,time:time,empty:empty,chosen:stack.slice()});}
    function dfs(cost,time,empty){if(stats.nodes>=nodeLimit){stats.limited=true;return;}stats.nodes++;
      if(front.some(function(p){return VA_compareV51_([p.cost,p.time,p.empty],[cost,time,empty],true);})&&rem.some(function(n){return n>0;}))return;
      var idx=rem.findIndex(function(n){return n>0;});if(idx<0){record(cost,time,empty);return;}
      // Every completion contains a trip serving the first remaining order.
      var options=byOrder[idx].filter(feasible).sort(function(a,b){return a.c/a.t.carCount-b.c/b.t.carCount||a.time-b.time;});
      for(var j=0;j<options.length&&stats.nodes<nodeLimit;j++){var c=options[j],v=vg[c.vi][uv[c.vi]],d=dg[c.di][ud[c.di]];uv[c.vi]++;ud[c.di]++;c.vec.forEach(function(n,i){rem[i]-=n;});stack.push({c:c,vid:String(v.vehicle_id),did:String(d.driver_id)});dfs(cost+c.c,Math.max(time,c.time),empty+c.empty);stack.pop();c.vec.forEach(function(n,i){rem[i]+=n;});uv[c.vi]--;ud[c.di]--;}
      if(stats.nodes>=nodeLimit)stats.limited=true;
    }
    dfs(0,0,0);
    var plans=front.map(function(p){var parts=Object.create(null);var trips=p.chosen.map(function(e,i){var t=JSON.parse(JSON.stringify(e.c.t));t.vehicleId=e.vid;t.driverId=e.did;t.tripId='M2-SMALL-'+String(i+1).padStart(3,'0');var remap=Object.create(null);t.stops.forEach(function(s){var id=s.orderId;parts[id]=(parts[id]||0)+1;var key=id+'#'+parts[id];remap[s.requestId]=key;s.requestId=key;});t.requestIds=t.requestIds.map(function(k){return remap[k];});if(t.loadPlan&&t.loadPlan.placements)t.loadPlan.placements.forEach(function(u){u.requestId=remap[u.requestId];});return t;});return {scenario:'SMALL_BATCH_ENUMERATION',trips:trips,unserved:[],summary:summary_(trips,orders,[],'SMALL_BATCH_ENUMERATION',null)};});
    return {plans:plans,stats:stats};
  }
  // Schedule known bay intervals across trucks in the same candidate plan. If there is a
  // clash, replay with resource calendars and existing route/shift/deadline/cost checks.
  // This is a bounded serial schedule-generation heuristic, not exact dock scheduling.
  function bayPlanV56_(data,date,plan,orders,goal){
    var ts=plan.trips||[],byOrder=by_(orders,'orderId'),calendar=[];
    var zero=Date.parse(date+'T00:00:00Z');
    (data.committed||[]).forEach(function(p){var off=(Date.parse(p.date+'T00:00:00Z')-zero)/60000;if(!Number.isFinite(off))return;(p.trips||[]).forEach(function(t){(t.handlingEvents||[]).forEach(function(e){if(Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.end>e.start&&e.end+off>0)calendar.push({nodeId:e.nodeId,start:e.start+off,end:e.end+off,kind:e.kind});});});});
    var priorCount=calendar.length;
    function fits(t,cal){return (t.handlingEvents||[]).every(function(e){var n=node_(data,e.nodeId);return VA_M2_bayStartV56_(n,cal,e.start,e.end-e.start)===e.start;});}
    function push(t){calendar=calendar.concat(t.handlingEvents||[]);}
    // Fixed quote slots first. Lead time and loading at carrier are not asserted as verified.
    var fixed=ts.filter(function(t){return t.mode==='3PL';});for(var i=0;i<fixed.length;i++){if(!fits(fixed[i],calendar))return null;push(fixed[i]);}
    var own=ts.filter(function(t){return t.mode!=='3PL';}).slice().sort(function(a,b){return a.departureMin-b.departureMin||(goal==='SERVICE'?deliveryFinish_(a)-deliveryFinish_(b)||a.carCount-b.carCount:goal==='COST'?b.carCount-a.carCount:0)||String(a.vehicleId).localeCompare(String(b.vehicleId));});
    var result=fixed.slice();
    for(var j=0;j<own.length;j++){
      var t=own[j];if(fits(t,calendar)){result.push(t);push(t);continue;}
      var list=t.stops.map(function(st){var o=byOrder[String(st.orderId)];return o&&Object.assign({},o,{qtyCars:Number(st.qtyCars),requestId:String(st.requestId)});});
      if(!list.length||list.some(function(o){return !o;}))return null;
      var v=data.vehicles.find(function(x){return String(x.vehicle_id)===t.vehicleId;}),dr=data.drivers.find(function(x){return String(x.driver_id)===t.driverId;});if(!v||!dr)return null;
      var reserved=Object.assign({},data.usedReturns);ts.forEach(function(x){if(x!==t&&x.backhaul)reserved[x.backhaul.returnId]=true;});
      if(!t.backhaul)(data.returns||[]).forEach(function(x){reserved[String(x.return_id)]=true;});
      var n=null;data._bayEventsV56=calendar;
      try{
        if(t.mode==='OWN_LONGHAUL_TENTATIVE'){
          var sh=(data.multiShiftsByDriver[t.driverId]||[]).find(function(x){return t.departureMin>=x.start&&t.departureMin<x.end;});if(!sh)return null;
          var home=node_(data,t.originId),dur=VA_M2_handlingMinV56_(home,t.carCount,0),start=loadStart_(data,home,t.departureMin-dur,dur,Math.min(sh.end,Math.floor(t.departureMin/1440)*1440+Number(home.close_min)));
          if(start===null)return null;
          var r=longHaul_(data,list[0],v,dr,list,date,goal,start+dur,reserved,t.backhaul?String(t.backhaul.returnId):'');n=r&&r.trip;
        }else{
          var sh=(data.shiftsByDriver[t.driverId]||[]).find(function(x){return t.departureMin>=x.start&&t.departureMin<x.end;});if(!sh)return null;
          var rr=route_(list,v,dr,sh,data,goal,date,reserved,t.departureMin,true).filter(function(x){return sameCoveredRequests_({trips:[t]},{trips:[x]});});n=chooseRoute_(rr,goal,!!data._balanceChebySeed);
        }
      }finally{delete data._bayEventsV56;}
      if(!n||!sameCoveredRequests_({trips:[t]},{trips:[n]})||!fits(n,calendar))return null;
      n=Object.assign({},t,n,{tripId:t.tripId,mode:t.mode,verification:t.verification});result.push(n);push(n);
    }
    var summary=summary_(result,orders,plan.unserved,plan.scenario,plan.summary.costSearch);summary.baySchedule={basis:'SIMULATED_DECLARED_BAYS_WITHIN_PLAN',events:calendar.length-priorCount,priorKnownEvents:priorCount,replayed:own.filter(function(t){return result.indexOf(t)<0;}).length};
    return Object.assign({},plan,{trips:result,summary:summary});
  }
  function objectivePoints_(plans){
    var timed=plans.filter(function(p){return p.summary.deliveryMakespanMin!==null&&Number.isFinite(p.summary.deliveryMakespanMin);});
    var useEmpty=timed.length>0&&timed.every(function(p){return VA_returnKmV50_(p.summary.optimizationEmptyKm)!==null;});
    var vec=function(p){var x=p.summary;return [x.costVnd,x.deliveryMakespanMin,x.optimizationEmptyKm];};
    var seen=Object.create(null),points=timed.filter(function(p){var v=vec(p),k=JSON.stringify(useEmpty?v:v.slice(0,2));if(seen[k])return false;seen[k]=true;return true;});
    return {timed:timed,points:points,front:VA_objectiveFrontV51_(points,vec,useEmpty),emptyObjective:useEmpty};
  }
  // V30: source rows, then bounded constructive grouping using existing route/load checks.
  function selectionData_(data,src,date){
    var zero=Date.parse(date+'T00:00:00Z');
    var orders=src.all.map(function(o){
      var arc=arc_(data,o.origin_id,o.destination_id,date),due=(Date.parse(o.needBy+'T00:00:00Z')-zero)/86400000*1440+Number(o.deadline);
      var slack=arc&&Number.isFinite(due)&&Number.isFinite(o.ready)?Math.round(due-o.ready-Number(arc.drive_min)-Number(o.service)):null;
      var key=o.kind==='M1'?'M1|'+o.origin_id+'|'+o.destination_id:'ORDER|'+o.origin_id;
      var row={id:o.orderId,kind:o.kind,originId:o.origin_id,destinationId:o.destination_id,originName:label_(data,o.origin_id),destinationName:label_(data,o.destination_id),skuId:o.sku_id,qtyCars:o.qtyCars,needBy:o.needBy,priority:o.priority,slackMin:slack,odKm:arc?Number(arc.km):null,overdue:o.needBy<date,groupKey:key,powertrain:String(data.skusById[o.sku_id].powertrain),allowSplit:o.allowSplit,remainingQtyCars:o.remainingQtyCars==null?o.qtyCars:o.remainingQtyCars,allocatedQtyCars:o.allocatedQtyCars||0};
      return row;
    });
    function cmp(a,b){return (a.slackMin===null?Infinity:a.slackMin)-(b.slackMin===null?Infinity:b.slackMin)||a.needBy.localeCompare(b.needBy)||a.priority-b.priority||a.id.localeCompare(b.id);}
    orders.sort(cmp);
    return {orders:orders,batches:[]};
  }
  function recommendedBatches_(data,src,date,rows,overlap){
    var started=Date.now();
    // Do not include either competing M1 forecast automatically. Keep them visible for manual review.
    var contested=Object.create(null), map=by_(src.all,'orderId');
    overlap.forEach(function(p){contested[p.a]=true;contested[p.b]=true;});
    var eligible=rows.filter(function(r){return !r.overdue&&!contested[r.id];});
    var selected=eligible.map(function(r){return r.id;});
    if(!selected.length)return {batches:[],pending:rows.length,pendingOrders:rows.map(function(r){return {id:r.id,reason:r.overdue?'Quá hạn':'Yêu cầu M1 chồng lấn'};})};
    // Two bounded constructive starts; use the same physical feasibility and cost routines as M2.
    // No bookings, no duplicated vehicle/driver/3PL capacity across batches of the chosen plan.
    data._quotePoolV29=[];data._recommendPoolV33=[];data._recommendSeenV33=Object.create(null);
    var p1=evaluate_(data,'COST',date,selected,0,false,'SLACK',true);
    var p2=evaluate_(data,'COST',date,selected,0,false,'LARGEST',true);
    var scope=selected.map(function(id){return map[id];});
    function close(p){var h=handoff_(p,scope);return {h:h,p:p};}
    var p3=selected.length<=24?evaluate_(data,'COST',date,selected,0,false,'SWEEP',true):null;
    var ranked=[close(p1),close(p2)];if(p3)ranked.push(close(p3));
    var pReturn=null;
    if(Date.now()-started<18000&&scope.some(function(o){return o.origin_id==='F01'&&o.destination_id==='D03';})&&(data.returns||[]).some(function(r){return String(r.pickup_id)==='D03'&&String(r.dropoff_id)==='F01'&&String(r.status)==='APPROVED'&&flag_(r.quality_approved)&&!data.usedReturns[String(r.return_id)]&&VA_returnWindowV48_(r,date);})){
      pReturn=evaluate_(data,'COST',date,selected,0,true,'BACKHAUL_CORRIDOR',true);ranked.push(close(pReturn));
    }
    var pFleet=null;
    if(scope.length<=4&&scope.some(function(o){return o.kind==='M1'&&o.allowSplit!==false;})&&scope.reduce(function(n,o){return n+o.qtyCars;},0)>12&&
       ranked.every(function(x){return x.h.summary.carsServed<scope.reduce(function(n,o){return n+o.qtyCars;},0);})){
      pFleet=evaluate_(data,'COST',date,selected,'FLEET_CAPACITY',true,'LARGEST',true);ranked.push(close(pFleet));
    }
    // Bounded split-delivery start to expose mixed-order feasible trips.
    var pSplit=null,pMixed=null,totalDemand=scope.reduce(function(n,o){return n+o.qtyCars;},0);
    var largePair=scope.some(function(o){return o.allowSplit!==false&&o.qtyCars>4&&scope.some(function(x){return x!==o&&x.allowSplit!==false&&x.origin_id===o.origin_id&&x.qtyCars>4;});});
    if(largePair&&ranked.every(function(x){return x.h.summary.carsServed<totalDemand;})&&Date.now()-started<20000){
      var caps=data.vehicles.filter(function(v){return String(v.status)==='READY'&&!data.usedVehicles[String(v.vehicle_id)]&&scope.some(function(o){return o.origin_id===String(v.base_id)&&compat_(data,String(v.type_id),o);});}).map(function(v){return Number((data.typeById[String(v.type_id)]||{}).slots);}).filter(function(n){return Number.isSafeInteger(n)&&n>=2;});
      var half=caps.length?Math.floor(Math.max.apply(null,caps)/2):0;
      if(half>=1&&scope.reduce(function(n,o){return n+Math.ceil(o.qtyCars/half);},0)<=180){pSplit=evaluate_(data,'COST',date,selected,half,true,'MERGE_PARTS',true);ranked.push(close(pSplit));}
    }
    // Separate mixed-fleet screening. Do not leak 3PL columns into OWN recombination.
    if(ranked.every(function(x){return x.h.summary.carsServed<totalDemand;})&&Date.now()-started<22000){
      var oldOwn=data._ownOnly,oldQ=data._quotePoolV29,oldP=data._recommendPoolV33,oldS=data._recommendSeenV33;
      try{data._ownOnly=false;data._quotePoolV29=[];data._recommendPoolV33=[];data._recommendSeenV33=Object.create(null);
        if(scope.some(function(o){return data.carrier_quotes.some(function(q){return !!quoteEligible_(data,q,o,date,data.usedQuotes);});}))pMixed=evaluate_(data,'COST',date,selected,'FLEET_CAPACITY',true,'LARGEST',true);
      }finally{data._ownOnly=oldOwn;data._quotePoolV29=oldQ;data._recommendPoolV33=oldP;data._recommendSeenV33=oldS;}
    }
    // Select a complete-order incumbent before optimizing; do not compare unlike service scopes.
    var incumbent=ranked.slice().sort(function(a,b){return b.h.summary.carsServed-a.h.summary.carsServed||b.h.ids.length-a.h.ids.length;})[0];
    var anchor=Object.assign({},incumbent.p,{trips:incumbent.h.trips,unserved:incumbent.h.pending,summary:summary_(incumbent.h.trips,scope,incumbent.h.pending,'RECOMMEND_ANCHOR',null)});
    var recommendationPool=[p1,p2,{trips:data._recommendPoolV33}];if(p3)recommendationPool.push(p3);if(pReturn)recommendationPool.push(pReturn);if(pFleet)recommendationPool.push(pFleet);if(pSplit)recommendationPool.push(pSplit);
    var recommendationSearch=recombine_(data,recommendationPool,anchor,scope,anchor.summary.carsServed<anchor.summary.carsTotal,1200,'RECOMMEND');
    var fullAttempt=recommendationSearch.stats;
    // If full coverage is not found, improve the existing complete-order scope only.
    if(!recommendationSearch.plans.length&&anchor.trips.length&&anchor.summary.carsServed<anchor.summary.carsTotal){
      recommendationSearch=recombine_(data,recommendationPool,anchor,scope,false,1200,'RECOMMEND');
      recommendationSearch.stats.fullAttempt=fullAttempt;
    }
    recommendationSearch.plans.forEach(function(p){ranked.push(close(p));});
    ranked.sort(function(a,b){
      var d=b.h.summary.carsServed-a.h.summary.carsServed||b.h.ids.length-a.h.ids.length;
      if(d)return d;
      if(JSON.stringify(a.h.ids)===JSON.stringify(b.h.ids)){var ba=a.h.trips.reduce(function(n,t){return n+VA_corridorBackhaulCars_(t);},0),bb=b.h.trips.reduce(function(n,t){return n+VA_corridorBackhaulCars_(t);},0);if(ba!==bb)return bb-ba;}
      // Compare optional-return scope with a separate-pickup cost proxy; final objectives use actual trip cost.
      return a.h.trips.reduce(function(n,t){return n+VA_returnScopeCostV50_(t);},0)-b.h.trips.reduce(function(n,t){return n+VA_returnScopeCostV50_(t);},0);
    });
    var plan=ranked[0].h, groups=[];
    // Connected components of trips sharing an original order: split orders stay together.
    plan.trips.forEach(function(t){
      var ids=Array.from(new Set(t.stops.map(function(st){return String(st.orderId);}))), hits=[];
      groups.forEach(function(g){if(g.ids.some(function(id){return ids.indexOf(id)>=0;}))hits.push(g);});
      var g={ids:ids,trips:[t]};
      hits.forEach(function(h){g.ids=Array.from(new Set(g.ids.concat(h.ids)));g.trips=g.trips.concat(h.trips);groups.splice(groups.indexOf(h),1);});
      groups.push(g);
    });
    function makeBatch(g){
      var os=g.ids.map(function(id){return map[id];}), dest=Array.from(new Set(os.map(function(o){return o.destination_id;}))).sort(), origins=Array.from(new Set(os.map(function(o){return o.origin_id;}))).sort();
      var cars=os.reduce(function(n,o){return n+o.qtyCars;},0), slots=g.trips.reduce(function(n,t){return n+Number(t.slots);},0);
      var grouped=g.trips.some(function(t){return new Set(t.stops.map(function(st){return st.orderId;})).size>1;});
      var due=os.map(function(o){return o.needBy;}).sort()[0];
      var slack=rows.filter(function(r){return g.ids.indexOf(r.id)>=0&&r.slackMin!==null;}).map(function(r){return r.slackMin;});
      return {key:'REC|'+g.ids.slice().sort().join('|'),label:origins.join(',')+' → '+dest.join(', '),scopeKind:grouped?'MERGED':'SINGLE_ORDER',scopeOnly:false,screenStatus:'COMPLETE',coveredCars:cars,backhaulTrips:g.trips.filter(function(t){return !!t.backhaul;}).length,ids:g.ids.slice().sort(),cars:cars,earliest:due,priority:Math.min.apply(null,os.map(function(o){return o.priority;})),slackMin:slack.length?Math.min.apply(null,slack):null,unknown:0,trips:g.trips.length,fillPercent:slots?rnd_(100*cars/slots):0,merged:grouped,costVnd:g.trips.reduce(function(n,t){return n+Number(t.costVnd);},0),tentative:g.trips.some(function(t){return t.mode!=='OWN'||!t.loadPlan||!t.loadPlan.physicalLoadingApproved;}),previewTrips:g.trips.map(function(t){return {mode:t.mode,vehicleId:t.vehicleId,driverId:t.driverId,quoteId:t.quoteId||'',backhaulId:t.backhaul?t.backhaul.returnId:'',orderIds:Array.from(new Set(t.stops.map(function(st){return st.orderId;}))),stops:t.stops.map(function(st){return {orderId:st.orderId,qtyCars:st.qtyCars};}),carCount:t.carCount,slots:t.slots,costVnd:t.costVnd};})};
    }
    var batches=groups.map(makeBatch).sort(function(a,b){return a.earliest.localeCompare(b.earliest)||a.priority-b.priority||Number(b.merged)-Number(a.merged)||(a.slackMin===null?Infinity:a.slackMin)-(b.slackMin===null?Infinity:b.slackMin)||a.key.localeCompare(b.key);});
    var included=new Set(batches.reduce(function(a,g){return a.concat(g.ids);},[]));
    var pendingOrders=rows.filter(function(r){return !included.has(r.id);}).map(function(r){
      var missing=ranked[0].p.unserved.find(function(o){return o.id===r.id;});
      return {id:r.id,reason:r.overdue?'Quá hạn':contested[r.id]?'Yêu cầu M1 chồng lấn':missing?missing.reason:'Chưa tìm được tổ hợp đủ toàn bộ đơn gốc'};
    });
    // A failed aggregate does not prove each original order is impossible. Screen at most
    // two independent alternatives on a small demand list; never add their capacities together.
    // Stop starting new screens if the preceding bounded searches have already consumed time.
    var checkedAlternatives=0;
    if(eligible.length<=4){
      eligible.filter(function(r){return !included.has(r.id);}).slice(0,2).forEach(function(r){
        if(Date.now()-started>=20000)return;
        var o=map[r.id],alt=evaluate_(data,'COST',date,[r.id],o.allowSplit!==false?'FLEET_CAPACITY':0,true,'LARGEST',true),h=handoff_(alt,[o]);
        if(h.ids.length===1&&h.summary.carsServed===o.qtyCars){
          var g=makeBatch({ids:h.ids,trips:h.trips});g.independentScope=true;g.key='REC|INDEPENDENT|'+r.id;batches.push(g);included.add(r.id);checkedAlternatives++;
        }
      });
    }
    // Show partial mixed-order trip evidence, without authorizing a partial reservation.
    // Alternatives are independent; applying one selects its original-order scope for recalculation.
    var partialByKey=Object.create(null),completeKeys=new Set(batches.map(function(g){return g.ids.slice().sort().join('|');}));
    var candidates=ranked.reduce(function(a,x){return a.concat(x.p.trips||[]);},[]).concat(data._recommendPoolV33||[],pMixed?pMixed.trips:[]);
    candidates.forEach(function(t){
      if(!t||!Array.isArray(t.stops)||!t.stops.length||!Number.isFinite(t.costVnd)||t.costVnd<0)return;
      var qty=Object.create(null),valid=true;
      t.stops.forEach(function(st){var id=String(st.orderId),n=Number(st.qtyCars);if(!map[id]||selected.indexOf(id)<0||!Number.isSafeInteger(n)||n<=0){valid=false;return;}qty[id]=(qty[id]||0)+n;});
      var ids=Object.keys(qty).sort(),key=ids.join('|'),cars=ids.reduce(function(n,id){return n+qty[id];},0);
      if(!valid||ids.length<2||completeKeys.has(key)||cars!==Number(t.carCount)||cars>Number(t.slots)||ids.every(function(id){return included.has(id);})||ids.some(function(id){return qty[id]>map[id].qtyCars||map[id].allowSplit===false&&qty[id]!==map[id].qtyCars;}))return;
      var total=ids.reduce(function(n,id){return n+map[id].qtyCars;},0);if(cars>=total)return;
      var k=key+'|'+(t.mode==='3PL'?'3PL':'OWN'),old=partialByKey[k];
      if(old&&(old.carCount>cars||old.carCount===cars&&old.costVnd<=t.costVnd))return;
      partialByKey[k]=t;
    });
    Object.keys(partialByKey).map(function(k){return partialByKey[k];}).sort(function(a,b){return b.carCount-a.carCount||a.costVnd/a.carCount-b.costVnd/b.carCount;}).slice(0,6).forEach(function(t){
      var ids=Array.from(new Set(t.stops.map(function(st){return String(st.orderId);}))).sort(),g=makeBatch({ids:ids,trips:[t]});
      g.key='PARTIAL|'+ids.join('|')+'|'+(t.mode==='3PL'?'3PL':'OWN');g.scopeKind='PARTIAL_MERGE';g.scopeOnly=true;g.screenStatus='PARTIAL';g.coveredCars=t.carCount;g.fillPercent=t.slots?rnd_(100*t.carCount/t.slots):0;g.independentScope=true;g.requires3PL=t.mode==='3PL';g.merged=true;var quantities=Object.create(null);t.stops.forEach(function(st){quantities[st.orderId]=(quantities[st.orderId]||0)+Number(st.qtyCars);});
      if(ids.every(function(id){return map[id].kind==='M1'||quantities[id]===map[id].qtyCars;}))g.quantityScope=Object.fromEntries(ids.filter(function(id){return map[id].kind==='M1';}).map(function(id){return [id,quantities[id]];}));
      batches.push(g);
    });
    // Never label an unsolved demand as a cluster. Keep individual original orders accessible.
    var remaining=pendingOrders.filter(function(r){return !included.has(r.id);});
    eligible.filter(function(r){return !included.has(r.id);}).forEach(function(r){
      batches.push({key:'PENDING|'+r.id,label:r.originId+' → '+r.destinationId+' · đơn riêng',ids:[r.id],cars:r.qtyCars,earliest:r.needBy,priority:r.priority,scopeOnly:true,scopeKind:'PENDING_ORDER',screenStatus:'NOT_CONFIRMED'});
    });
    batches.sort(function(a,b){return Number(!!a.scopeOnly)-Number(!!b.scopeOnly)||Number(!!b.merged)-Number(!!a.merged)||String(a.earliest).localeCompare(String(b.earliest))||a.key.localeCompare(b.key);});
    recommendationSearch.stats.independentCompleteScopes=checkedAlternatives;
    return {batches:batches,pending:remaining.length,pendingOrders:remaining,search:recommendationSearch.stats};
  }
  function previewCoreV41_(options){
    var opts=options||{},date=date_(opts.planningDate||Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd')),mixed=opts.allowOutsource===true&&opts.listOnly!==true;
    if(opts.selectedIds!==undefined && !Array.isArray(opts.selectedIds))fail_('Danh sách đơn đã chọn không hợp lệ');
    var data=load_(date),src=sourceOrders_(data,date);data._ownOnly=!mixed;
    var selected=null;
    if(opts.selectedIds){
      selected=opts.selectedIds.map(String);
      if(selected.length>MAX_TASKS||new Set(selected).size!==selected.length)fail_('Trùng hoặc quá nhiều mã đơn được chọn');
      var eligible=src.all.map(function(x){return x.orderId;});
      selected.forEach(function(id){if(eligible.indexOf(id)<0)fail_('Yêu cầu '+id+' không còn đủ điều kiện để lập kế hoạch');});
    }
    var qtyScope=Object.create(null);
    if(opts.quantityScope!=null){if(opts.listOnly||!selected||typeof opts.quantityScope!=='object'||Array.isArray(opts.quantityScope))fail_('Phạm vi số lượng không hợp lệ');
      Object.keys(opts.quantityScope).sort().forEach(function(id){var o=src.all.find(function(x){return x.orderId===id;}),q=opts.quantityScope[id];if(!o||selected.indexOf(id)<0||o.kind!=='M1'||!Number.isSafeInteger(q)||q<1||q>o.qtyCars)fail_('Số lượng phần đơn không hợp lệ: '+id);qtyScope[id]=q;});
      data.scopeQuantities=qtyScope;src=sourceOrders_(data,date);
    }
    var selection=selectionData_(data,src,date),overlap=overlapPairs_(src.all);
    var recommendation=null;
    if(opts.listOnly===true){
      recommendation=recommendedBatches_(data,src,date,selection.orders,overlap);
      selection.batches=recommendation.batches;
    }
    data._quotePoolV29=[];
    var dataWarnings=(data.invalidArcs.length?['Không sử dụng '+data.invalidArcs.length+' cung OD có km/phút bằng 0: '+data.invalidArcs.join(', ')]:[]).concat(overlap.map(overlapMessage_));
    if(!Object.keys(data.shiftsByDriver).length){
      var rosterDates=data.shifts.map(function(s){var a=local_(s.start_at);return a&&a.date;}).filter(Boolean).sort();
      dataWarnings.push('Lịch tài xế: chưa có ca cho '+date+(rosterDates.length?'. Dữ liệu ca hiện có '+rosterDates[0]+' đến '+rosterDates[rosterDates.length-1]:'')+'. Cập nhật lịch hoặc chọn ngày mô phỏng; không tự gia hạn lịch và báo giá.');
    }
    if(data.committed.some(function(p){return p.trips.some(function(t){return !Array.isArray(t.handlingEvents);});}))dataWarnings.push('Kế hoạch cũ thiếu nhật ký bến: chỉ đối soát được các lịch bến đã khai báo.');
    var unapprovedQuotes=data.carrier_quotes.filter(function(q){return !flag_(q.approved)&&!VA_quoteSimulationV40_(q,data.quoteConstraints[String(q.quote_id)]);}).length;
    if(mixed&&unapprovedQuotes)dataWarnings.push("3PL chưa duyệt: "+unapprovedQuotes+"/"+data.carrier_quotes.length+" báo giá.");
    if(opts.listOnly===true)return {status:'OK',mode:'SOURCE_LIST',solverVersion:'VA-PATCH-1',transportMode:'OWN',planningDate:date,recommendationSourceHash:data.sourceHash,recommendationPending:recommendation.pending,recommendationPendingOrders:recommendation.pendingOrders,recommendationSearch:recommendation.search||null,selectedIds:[],orders:selection.orders,batches:selection.batches,plans:[],blocked:src.rejected,alreadyPlanned:src.already,locations:Object.keys(data.nodesById).map(function(id){var n=data.nodesById[id];return {id:id,name:String(n.name||id),lat:Number(n.latitude),lng:Number(n.longitude)};}).concat(Object.keys(data.dealersById).map(function(id){var n=data.dealersById[id];return {id:id,name:String(n.name||id),lat:Number(n.latitude),lng:Number(n.longitude)};})),dataWarnings:dataWarnings,overlapPairs:overlap};
    var chosenScope=src.all.filter(function(o){return !selected||selected.indexOf(o.orderId)>=0;});
    if(!chosenScope.length)fail_('Chưa chọn yêu cầu đủ điều kiện.');
    var conflict=overlapPairs_(chosenScope);if(conflict.length)fail_(overlapMessage_(conflict[0]));
    var scopeIds=(selected||src.all.map(function(x){return x.orderId;})).slice().sort();
    function scopeHash(mode,ids,quantities){var parts=['M2_V56_HANDLING_BAY_PARETO',mode,data.sourceHash,date,ids];if(Object.keys(quantities).length)parts.push(Object.keys(quantities).sort().map(function(id){return [id,quantities[id]];}));return hash_(parts);}
    var ownHash=scopeHash('OWN',scopeIds,qtyScope);
    if(opts.screenOwnHash){
      if(!mixed||opts.screenOwnHash!==ownHash)fail_('Dữ liệu đã đổi; cần tính lại nội bộ.');
      if(!chosenScope.some(function(o){return data.carrier_quotes.some(function(q){return !!quoteEligible_(data,q,o,date,data.usedQuotes);});}))return {status:'NO_ELIGIBLE_QUOTE'};
    }
    var seeds=SCENARIOS.map(function(s){return evaluate_(data,s,date,selected);});
    // One additional bounded seed only if a declared north-south pickup exists in the requested corridor.
    if(chosenScope.some(function(o){return o.origin_id==='F01'&&o.destination_id==='D03';})&&(data.returns||[]).some(function(r){return String(r.pickup_id)==='D03'&&String(r.dropoff_id)==='F01'&&String(r.status)==='APPROVED'&&flag_(r.quality_approved)&&!data.usedReturns[String(r.return_id)]&&VA_returnWindowV48_(r,date);}))seeds.push(evaluate_(data,'COST',date,selected,0,true,'BACKHAUL_CORRIDOR'));
    if((data.returns||[]).some(function(r){var w=VA_returnWindowV48_(r,date);return String(r.status)==='APPROVED'&&flag_(r.quality_approved)&&w&&!data.usedReturns[String(r.return_id)];}))seeds.push(evaluate_(data,'COST',date,selected,0,false,'NO_RETURN'));
    // Independent service start: simultaneous dispatch, no greedy insertion.
    if(chosenScope.length<=24){seeds.push(evaluate_(data,'SERVICE',date,selected,0,false,'PARALLEL'));seeds.push(evaluate_(data,'COST',date,selected,0,false,'SWEEP'));}
    // Bounded multi-start split delivery: try distinct smaller fleet capacities on large M1 orders.
    // Derive capacities from actual available vehicle types, not fixed demo numbers.
    var large=src.all.filter(function(o){return o.kind==='M1'&&o.allowSplit!==false&&(!selected||selected.indexOf(o.orderId)>=0);});
    var capList=Array.from(new Set(data.vehicles.filter(function(v){return String(v.status)==='READY'&&!data.usedVehicles[String(v.vehicle_id)]&&large.some(function(o){return o.origin_id===String(v.base_id);});}).map(function(v){return Number(data.typeById[String(v.type_id)]&&data.typeById[String(v.type_id)].slots);}))).filter(function(n){return Number.isInteger(n)&&n>0;}).sort(function(a,b){return b-a;});
    if(capList.length>1&&large.some(function(o){return o.qtyCars>capList[1];})){
      capList.filter(function(n,i){return i>0&&i<4&&n>1;}).forEach(function(cap){seeds.push(evaluate_(data,'COST',date,selected,cap));seeds.push(evaluate_(data,'SERVICE',date,selected,cap));});
      // Long corridors compete with regional trips for the same large carriers; try the reverse priority as an independent seed.
      seeds.push(evaluate_(data,'COST',date,selected,0,true));
      seeds.push(evaluate_(data,'COST',date,selected,capList[1],true));
      capList.filter(function(n,i){return i>1&&i<4&&n>1;}).forEach(function(cap){seeds.push(evaluate_(data,'COST',date,selected,cap,true));});
    }
    // Additional deterministic starts on M1 flows only. Bound the number of full solves.
    if(large.length){seeds.push(evaluate_(data,'SERVICE',date,selected,0,false,'SLACK'));seeds.push(evaluate_(data,'COST',date,selected,capList[1]||0,false,'LARGEST'));}
    var smallCaps=[];
    var smallQty=chosenScope.reduce(function(a,o){return a+o.qtyCars;},0);
    // Divisible dealer orders may also be split; test a bounded parallel seed.
    if(smallQty<=12&&chosenScope.some(function(o){return o.allowSplit!==false&&o.qtyCars>1;})){
      seeds.push(evaluate_(data,'SERVICE',date,selected,1,false,'PARALLEL'));
      smallCaps.push(1);
    }
    if(smallQty<=12&&large.length&&capList.length){
      var maxSmall=Math.min(capList[0],Math.max.apply(null,large.map(function(o){return o.qtyCars;})));
      // Bounded small-batch split partition starts; integer capacities, not cost multipliers.
      for(var sc=2;sc<maxSmall;sc++){
        if(large.some(function(o){return o.qtyCars>sc;})){smallCaps.push(sc);seeds.push(evaluate_(data,'COST',date,selected,sc));seeds.push(evaluate_(data,'SERVICE',date,selected,sc));}
      }
    }
    // On a large divisible single order with incomplete coverage, test a heterogeneous capacity partition.
    // Existing uniform starts can strand space in small carriers when they cannot load a whole piece.
    if(chosenScope.length<=4&&large.some(function(o){return o.qtyCars>Math.max(0,capList[0]||0);})&&seeds.every(function(p){return p.summary.unservedCars>0;})){
      seeds.push(evaluate_(data,'COST',date,selected,'FLEET_CAPACITY',true,'LARGEST'));
    }
    if(smallQty<=12&&smallQty>1&&chosenScope.some(function(o){return o.allowSplit!==false&&o.qtyCars>1;})){
      [2,3].filter(function(n){return chosenScope.some(function(o){return o.allowSplit!==false&&o.qtyCars>n;});}).forEach(function(n){if(smallCaps.indexOf(n)<0){smallCaps.push(n);seeds.push(evaluate_(data,'SERVICE',date,selected,n,false,'PARALLEL'));}});
    }
    var pool=[];seeds.forEach(function(p){pool.push(p);if(p.constructed)pool.push(p.constructed);});
    // Select each objective from an immutable common candidate pool, within identical scope.
    // Keep highest outbound coverage, then complete orders. For different optional return sets,
    // compare only a declared separate-pickup cost counterfactual, not raw plan cost.
    function scopeRank_(a,b){
      var coverage=b.summary.carsServed-a.summary.carsServed||b.summary.ordersServed-a.summary.ordersServed;if(coverage)return coverage;
      var proxy=function(p){return p.trips.reduce(function(sum,t){return sum+VA_returnScopeCostV50_(t);},0);};
      return proxy(a)-proxy(b)||a.summary.costVnd-b.summary.costVnd||(VA_returnKmV50_(a.summary.optimizationEmptyKm)!==null&&VA_returnKmV50_(b.summary.optimizationEmptyKm)!==null?a.summary.optimizationEmptyKm-b.summary.optimizationEmptyKm:0);
    }
    function scopePick_(plans){
      var first=plans.slice().sort(scopeRank_)[0];
      if(!first)return null;
      // A choice of OPTIONAL returns is not a like-for-like cost comparison.
      // Keep the existing outbound coverage decision; screen different optional
      // return sets with the declared separate-pickup proxy, time and empty km.
      function outbound(p){var q=Object.create(null);p.trips.forEach(function(t){t.stops.forEach(function(st){q[st.orderId]=(q[st.orderId]||0)+Number(st.qtyCars);});});return JSON.stringify(Object.keys(q).sort().map(function(k){return [k,q[k]];}));}
      var key=outbound(first),same=plans.filter(function(p){return outbound(p)===key;});
      // Same outbound orders and quantities first; only already screened feasible/economic pickups.
      same=VA_preferCorridorReturns_(same);
      first=same.slice().sort(scopeRank_)[0]||first;
      var vec=function(p){return [p.trips.reduce(function(sum,t){return sum+VA_returnScopeCostV50_(t);},0),p.summary.deliveryMakespanMin,VA_returnKmV50_(p.summary.optimizationEmptyKm)];};
      if(!same.length||!same.every(function(p){return vec(p).every(function(v){return v!==null&&Number.isFinite(v);});}))return first;
      return VA_objectivePickV51_(VA_objectiveFrontV51_(same,vec,true),vec,'BALANCED',0.5,true).row;
    }
    var anchor=scopePick_(seeds);
    // Optional returns are service decisions, not free cost credits. Search one additional
    // return cohort with identical outbound quantities; screen it by the existing economic
    // counterfactual/corridor policy, then compare all three goals on one fixed service scope.
    var returnScopeSearch={attempted:0,added:0,selectedDifferentScope:false};
    function outboundScopeKey(p){var q=Object.create(null);p.trips.forEach(function(t){t.stops.forEach(function(st){q[st.orderId]=(q[st.orderId]||0)+Number(st.qtyCars);});});return JSON.stringify(Object.keys(q).sort().map(function(k){return [k,q[k]];}));}
    var returnAlternate=scopePick_(pool.filter(function(p){return outboundScopeKey(p)===outboundScopeKey(anchor)&&!sameCoveredRequests_(p,anchor);}));
    if(returnAlternate){
      var extraScope=recombine_(data,pool,returnAlternate,chosenScope,false,1200,false);
      returnScopeSearch.attempted=1;returnScopeSearch.added=extraScope.plans.length;returnScopeSearch.limited=extraScope.stats.limited;
      extraScope.plans.forEach(function(p){pool.push(p);});
      var earlier=anchor;anchor=scopePick_(pool.concat([anchor]));returnScopeSearch.selectedDifferentScope=!sameCoveredRequests_(earlier,anchor);
    }
    // Construct additional candidates from a shared service scope: the same orders and returns,
    // then refine separately under each objective. Bounded deterministic local search, not VNS claim.
    var sharedOrders=src.all.filter(function(o){return !selected||selected.indexOf(o.orderId)>=0;});
    // Reconstructed route pools may combine different split partitions. Use the actual
    // assigned fragment quantity, not a new default split with the same requestId.
    function assignedTasks(p){var byOrder=by_(sharedOrders,'orderId');return p.trips.reduce(function(a,t){return a.concat((t.stops||[]).map(function(st){var o=byOrder[String(st.orderId)];return o?Object.assign({},o,{qtyCars:Number(st.qtyCars),requestId:String(st.requestId)}):null;}).filter(Boolean));},[]);}
    var sharedTasks=assignedTasks(anchor);
    SCENARIOS.concat(VA_emptySumV51_(anchor.trips)!==null?['EMPTY']:[]).forEach(function(goal){
      if(goal===anchor.scenario)return;
      var extra=refinePlan_(data,date,anchor.trips,sharedTasks,goal);
      var alt={scenario:goal,trips:extra.trips,unserved:anchor.unserved.slice(),summary:summary_(extra.trips,sharedOrders,anchor.unserved,goal,extra.diagnostic)};
      if(sameCoveredRequests_(anchor,alt))pool.push(alt);
    });
    var resourceSearch=resourceNeighbors_(data,date,anchor,sharedTasks,sharedOrders);
    resourceSearch.plans.forEach(function(p){if(sameCoveredRequests_(anchor,p))pool.push(p);});
    // Combine already-checked trips across starts. Try full outbound demand first if current anchor is partial.
    // Re-evaluate departure schedules on the same load/resources; waiting cost vs delivery ETA.
    // Midpoints sample actual paid waiting, not an artificial surcharge.
    var scheduleAttempts=0, schedulePlans=[];
    anchor.trips.forEach(function(t,i){
      if(t.mode!=='OWN'||!(t.waitMin>0)||scheduleAttempts>=48)return;
      var v=data.vehicles.find(function(x){return String(x.vehicle_id)===t.vehicleId;}),dr=data.drivers.find(function(x){return String(x.driver_id)===t.driverId;});
      if(!v||!dr)return;
      var list=t.stops.map(function(st){var o=sharedOrders.find(function(x){return x.orderId===st.orderId;});return o&&Object.assign({},o,{qtyCars:st.qtyCars,requestId:st.requestId});});
      if(list.some(function(x){return !x;}))return;
      var reserved=Object.assign({},data.usedReturns);anchor.trips.forEach(function(x,j){if(i!==j&&x.backhaul)reserved[x.backhaul.returnId]=true;});
      var sh=(data.shiftsByDriver[t.driverId]||[]).find(function(x){return t.departureMin>=x.start&&t.departureMin<x.end;});if(!sh)return;
      [0.25,0.5,0.75,1].forEach(function(f){var dep=t.departureMin+Math.ceil(t.waitMin*f);if(dep>=sh.end||scheduleAttempts>=48)return;
        scheduleAttempts++;var n=route_(list,v,dr,sh,data,'SERVICE',date,reserved,dep);
        if(!n)return;n.mode='OWN';n.verification='REQUIRES_M3_ROUTE_CHECK';n.tripId=t.tripId;
        if(!sameCoveredRequests_({trips:[t]},{trips:[n]}))return;
        var ts=anchor.trips.slice();ts[i]=n;schedulePlans.push({scenario:'WAIT_SCHEDULE_NEIGHBOR',trips:ts,unserved:anchor.unserved.slice(),summary:summary_(ts,sharedOrders,anchor.unserved,'WAIT_SCHEDULE_NEIGHBOR',null)});
      });
    });
    schedulePlans.forEach(function(p){pool.push(p);});
    var longSchedule=multiDayNeighbors_(data,date,anchor,sharedOrders);
    longSchedule.plans.forEach(function(p){pool.push(p);});
    var poolFull=null;
    if(anchor.summary.unservedCars>0){poolFull=recombine_(data,pool,anchor,sharedOrders,true,6000);poolFull.plans.forEach(function(p){pool.push(p);});}
    var bestScope=scopePick_(pool.concat([anchor]));
    if(bestScope)anchor=bestScope;
    var poolSearch=recombine_(data,pool,anchor,sharedOrders,false,12000);
    poolSearch.plans.forEach(function(p){pool.push(p);});
    // Additional Chebyshev constructive/local start. Keep legacy weighted-sum starts for diversity.
    data._balanceChebySeed=true;
    try{
      var balancedSeed=evaluate_(data,'BALANCED',date,selected);
      balancedSeed.scenario='TCHEBYCHEFF_SEED';pool.push(balancedSeed);
      if(balancedSeed.constructed)pool.push(balancedSeed.constructed);
      var bx=refinePlan_(data,date,anchor.trips,assignedTasks(anchor),'BALANCED');
      var bp={scenario:'TCHEBYCHEFF_NEIGHBOR',trips:bx.trips,unserved:anchor.unserved.slice(),summary:summary_(bx.trips,sharedOrders,anchor.unserved,'BALANCED',bx.diagnostic)};
      if(sameCoveredRequests_(anchor,bp))pool.push(bp);
      // Do not discard a better covered scope if this extra start improves coverage.
      anchor=scopePick_([anchor,balancedSeed]);
    }finally{delete data._balanceChebySeed;}
    var smallSearch=smallBatchSearch_(data,date,anchor,sharedOrders);
    smallSearch.plans.forEach(function(p){if(sameCoveredRequests_(anchor,p))pool.push(p);});
    var directColumns=directLongColumns_(data,date,anchor,sharedOrders);
    // Recombine independent direct-trip columns with the common plan scope. All quantity,
    // unique vehicle/driver, fragment and return constraints are enforced by recombine_.
    var nativeSearch=recombine_(data,pool.concat(directColumns.trips.length?[{trips:directColumns.trips}]:[]),anchor,sharedOrders,false,directColumns.trips.length?12000:1200,true);
    nativeSearch.plans.concat(nativeSearch.alternatives||[]).forEach(function(p){if(sameCoveredRequests_(anchor,p))pool.push(p);});
    function solutionKey(p){return JSON.stringify(p.trips.map(function(t){return JSON.stringify([t.mode,t.vehicleId,t.driverId,t.quoteId,t.departureMin,t.costVnd,t.emptyKm,(t.stops||[]).map(function(st){return [st.orderId,st.id,st.qtyCars,st.arrivalMin,st.estimatedArrivalMin];}),t.backhaul&&t.backhaul.returnId]);}).sort());}
    var seen=Object.create(null),comparable=pool.filter(function(p){if(!sameCoveredRequests_(anchor,p))return false;var k=solutionKey(p);if(seen[k])return false;seen[k]=true;return true;});
    var bayBefore=comparable.length,bayScheduled=[],bayLimit=180,bayTried=0,bayRejected=0;
    // Interleave best cost, time and distinct load profiles before scheduling; keep the limit visible.
    var queues=[comparable.slice().sort(function(a,b){return a.summary.costVnd-b.summary.costVnd;}),comparable.slice().sort(function(a,b){return (a.summary.deliveryMakespanMin==null?Infinity:a.summary.deliveryMakespanMin)-(b.summary.deliveryMakespanMin==null?Infinity:b.summary.deliveryMakespanMin)||a.summary.costVnd-b.summary.costVnd;})];
    var shapeSeen=new Set();queues.push(queues[0].filter(function(p){var k=VA_M2_strategyShapeV55_(p.trips);if(shapeSeen.has(k))return false;shapeSeen.add(k);return true;}));
    var baySeen=new Set();for(var bi=0;bayTried<bayLimit&&queues.some(function(q){return bi<q.length;});bi++){queues.forEach(function(q,qi){var p=q[bi];if(!p||bayTried>=bayLimit||baySeen.has(p))return;baySeen.add(p);bayTried++;var fixed=bayPlanV56_(data,date,p,sharedOrders,qi===1?'SERVICE':qi===0?'COST':'BALANCED');if(fixed)bayScheduled.push(fixed);else bayRejected++;});}
    if(!bayScheduled.length)fail_('M2: chưa tìm được lịch xếp dỡ khả thi cho phạm vi đã chọn; giảm phạm vi hoặc kiểm tra ca và năng lực bến.');
    comparable=bayScheduled;
    var costComparisonComplete=comparable.every(function(p){return p.summary.costComplete===true;});
    var objectives=objectivePoints_(comparable),allTimed=objectives.timed,frontier=objectives.front;
    var diverseChoices=VA_M2_diverseChoicesV55_(comparable,frontier,objectives.emptyObjective);
    var rankingPool=frontier.length?frontier:comparable;
    var minCost=Math.min.apply(null,rankingPool.map(function(p){return p.summary.costVnd;}));
    var maxCost=Math.max.apply(null,rankingPool.map(function(p){return p.summary.costVnd;}));
    var minTime=frontier.length?Math.min.apply(null,frontier.map(function(p){return p.summary.deliveryMakespanMin;})):null;
    var maxTime=frontier.length?Math.max.apply(null,frontier.map(function(p){return p.summary.deliveryMakespanMin;})):null;
    function norm(x,a,b){return b===a?0:(x-a)/(b-a);}
    var plans=SCENARIOS.map(function(goal){
      var candidatePool=frontier.length?frontier:comparable;
      // Use bounds from the same timed pool for balanced scoring.
      var lo=goal==='BALANCED'&&frontier.length?Math.min.apply(null,frontier.map(function(p){return p.summary.costVnd;})):minCost;
      var hi=goal==='BALANCED'&&frontier.length?Math.max.apply(null,frontier.map(function(p){return p.summary.costVnd;})):maxCost;
      var useEmpty=objectives.emptyObjective;
      var vector=function(p){var x=p.summary;return [x.costVnd,x.deliveryMakespanMin,x.optimizationEmptyKm];};
      var chosenPoint=diverseChoices[goal];
      var best=chosenPoint.row;
      function score(p){return chosenPoint?chosenPoint.score:p.summary.costVnd;}
      var mode=goal!=='COST'&&!allTimed.length?'COST_FALLBACK_TIME_UNKNOWN':goal;
      return {scenario:goal,trips:best.trips.map(function(t,i){return Object.assign({},t,{tripId:'M2-'+goal+'-'+String(i+1).padStart(3,'0')});}),unserved:best.unserved.slice(),summary:Object.assign({},best.summary,{scenario:goal,costComparisonComplete:costComparisonComplete,objectiveSelection:{objective:mode,costComparisonComplete:costComparisonComplete,objectiveFormula:mode==='COST_FALLBACK_TIME_UNKNOWN'?'MIN_COST_FALLBACK':goal==='COST'?'MIN_SUM_TRIP_COST_VND':goal==='SERVICE'?'MIN_MAX_OUTBOUND_HANDOVER_MIN':(useEmpty?'MIN_TCHEBYCHEFF_COST_TIME_EMPTY':'MIN_WEIGHTED_TCHEBYCHEFF_50_50'),objectiveUnit:mode==='COST_FALLBACK_TIME_UNKNOWN'||goal==='COST'?'VND':goal==='SERVICE'?'MIN_FROM_D0':'DIMENSIONLESS',balanceMethod:goal==='BALANCED'&&allTimed.length?'WEIGHTED_TCHEBYCHEFF_MINMAX_LEX_SUM':null,balanceWeights:goal==='BALANCED'?(useEmpty?{cost:0.5,time:0.5,empty:0.5}:{cost:0.5,time:0.5}):null,emptyObjective:useEmpty,emptyMinKm:useEmpty?chosenPoint.min[2]:null,emptyMaxKm:useEmpty?chosenPoint.max[2]:null,adoptedFrom:best.scenario,comparisonScope:frontier.length?"SAME_DEMAND_RETURNS_AND_KNOWN_ETA":"SAME_DEMAND_RETURNS_ETA_UNAVAILABLE",excludedUnknownTime:comparable.length-allTimed.length,comparableCandidates:comparable.length,timedCandidates:allTimed.length,paretoCandidates:frontier.length,distinctTimedPoints:objectives.points.length,smallBatchSearch:smallSearch.stats,resourceAttempts:resourceSearch.attempts,scheduleAttempts:scheduleAttempts,scheduleAlternatives:schedulePlans.length,multiDaySearch:longSchedule.stats,solverVersion:"V56_HANDLING_BAY_PARETO",baySearch:{before:bayBefore,attempted:bayTried,rejected:bayRejected,feasible:bayScheduled.length,limited:bayBefore>bayTried,scope:"WITHIN_PLAN_KNOWN_BAYS"},diversity:{alternative:chosenPoint.alternative,dominated:chosenPoint.dominated,objectiveGap:chosenPoint.objectiveGap,costDeltaVnd:chosenPoint.costDelta,timeDeltaMin:chosenPoint.timeDelta,emptyDeltaKm:chosenPoint.emptyDelta,distinctCandidates:chosenPoint.distinctCandidates,reference:{costVnd:chosenPoint.reference.summary.costVnd,deliveryMakespanMin:chosenPoint.reference.summary.deliveryMakespanMin,emptyKm:chosenPoint.reference.summary.optimizationEmptyKm},selectionOrder:["COST","SERVICE","BALANCED"],qualityThreshold:null},directLongSearch:directColumns.stats,routePool:poolSearch.stats,nativeSearch:nativeSearch.stats,fullScopeSearch:poolFull?poolFull.stats:null,returnScopeSearch:returnScopeSearch,paretoPoints:frontier.map(function(p){return {costVnd:p.summary.costVnd,deliveryMakespanMin:p.summary.deliveryMakespanMin,deliveryMeanMin:p.summary.deliveryMeanMin,deliveryCarMinutes:p.summary.deliveryCarMinutes,emptyKm:p.summary.optimizationEmptyKm,trips:p.summary.trips};}).sort(function(a,b){return a.costVnd-b.costVnd||a.deliveryMakespanMin-b.deliveryMakespanMin;}),searchStarts:seeds.length+1,smallSplitCapsTested:smallCaps,resourceAlternatives:resourceSearch.plans.length,scopeAnchor:anchor.scenario,splitCapsTested:capList.length>1&&large.some(function(o){return o.qtyCars>capList[1];})?[0].concat(capList.filter(function(n,i){return i>0&&i<4&&n>1;})):[0],costMinVnd:allTimed.length?chosenPoint.min[0]:lo,costMaxVnd:allTimed.length?chosenPoint.max[0]:hi,timeMin:allTimed.length?chosenPoint.min[1]:minTime,timeMax:allTimed.length?chosenPoint.max[1]:maxTime,score:score(best),notGlobalOptimalityProof:true}})};
    });
    // Distinguish identical operational plans from equal displayed objectives. Preserve all three scenario IDs.
    function operationalKey(p){return JSON.stringify(p.trips.map(function(t){var x=Object.assign({},t);delete x.tripId;return JSON.stringify(x);}).sort());}
    plans.forEach(function(p){var m=p.summary.objectiveSelection; m.samePlanAs=plans.filter(function(q){return q!==p&&operationalKey(p)===operationalKey(q);}).map(function(q){return q.scenario;});m.sameObjectivesAs=plans.filter(function(q){return q!==p&&p.summary.costVnd===q.summary.costVnd&&p.summary.deliveryMakespanMin===q.summary.deliveryMakespanMin&&(!objectives.emptyObjective||p.summary.optimizationEmptyKm===q.summary.optimizationEmptyKm);}).map(function(q){return q.scenario;});});
    plans.forEach(function(p){p.decisionHash=hash_([p.scenario,operationalKey(p)]);});
    // Đối chứng FCFS: mỗi yêu cầu một chuyến, phương tiện đầu tiên khả thi; không tối ưu hóa mục tiêu.
    // Giữ các ràng buộc an toàn và khả năng phục vụ. Không đưa BASELINE vào danh sách phương án có thể phê duyệt.
    var baseline=bayPlanV56_(data,date,evaluate_(data,'BASELINE',date,selected),sharedOrders,'COST');
    var manual=bayPlanV56_(data,date,evaluate_(data,'MANUAL_GROUP',date,selected),sharedOrders,'COST');
    plans.forEach(function(p){var h=handoff_(p,src.all.filter(function(o){return !selected||selected.indexOf(o.orderId)>=0;}));p.handoff={ids:h.ids,summary:h.summary,pending:h.pending};});
    var option=SCENARIOS.indexOf(opts.scenario)>=0?opts.scenario:'BALANCED';
    var chosen=plans.find(function(p){return p.scenario===option;});
    var sourceHash=mixed?scopeHash('MIXED',scopeIds,qtyScope):ownHash;
    if(opts.prepareForM3===true){
      if(opts.sourceHash!==sourceHash)fail_('Dữ liệu đã đổi. Tạo phương án lại trước khi chuẩn bị phần đủ xe.');
      var h=chosen.handoff, originalIds=selected||src.all.map(function(o){return o.orderId;});
      if(!h.ids.length)fail_('Chưa có đơn gốc đủ số lượng để chuyển M3.');
      if(h.ids.length>=originalIds.length)fail_('Không có phần đơn thiếu cần tách. Kiểm tra lại phương án.');
      var subset=Object.fromEntries(Object.keys(qtyScope).filter(function(id){return h.ids.indexOf(id)>=0;}).map(function(id){return [id,qtyScope[id]];}));
      var prepared=preview_({planningDate:date,selectedIds:h.ids,scenario:option,allowOutsource:mixed,quantityScope:subset});
      var expected=scopeHash(mixed?'MIXED':'OWN',h.ids.slice().sort(),subset);
      if(prepared.sourceHash!==expected)fail_('Dữ liệu đổi trong khi tính. Tạo lại phương án.');
      if(prepared.selected.summary.unservedCars>0)fail_('Tính lại phần đủ xe vẫn còn thiếu; chọn ít đơn hơn hoặc bổ sung nguồn lực.');
      prepared.preparedFrom={deferredIds:h.pending.map(function(o){return o.id;}),deferredCars:h.summary.deferredCars};
      return prepared;
    }
    return {status:'OK',mode:'PLANNING_SIMULATION',solverVersion:'VA-PATCH-1',transportMode:mixed?'MIXED':'OWN',planningDate:date,recommendationSourceHash:data.sourceHash,sourceHash:sourceHash,
      quantityScope:qtyScope,selectedIds:selected||src.all.map(function(x){return x.orderId;}),
      batches:selection.batches,orders:selection.orders.map(function(row){var o=src.all.find(function(x){return x.orderId===row.id;});return Object.assign({},row,{id:o.orderId,kind:o.kind,originId:o.origin_id,destinationId:o.destination_id,
        originName:label_(data,o.origin_id),destinationName:label_(data,o.destination_id),skuId:o.sku_id,
        qtyCars:o.qtyCars,needBy:o.needBy,priority:o.priority,
        longhaulCandidate:(function(){var a=arc_(data,o.origin_id,o.destination_id,date);return !!(a&&data.drivers.some(function(dr){return String(dr.base_id)===o.origin_id&&Number(dr.max_drive_min_day)>0&&Number(a.drive_min)>Number(dr.max_drive_min_day);}));})(),
        powertrain:String(data.skusById[o.sku_id].powertrain),allowSplit:o.allowSplit});}),
      blocked:src.rejected,alreadyPlanned:src.already,
      resources:{vehicles:data.vehicles.length,drivers:data.drivers.length,quotes:data.carrier_quotes.length,arcs:data.road_arcs.length},
      plans:plans,selected:chosen,baseline:baseline,manualBaseline:manual,
      locations:Object.keys(data.nodesById).map(function(id){var n=data.nodesById[id];return {id:id,name:String(n.name||id),lat:Number(n.latitude),lng:Number(n.longitude)};})
        .concat(Object.keys(data.dealersById).map(function(id){var n=data.dealersById[id];return {id:id,name:String(n.name||id),lat:Number(n.latitude),lng:Number(n.longitude)};})),
      policies:{separateEnergy:data.separateEnergy,deckLayoutsConfigured:Object.keys(data.deckSpecs||{}).length},dataWarnings:dataWarnings,overlapPairs:overlap,
      warnings:['Dữ liệu đường bộ là OD mô phỏng; chưa có GPS/polyline xe lồng.',
        'Sơ đồ xếp tầng dùng vị trí ước tính; không phải kiểm tra tải trục hoặc chứng nhận an toàn. M3 phải xác minh hồ sơ xe lồng.',
        'EV/ICE có thể ghép sơ bộ nếu không bật chính sách tách nguồn năng lượng; việc xếp chung phải qua kiểm tra điều kiện từng xe.',
        '3PL được đề xuất từ báo giá mô phỏng; chưa đặt xe hay xác nhận hãng vận tải.',
        'Cùng phạm vi đơn giao và thu gom để so sánh ba mục tiêu; thời điểm giao nhiều ngày/3PL chưa xác minh. Chi phí chờ theo M3_WAIT_BILLING; tuyến dài dự toán theo ca khai báo; chưa xác minh nghỉ tích lũy, lưu trú, phụ cấp và các khoản ngoài định mức.']};
  }
  // V41: conservative, data-driven screen. Never book a carrier or invent reliability/CO2.
  function outsourceMetricsV41_(p){
    var q=Object.create(null),ret=Object.create(null),ownMinutes=0,ownEmpty=0,known=true,vehicles=new Set(),drivers=new Set(),outsourced=0;
    (p.trips||[]).forEach(function(t){
      (t.stops||[]).forEach(function(st){var id=String(st.orderId);q[id]=(q[id]||0)+Number(st.qtyCars);});
      if(t.backhaul){var id=String(t.backhaul.returnId);ret[id]=(ret[id]||0)+Number(t.backhaul.qtyCars);}
      if(t.mode==='3PL'){outsourced+=Number(t.carCount);return;}
      if(t.vehicleId)vehicles.add(String(t.vehicleId));if(t.driverId)drivers.add(String(t.driverId));
      var end=t.estimatedReturnMin!=null?t.estimatedReturnMin:t.endMin;
      if(end==null||t.departureMin==null||!Number.isFinite(Number(end)-Number(t.departureMin))||Number(end)<Number(t.departureMin)||t.emptyKm==null||!Number.isFinite(Number(t.emptyKm)))known=false;
      else {ownMinutes+=Number(end)-Number(t.departureMin);ownEmpty+=Number(t.emptyKm);}
    });
    var x=p.summary||{},h=p.handoff||{},hs=h.summary||{};
    return {scenario:p.scenario,qty:q,returns:ret,complete:(h.ids||[]).slice().sort(),completeCars:Number(hs.carsServed||0),cars:Number(x.carsServed||0),cost:Number(x.costVnd),costComplete:x.costComplete===true,time:x.deliveryMakespanMin==null?null:Number(x.deliveryMakespanMin),ownMinutes:known?ownMinutes:null,ownEmpty:known?ownEmpty:null,vehicles:vehicles.size,drivers:drivers.size,outsourced:outsourced};
  }
  function coversV41_(a,b){return Object.keys(b.qty).every(function(k){return Number(a.qty[k]||0)>=b.qty[k];})&&Object.keys(b.returns).every(function(k){return Number(a.returns[k]||0)>=b.returns[k];})&&b.complete.every(function(k){return a.complete.indexOf(k)>=0;});}
  function opportunityV41_(own,mix,budget){
    var out=[];
    mix.filter(function(m){return m.outsourced>0&&Number.isFinite(m.cost);}).forEach(function(m){
      // No lost outbound/return service against ANY primary internal option.
      if(!own.length||!own.every(function(a){return coversV41_(m,a);}))return;
      if(budget!==null&&m.cost>budget)return;
      var more=own.every(function(a){return m.completeCars>a.completeCars;});
      if(more){out.push({scenario:m.scenario,reason:'COVERAGE',extraCars:m.completeCars-Math.max.apply(null,own.map(function(a){return a.completeCars;})),costVnd:m.cost});return;}
      // Compare identical demand and returns; do not reward serving fewer orders.
      var peers=own.filter(function(a){return coversV41_(a,m)&&coversV41_(m,a)&&a.completeCars===m.completeCars;});
      if(!peers.length)return;
      var ref=peers.find(function(a){return a.scenario===m.scenario;});if(!ref)return;
      function known(a,b){return [a.cost,b.cost,a.time,b.time,a.ownMinutes,b.ownMinutes,a.ownEmpty,b.ownEmpty].every(function(v){return v!==null&&Number.isFinite(v);});}
      function vals(a){return [a.cost,a.time,a.ownMinutes,a.ownEmpty,a.vehicles,a.drivers];}
      function weak(a,b){return known(a,b)&&vals(a).every(function(v,i){return v<=vals(b)[i];});}
      if(!known(m,ref)||peers.some(function(a){return weak(a,m);}))return; // includes exact equality
      var better=weak(m,ref)&&vals(m).some(function(v,i){return v<vals(ref)[i];});
      // Service trade-off only inside explicit budget, with no additional own resource burden.
      var trade=budget!==null&&m.scenario==='SERVICE'&&m.time<Math.min.apply(null,peers.filter(function(a){return a.time!==null;}).map(function(a){return a.time;}))&&m.ownMinutes<=ref.ownMinutes&&m.ownEmpty<=ref.ownEmpty&&m.vehicles<=ref.vehicles&&m.drivers<=ref.drivers;
      var costTrade=m.scenario==='COST'&&m.cost<Math.min.apply(null,peers.map(function(a){return a.cost;}))&&m.ownMinutes<ref.ownMinutes&&m.ownEmpty<=ref.ownEmpty&&m.vehicles<=ref.vehicles&&m.drivers<=ref.drivers;
      if(!better&&!trade&&!costTrade)return;
      out.push({scenario:m.scenario,reason:better?'PARETO_IMPROVEMENT':trade?'SERVICE_WITHIN_BUDGET':'COST_AND_CAPACITY_TRADEOFF',costDelta:ref.cost-m.cost,timeDelta:ref.time-m.time,ownMinutesDelta:ref.ownMinutes-m.ownMinutes,ownEmptyDelta:ref.ownEmpty-m.ownEmpty,vehiclesDelta:ref.vehicles-m.vehicles,driversDelta:ref.drivers-m.drivers});
    });
    return out;
  }
  function cacheOwnV41_(r){
    if(r&&r.transportMode==='OWN'&&r.sourceHash&&r.plans){try{CacheService.getScriptCache().put('VA_M2_OWN41_'+r.sourceHash,JSON.stringify(r.plans.map(outsourceMetricsV41_)),600);}catch(e){/* fail closed: screen unavailable */}}
  }
  function preview_(options){var r=previewCoreV41_(options);cacheOwnV41_(r);return r;}
  function screenOutsourceV41_(opts){
    opts=opts||{};var hash=String(opts.sourceHash||'');if(!/^[a-f0-9]{64}$/.test(hash))fail_('Thiếu mã kết quả nội bộ.');
    var raw=CacheService.getScriptCache().get('VA_M2_OWN41_'+hash);if(!raw)return {status:'SCREEN_UNAVAILABLE',opportunities:[]};
    var own=JSON.parse(raw),budget=opts.budgetVnd==null||opts.budgetVnd===''?null:Number(opts.budgetVnd);
    if(budget!==null&&(!Number.isSafeInteger(budget)||budget<=0||budget>1e13))return {status:'SCREEN_UNAVAILABLE',opportunities:[]};
    var r=previewCoreV41_({planningDate:opts.planningDate,selectedIds:opts.selectedIds,quantityScope:opts.quantityScope,allowOutsource:true,screenOwnHash:hash});
    if(r.status==='NO_ELIGIBLE_QUOTE')return {status:'NO_ELIGIBLE_QUOTE',opportunities:[]};
    var opportunities=opportunityV41_(own,r.plans.map(outsourceMetricsV41_),budget);
    opportunities.forEach(function(o){o.costComparisonComplete=own.every(function(a){return a.costComplete===true;})&&r.plans.every(function(p){return p.summary.costComplete===true;});});
    return opportunities.length?{status:'OPPORTUNITY',opportunities:opportunities,preview:r}:{status:'NO_BENEFIT',opportunities:[]};
  }
  function recoveryCandidates_(planId,tripId){
    var r=VA_readTable_('m2_plans',{limit:MAX_PLANS});if(r.total>r.rows.length)fail_('Không đọc đủ kế hoạch M2');
    var raw=r.rows.find(function(x){return String(x.plan_id)===String(planId)&&String(x.status)==='PROPOSED_TO_M3';});if(!raw)fail_('Nguồn M2 không hợp lệ');
    var date=localDate_(raw.planning_date),t=JSON.parse(String(raw.trips_json||'[]')).find(function(x){return String(x.tripId)===String(tripId);});if(!t)fail_('Không thấy chuyến M2');
    if(t.mode!=='OWN'||!t.vehicleId||!t.driverId)return {items:[],message:'Chỉ sàng lọc xe nhà nội vùng; chuyến nhiều ngày/3PL cần quy trình riêng.'};
    var mr=VA_readTable_('m3_plans',{limit:300});if(mr.total>mr.rows.length)fail_('Không đọc đủ bản M3');
    if(mr.rows.some(function(x){return String(x.m2_plan_id)===String(planId)&&String(x.status)!=='CANCELLED'&&JSON.parse(String(x.itinerary_json||'[]')).some(function(y){return String(y.tripId)===String(tripId);});}))return {items:[],message:'Chuyến đã lưu/duyệt; không thay phương tiện.'};
    var d=load_(date),orderMap=by_(d.orders,'order_id');
    // Reconstruct only exact original order rows; no default condition/approval for unknown transfer.
    var orders=(t.stops||[]).map(function(st){var o=orderMap[String(st.orderId)];
      if(!o||String(o.status)!=='APPROVED'||!flag_(o.quality_approved)||String(o.origin_id)!==String(t.originId)||String(o.destination_id)!==String(st.id)||String(o.sku_id)!==String(st.skuId)||!(Number(st.qtyCars)>0)||Number(st.qtyCars)>Number(o.qty_cars))return null;
      return {orderId:String(st.orderId),requestId:String(st.requestId||st.orderId),origin_id:String(o.origin_id),destination_id:String(o.destination_id),sku_id:String(o.sku_id),qtyCars:Number(st.qtyCars),condition:String(o.condition||'NORMAL'),quality_approved:true};
    });
    if(!orders.length||orders.some(function(o){return !o;}))return {items:[],message:'Thiếu đơn bán hàng đã xác minh; không tự suy ra yêu cầu điều chuyển.'};
    var back=t.backhaul&&d.returns.find(function(x){return String(x.return_id)===String(t.backhaul.returnId);});
    if(t.backhaul&&(!back||String(back.status)!=='APPROVED'||!flag_(back.quality_approved)))return {items:[],message:'Đơn chiều về chưa đủ căn cứ.'};
    var items=[];
    d.vehicles.forEach(function(v){var vid=String(v.vehicle_id),type=String(v.type_id);if(vid===String(t.vehicleId)||String(v.status)!=='READY'||String(v.base_id)!==String(t.originId)||d.usedVehicles[vid])return;
      var load=buildLoad_(d,type,orders);if(!load)return;
      if(back&&(!buildLoad_(d,type,[{sku_id:String(back.sku_id),qtyCars:Number(back.qty_cars),condition:String(back.condition||'NORMAL'),quality_approved:true,destination_id:String(back.dropoff_id),orderId:String(back.return_id)}])||String(d.skusById[String(back.sku_id)].powertrain)==='BEV'&&!flag_(back.ev_safety_approved)))return;
      d.drivers.forEach(function(dr){var did=String(dr.driver_id);if(String(dr.base_id)!==String(t.originId)||d.usedDrivers[did]&&(did!==String(t.driverId)||String(d.usedDrivers[did])!==String(planId))||String(dr.licensed_types||'').split(',').map(function(x){return x.trim();}).indexOf(type)<0)return;
        var shifts=(d.shiftsByDriver[did]||[]).filter(function(sh){return !(d.maintenanceByVehicle[vid]||[]).some(function(a){return sh.start<a[1]&&a[0]<sh.end;});});
        if(shifts.length)items.push({vehicleId:vid,typeId:type,driverId:did,slots:Number(d.typeById[type].slots),payloadKg:load.payloadKg,shifts:shifts});
      });
    });
    return {items:items.slice(0,12),total:items.length,message:'Ứng viên sơ bộ theo dữ liệu M2: chưa đổi xe, chưa kiểm tra đường API/giờ giao. Cần lập lại và xác nhận phân bổ trước khi duyệt.'};
  }
  return {screenOutsourceV41_:screenOutsourceV41_,recoveryCandidates_:recoveryCandidates_,TABLES:TABLES,PLAN_HEADERS:PLAN_HEADERS,preview_:preview_,date_:date_,hash_:hash_,buildLoad_:buildLoad_,handoff_:handoff_,objectivePoints_:objectivePoints_,balanceScore_:balanceScore_,recombine_:recombine_,overlapPairs_:overlapPairs_};
})();

/** Cài đặt chỉ 1 lần. Không xóa hay ghi đè bảng hiện có. */
function VA_M2_khoiTao(){
  var lock=LockService.getScriptLock();
  if(!lock.tryLock(20000))throw new Error('[M2] Có thao tác khác đang ghi dữ liệu');
  try{
    var ss=VA_db_(),map=ss.getSheetByName('TABLE_MAP'),sh=ss.getSheetByName('M2_Gom_don_Phan_xe');
    if(!map||!sh)throw new Error('[M2] Thiếu TABLE_MAP hoặc tab M2_Gom_don_Phan_xe');
    VA_block_('m1_transfer_requests');  // Chặn lỗi khi M1 chưa khởi tạo.
    VA_block_('WORKFLOW_LINKS');
    var hdr=map.getRange(1,1,1,19).getDisplayValues()[0];
    if(hdr[0]!=='table_id'||hdr[18]!=='refresh_rule')throw new Error('TABLE_MAP không đúng bộ 19 cột');
    var rows=map.getDataRange().getValues(),hits=rows.slice(1).filter(function(r){return String(r[0])==='m2_plans';});
    if(hits.length>1)throw new Error('TABLE_MAP đăng ký m2_plans nhiều lần');
    if(hits.length){
      var b=VA_block_('m2_plans');
      if(JSON.stringify(b.headers)!==JSON.stringify(VA_M2.PLAN_HEADERS)||b.meta.policy!=='EDITABLE_TRANSACTION')
        throw new Error('Bảng m2_plans đã có nhưng header/chính sách ghi khác; dừng để bảo vệ dữ liệu');
      return {status:'OK',created:false,rows:b.count};
    }
    var orphans=sh.getRange(1,1,Math.max(1,sh.getLastRow()),1)
      .createTextFinder('M2_PLANS').matchCase(true).matchEntireCell(true).findAll();
    if(orphans.length)throw new Error('Đã thấy nhãn M2_PLANS nhưng TABLE_MAP chưa đăng ký; cần kiểm tra bảng trước');
    var heads=VA_M2.PLAN_HEADERS, labelRow=sh.getLastRow()+3, headerRow=labelRow+2;
    if(sh.getMaxColumns()<heads.length)sh.insertColumnsAfter(sh.getMaxColumns(),heads.length-sh.getMaxColumns());
    if(sh.getMaxRows()<headerRow+2)sh.insertRowsAfter(sh.getMaxRows(),headerRow+2-sh.getMaxRows());
    sh.getRange(labelRow,1).setValue('M2_PLANS');
    sh.getRange(headerRow,1,1,heads.length).setValues([heads]);
    sh.getRange(headerRow,1,1,heads.length).setFontWeight('bold').setBackground('#e6f7f0');
    var h=headerRow;
    map.appendRow(['m2_plans','M2_Gom_don_Phan_xe','A'+h+':L'+h,'A'+h+':L'+h,
      'A'+(h+1)+':L'+h,h,h+1,h,'A',heads.length,0,'OUTPUT_EMPTY','M2',
      'Phương án chọn cho M3; chưa điều xe','EDITABLE_TRANSACTION','VA_M2_chuyenM3',
      'Ảnh chụp đầu vào và quyết định người dùng','Tìm nhãn M2_PLANS động','Nạp lại khi đầu vào đổi']);
    SpreadsheetApp.flush();
    return {status:'OK',created:true,rows:0};
  }finally{lock.releaseLock();}
}

/** Kiểm tra cấu trúc nguồn; chỉ đọc, không khởi tạo. */
function VA_M2_kiemTraNguon(){
  var names=VA_M2.TABLES.concat(['m2_plans']);
  var out=names.map(function(id){var b=VA_block_(id);return {id:id,rows:b.count,columns:b.headers.length};});
  var result={status:'OK',tables:out};Logger.log(JSON.stringify(result,null,2));return result;
}

/** Chỉ đọc nguồn giá và tình trạng đặt chỗ, không ghi dữ liệu. */
function VA_M2_kiemTraChiPhi(){
  var profiles=VA_readTable_('vehicle_cost_profiles',{limit:100}).rows;
  var vt=VA_readTable_('vehicle_types',{limit:100}).rows.map(function(t){return VA_costRatesV29_(t,profiles);});
  var quotes=VA_readTable_('carrier_quotes',{limit:1000}).rows, constraints=VA_readTable_('carrier_service_constraints',{limit:1000}).rows;
  var out={status:'OK',rates:vt.map(function(t){return {type_id:t.type_id,payload_kg:t.payload_kg,run_vnd_km:t.run_vnd_km,empty_run_vnd_km:t.empty_run_vnd_km,fixed_vnd:t.fixed_vnd,handling_vnd_car:t.handling_vnd_car,waiting_vnd_hour:t.waiting_vnd_hour,rate_basis:t.rate_basis,valid:['run_vnd_km','empty_run_vnd_km','fixed_vnd','handling_vnd_car','waiting_vnd_hour'].every(function(k){return t[k]!==''&&t[k]!=null&&Number.isFinite(Number(t[k]))&&(k==='run_vnd_km'?Number(t[k])>0:Number(t[k])>=0);})};}),
    quotes:quotes.map(function(q){var c=constraints.find(function(x){return String(x.quote_id)===String(q.quote_id);});return {quote_id:q.quote_id,approved:q.approved,charging_unit:q.charging_unit,eligibleSpec:!!VA_quoteSpecV29_(q,c)};}),
    plans:VA_readTable_('m2_plans',{limit:250}).rows.map(function(p){return {plan_id:p.plan_id,status:p.status,planning_date:p.planning_date};})};
  Logger.log(JSON.stringify(out,null,2));return out;
}

/** Chỉ tính thử; mặc định sử dụng ngày của bộ dữ liệu demo. */
function VA_M2_kiemTraTinhToan(){
  var date=Utilities.formatDate(new Date(),'Asia/Ho_Chi_Minh','yyyy-MM-dd'),list=VA_M2.preview_({planningDate:date,listOnly:true});
  var batch=(list.batches||[]).find(function(g){return g.ids.length;});
  if(!batch){var empty={status:'NO_ELIGIBLE_ORDERS',blocked:list.blocked,alreadyPlanned:list.alreadyPlanned,dataWarnings:list.dataWarnings};Logger.log(JSON.stringify(empty,null,2));return empty;}
  var x=VA_M2.preview_({planningDate:date,selectedIds:batch.ids});
  var result={status:'OK',solverVersion:x.solverVersion,orders:x.orders.length,alreadyPlanned:x.alreadyPlanned.length,
    plans:x.plans.map(function(p){return p.summary;}),unserved:x.selected.unserved,dataWarnings:x.dataWarnings,blocked:x.blocked};
  Logger.log(JSON.stringify(result,null,2));return result;
}

function VA_M2_xemTruoc(options) {
  if (options === undefined || options === null) {
    options = {
      planningDate: Utilities.formatDate(new Date(),'Asia/Ho_Chi_Minh','yyyy-MM-dd'), listOnly:true
    };
  }
  return VA_M2.preview_(options);
}

/** Chỉ người có quyền xem và xác nhận phương án. Tách khỏi tên hiển thị hồ sơ. */
function VA_M2_danhGiaThueNgoai(input){return VA_M2.screenOutsourceV41_(input);}

function VA_M2_actor_(forWrite){
  var user=VA_TaiKhoan_current_();
  var prop=PropertiesService.getScriptProperties();
  var list=String(prop.getProperty('M2_PLANNER_EMAILS')||prop.getProperty('M1_APPROVER_EMAILS')||'')
    .toLowerCase().split(',').map(function(x){return x.trim();}).filter(Boolean);
  var allowed=list.indexOf(String(user.email).toLowerCase())>=0;
  if(forWrite&&!allowed)throw new Error('Bạn chưa có quyền chuyển phương án M2. Cấu hình M2_PLANNER_EMAILS.');
  return {id:user.userId,email:user.email,canApprove:allowed};
}

/** Trình duyệt chỉ gửi ngày, mã đơn, kịch bản và mã yêu cầu. Toàn bộ số xe/chi phí được tính lại ở server. */
function VA_M2_chuyenM3(input){
  if(!input||typeof input!=='object')throw new Error('Thiếu yêu cầu chọn phương án');
  var actor=VA_M2_actor_(true),scenario=String(input.scenario||'');
  if(['BALANCED','COST','SERVICE'].indexOf(scenario)<0)throw new Error('Phương án không hợp lệ');
  var date=VA_M2.date_(input.planningDate);
  var key=String(input.requestId||'');
  if(!/^M2SAVE-[a-zA-Z0-9-]{16,100}$/.test(key))throw new Error('Mã thao tác không hợp lệ');
  var hash=String(input.sourceHash||'');
  if(!/^[a-f0-9]{64}$/.test(hash))throw new Error('Mã phiên bản dữ liệu không hợp lệ');
  if(!Array.isArray(input.selectedIds)||!input.selectedIds.length||input.selectedIds.length>72)
    throw new Error('Hãy chọn ít nhất một đơn hợp lệ');
  var select=input.selectedIds.map(String);
  if(new Set(select).size!==select.length||select.some(function(s){return !/^[A-Za-z0-9-]{4,120}$/.test(s);}))
    throw new Error('Danh sách đơn không hợp lệ');
  var budget=input.budgetVnd==null||input.budgetVnd===''?null:Number(input.budgetVnd);
  if(budget!==null&&(!Number.isSafeInteger(budget)||budget<=0||budget>1e13))throw new Error('Ngân sách không hợp lệ');
  var override=String(input.overrideReason||'').trim().replace(/\s+/g,' ');
  if(override.length>240||/^[=+@]/.test(override))throw new Error('Lý do vượt ngân sách không hợp lệ');
  var result=VA_CORE.withMutation_({
    eventType:'M2_PLAN_PROPOSED',sourceModule:'M2',entityType:'m2_plans',entityId:key,
    actorId:actor.id,requestId:key
  },function(){
    var block=VA_block_('m2_plans');
    if(JSON.stringify(block.headers)!==JSON.stringify(VA_M2.PLAN_HEADERS))throw new Error('Bảng m2_plans sai cấu trúc');
    var old=VA_readTable_('m2_plans',{limit:250}).rows.find(function(r){return String(r.request_id)===key;});
    if(old){
      if(String(old.approved_by)!==actor.id)throw new Error('Mã thao tác đã thuộc người khác');
      // Phục hồi trường hợp đã ghi kế hoạch nhưng lỗi trước khi ghi đủ liên kết M1→M2.
      var prior=VA_readTable_('WORKFLOW_LINKS',{limit:6000}).rows;
      var savedTrips=JSON.parse(String(old.trips_json||'[]'));
      var savedIds=Array.from(new Set(savedTrips.reduce(function(acc,t){return acc.concat(t.orderIds||[]);},[]))),savedAllocation=VA_M2_m1Allocation_(savedTrips,JSON.parse(String(old.summary_json||'{}')).decision||{});
      savedIds.forEach(function(id){
        var type=id.indexOf('M1BAL-')===0?'m1_transfer_requests':'orders';
        var exists=prior.find(function(r){return String(r.source_type)===type&&String(r.source_id)===id&&String(r.target_id)===String(old.plan_id);});
        if(!savedAllocation[id]&&prior.some(function(r){return String(r.source_type)===type&&String(r.source_id)===id&&String(r.target_id)!==String(old.plan_id);}))throw new Error('Yêu cầu có liên kết kế hoạch khác');
        if(!exists){
          var l=VA_block_('WORKFLOW_LINKS');
          var line=VA_toRow_(l.headers,{link_id:'LNK-'+Utilities.getUuid(),source_type:type,source_id:id,
            target_type:'m2_plans',target_id:String(old.plan_id),created_at:new Date().toISOString()});
          l.sheet.insertRowsAfter(l.dataEnd,1);
          l.sheet.getRange(l.dataEnd+1,1,1,l.headers.length).setValues([line]);
          prior.push({source_type:type,source_id:id,target_id:String(old.plan_id)});
        }
      });
      return {planId:String(old.plan_id),status:String(old.status),recovered:true};
    }
    var calculated=VA_M2.preview_({planningDate:date,selectedIds:select,scenario:scenario,quantityScope:input.quantityScope,allowOutsource:input.confirmOutsource===true});
    if(calculated.sourceHash!==hash)throw new Error('Dữ liệu đã đổi. Bấm Tính lại phương án trước khi chọn');
    var choice=calculated.selected;
    if(!choice||!choice.trips.length)throw new Error('Chưa có chuyến để chuyển M3');
    if(String(input.decisionHash||'')!==choice.decisionHash)throw new Error('Phương án tính lại khác bản đang xem. Bấm Tính lại và xác nhận lại.');
    var h=VA_M2.handoff_(choice,calculated.orders.filter(function(o){return select.indexOf(o.id)>=0;}).map(function(o){return {orderId:o.id,qtyCars:o.qtyCars};}));
    if(!h.trips.length)throw new Error('Không có tổ hợp chuyến đủ số lượng đã chọn. Bổ sung nguồn lực hoặc chọn lô khác.');
    if(h.pending.length&&input.confirmPartial!==true)throw new Error('Cần xác nhận chỉ chuyển các đơn đã hoàn thành.');
    select=h.ids;choice={summary:h.summary,trips:h.trips,unserved:h.pending};
    if(budget!==null&&choice.summary.costVnd>budget && override.length<10)
      throw new Error('Dự toán vượt ngân sách. Nhập lý do chấp nhận vượt tối thiểu 10 ký tự hoặc chọn phương án khác.');
    if(choice.trips.some(function(t){return !t.orderIds.length ||t.carCount<1;}))throw new Error('Dữ liệu chuyến không hợp lệ');
    // Thay thế hành động điều xe bằng trạng thái lập kế hoạch chờ M3 xác minh.
    var planId='M2P-'+Utilities.getUuid(),now=new Date().toISOString(),allocation=Object.create(null);
    calculated.orders.filter(function(o){return o.kind==='M1'&&select.indexOf(o.id)>=0;}).forEach(function(o){allocation[o.id]=o.qtyCars;});
    VA_M2_m1Allocation_(choice.trips,{m1Allocation:allocation});
    var summary=Object.assign({},choice.summary,{
      decision:{m1Allocation:allocation,budgetVnd:budget,overrideReason:override,selectedIds:select,transportMode:calculated.transportMode,confirmedOutsource:input.confirmOutsource===true,
        currentRouteStatus:'UNVERIFIED',approvedForDispatch:false}
    });
    var rec={plan_id:planId,planning_date:date,scenario:scenario,status:'PROPOSED_TO_M3',
      created_at:now,approved_at:now,approved_by:actor.id,source_hash:hash,request_id:key,
      summary_json:JSON.stringify(summary),trips_json:JSON.stringify(choice.trips),
      unserved_json:JSON.stringify(choice.unserved)};
    var raw=VA_toRow_(block.headers,rec);
    if(raw.some(function(v){return typeof v==='string'&&v.length>44000;}))
      throw new Error('Phương án vượt giới hạn một ô Google Sheets; chia danh sách đơn nhỏ hơn');
    var priorLinks=VA_readTable_('WORKFLOW_LINKS',{limit:6000}).rows;
    if(select.some(function(id){return !allocation[id]&&priorLinks.some(function(l){return ['orders','m1_transfer_requests'].indexOf(String(l.source_type))>=0&&String(l.source_id)===id;});}))throw new Error('Đơn đã có liên kết kế hoạch; tải lại dữ liệu.');
    // 1. Ghi ảnh chụp phương án. Các lần retry cùng requestId sử dụng lại hàng này.
    block.sheet.insertRowsAfter(block.dataEnd,1);
    block.sheet.getRange(block.dataEnd+1,1,1,raw.length).setValues([raw]);
    // 2. Liên kết yêu cầu với kế hoạch để M1 không thể hủy và M2 không lập trùng.
    var all=VA_readTable_('WORKFLOW_LINKS',{limit:6000}).rows;
    select.forEach(function(id){
      var kind=calculated.orders.find(function(o){return o.id===id;}).kind;
      var source=kind==='M1'?'m1_transfer_requests':'orders';
      if(!allocation[id]&&all.some(function(r){return String(r.source_type)===source&&String(r.source_id)===id;}))
        throw new Error('Đơn '+id+' đã có liên kết kế hoạch; tải lại dữ liệu');
      var b=VA_block_('WORKFLOW_LINKS');
      var link=VA_toRow_(b.headers,{link_id:'LNK-'+Utilities.getUuid(),source_type:source,
        source_id:id,target_type:'m2_plans',target_id:planId,created_at:now});
      b.sheet.insertRowsAfter(b.dataEnd,1);
      b.sheet.getRange(b.dataEnd+1,1,1,b.headers.length).setValues([link]);
      all.push({source_type:source,source_id:id});
    });
    return {planId:planId,status:'PROPOSED_TO_M3',summary:summary};
  });
  if(result.status==='ALREADY_APPLIED'){
    var records=VA_readTable_('m2_plans',{limit:250}).rows;
    var saved=records.find(function(r){return String(r.request_id)===key&&String(r.approved_by)===actor.id;});
    if(!saved)throw new Error('Sự kiện đã có nhưng chưa tìm thấy kế hoạch; cần đối soát DATA_EVENTS và m2_plans');
    return {status:'ALREADY_APPLIED',planId:String(saved.plan_id),message:'Phương án đã được lưu trước đó.'};
  }
  return {status:'OK',planId:result.result.planId,
    message:'Đã lưu phương án chờ M3 xác minh. Chưa điều xe hoặc trừ tồn kho.'};
}

/** M3 chỉ dùng kế hoạch được M2 lưu thành công. */
function VA_M2_keHoachChoM3(){
  var r=VA_readTable_('m2_plans',{limit:250});
  return {status:'OK',items:r.rows.filter(function(x){return String(x.status)==='PROPOSED_TO_M3';})
    .map(function(x){return {planId:x.plan_id,planningDate:x.planning_date,scenario:x.scenario,
      sourceHash:x.source_hash,createdBy:x.approved_by,
      summary:JSON.parse(String(x.summary_json||'{}')),
      trips:JSON.parse(String(x.trips_json||'[]'))};})};
}

/** Gemini là Copilot lập kế hoạch: chuyển câu người dùng thành tham số
 * có cấu trúc để người dùng DUYỆT trước khi hệ thống tính lại M2.
 * AI không được tự tạo đơn, chi phí, quota hoặc lệnh vận chuyển.
 */
function VA_M2_AI_hieuYeuCau(input){
  VA_M2_actor_(false);
  var s=String(input&&input.text||'').trim();
  if(s.length<5||s.length>650)throw new Error('Nhập yêu cầu từ 5–650 ký tự');
  var fallback={scenario:/gấp|khẩn|sớm|đúng hạn|nhanh/i.test(s)?'SERVICE':
    /tiết kiệm|rẻ|giảm chi phí|ngân sách/i.test(s)?'COST':'BALANCED',
    selection:/chỉ.*(m1|cân bằng tồn kho)/i.test(s)?'M1_ONLY':
      /chỉ.*(đại lý|đơn bán)/i.test(s)?'ORDERS_ONLY':'ALL',
    budgetVnd:null,requireRoadVerified:false};
  var budget=s.match(/(?:tối đa|ngân sách|không quá)\s*([0-9]+(?:[.,][0-9]+)?)\s*(tỷ|triệu|tr)/i);
  if(budget){var value=Number(budget[1].replace(',','.'))*(budget[2].toLowerCase()==='tỷ'?1e9:1e6);
    if(Number.isSafeInteger(value)&&value>0&&value<=1e13)fallback.budgetVnd=value;}
  var prop=PropertiesService.getScriptProperties();
  var apiKey=String(prop.getProperty('GEMINI_API_KEY')||'');
  var source='RULE_BASED',notes='';
  if(apiKey){
    var model=String(prop.getProperty('GEMINI_MODEL')||'gemini-2.5-flash');
    if(/^[A-Za-z0-9._-]{3,70}$/.test(model)){
      try{
        var prompt='Phân tích yêu cầu lập kế hoạch vận tải ô tô thành phẩm thành JSON. '
          +'Chỉ dùng enum scenario BALANCED/COST/SERVICE, selection ALL/M1_ONLY/ORDERS_ONLY, '
          +'budgetVnd số nguyên đồng VN hoặc null. Không thêm ID, dữ liệu hoặc ngày. '
          +'Không chấp thuận ngoại lệ tải trọng/an toàn. Nếu mơ hồ giữ BALANCED và ALL. '
          +'JSON: {"scenario":"...","selection":"...","budgetVnd":null,"note":"..."}. '
          +'Yêu cầu: '+s;
        var response=UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',{
          method:'post',contentType:'application/json',headers:{'x-goog-api-key':apiKey},
          payload:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],
            generationConfig:{temperature:0,maxOutputTokens:220,responseMimeType:'application/json'}}),
          muteHttpExceptions:true});
        if(response.getResponseCode()>=200&&response.getResponseCode()<300){
          var obj=JSON.parse(response.getContentText());var c=(obj.candidates||[])[0];
          var raw=c&&c.content&&(c.content.parts||[]).map(function(p){return p.text||'';}).join('');
          if(raw){var parsed=JSON.parse(raw);
            if(['BALANCED','COST','SERVICE'].indexOf(parsed.scenario)>=0)fallback.scenario=parsed.scenario;
            if(['ALL','M1_ONLY','ORDERS_ONLY'].indexOf(parsed.selection)>=0)fallback.selection=parsed.selection;
            if(parsed.budgetVnd!==null&&parsed.budgetVnd!==undefined){
              var amount=Number(parsed.budgetVnd);
              if(Number.isSafeInteger(amount)&&amount>0&&amount<=1e13)fallback.budgetVnd=amount;
            }
            notes=String(parsed.note||'').replace(/[\r\n]+/g,' ').slice(0,160);
            source='GEMINI_VERIFIED_FIELDS';
          }
        }
      }catch(e){notes='Dùng phân tích dự phòng do AI chưa phản hồi đúng định dạng.';}
    }
  }
  return {status:'OK',source:source,proposal:fallback,note:notes,
    confirmationRequired:true,message:'Đã phân tích yêu cầu. Kiểm tra các lựa chọn trước khi áp dụng và tính lại.'};
}

/** AI chỉ phân tích số liệu đã tính; nếu không có khóa Gemini, phân tích xác định vẫn hoạt động. */
function VA_M2_AI_soSanh(input){
  VA_M2_actor_(false);
  var opt=input||{},result=VA_M2.preview_(opt),rows=result.plans.map(function(p){return p.summary;});
  if(!rows.length)throw new Error('Không có phương án để so sánh');
  var names={BALANCED:'Cân bằng',COST:'Tiết kiệm',SERVICE:'Giao nhanh'};
  var budget=opt.budgetVnd==null||opt.budgetVnd===''?null:Number(opt.budgetVnd);
  if(budget!==null&&(!Number.isSafeInteger(budget)||budget<=0))throw new Error('Ngân sách không hợp lệ');
  // Đề xuất dựa trên số xe ĐƯỢC BỐ TRÍ, không ưu tiên phương án rẻ chỉ vì bỏ đơn.
  var maxServed=Math.max.apply(null,rows.map(function(x){return x.carsServed;}));
  var comparable=rows.filter(function(x){return x.carsServed===maxServed;});
  var affordable=budget===null?comparable:comparable.filter(function(x){return x.costVnd<=budget;});
  var candidates=affordable.length?affordable:comparable;
  // Do not recommend a dominated comparison-only alternative when its better peer is available.
  var recommendedPool=candidates.filter(function(x){return !(x.objectiveSelection&&x.objectiveSelection.diversity&&x.objectiveSelection.diversity.dominated);});
  if(recommendedPool.length)candidates=recommendedPool;
  candidates.sort(function(a,b){return a.costVnd-b.costVnd||a.trips-b.trips;});
  var recommended=candidates[0],cheapest=comparable.slice().sort(function(a,b){return a.costVnd-b.costVnd;})[0];
  var explanation='';var status='ANALYSIS_RULES';
  var props=PropertiesService.getScriptProperties(),key=String(props.getProperty('GEMINI_API_KEY')||'');
  if(key){
    var model=String(props.getProperty('GEMINI_MODEL')||'gemini-2.5-flash');
    if(/^[a-zA-Z0-9._-]{3,70}$/.test(model))try{
      var prompt='Bạn là AI Copilot ra quyết định M2. Dữ liệu kế hoạch là kết quả thuật toán, KHÔNG tự tính hoặc bịa dữ liệu. '
        +'Hãy chọn 1 scenario nằm trong allowedScenarios (những phương án có mức phục vụ cao nhất và nếu có thể đáp ứng ngân sách). '
        +'Nêu 1 rủi ro quan trọng nhất bằng tiếng Việt, tối đa 18 từ, KHÔNG có số hoặc tuyên bố xe đã được chứng nhận an toàn. '
        +'Chỉ JSON: {"scenario":"BALANCED","riskNote":"..."}. Input: '
        +JSON.stringify({allowedScenarios:candidates.map(function(x){return x.scenario;}),
          plans:rows.map(function(x){return {scenario:x.scenario,carsServed:x.carsServed,carsTotal:x.carsTotal,costVnd:x.costVnd,costComplete:x.costComplete,deliveryMakespanMin:x.deliveryMakespanMin,deliveryMeanMin:x.deliveryMeanMin,emptyKm:x.optimizationEmptyKm,trips:x.trips,backhaulCount:x.backhaulCount,objective:x.objectiveSelection&&x.objectiveSelection.objective,diversity:x.objectiveSelection&&x.objectiveSelection.diversity};}),budgetVnd:budget,roadVerified:false,loadCertified:false});
      var res=UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',{
        method:'post',contentType:'application/json',headers:{'x-goog-api-key':key},
        payload:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],
          generationConfig:{temperature:0.05,maxOutputTokens:140,responseMimeType:'application/json'}}),
        muteHttpExceptions:true});
      if(res.getResponseCode()>=200&&res.getResponseCode()<300){
        var body=JSON.parse(res.getContentText()),c=(body.candidates||[])[0];
        var raw=c&&c.content&&(c.content.parts||[]).map(function(x){return x.text||'';}).join('');
        var parsed=raw?JSON.parse(raw):null;
        if(parsed&&candidates.some(function(x){return x.scenario===parsed.scenario;})){
          recommended=rows.find(function(x){return x.scenario===parsed.scenario;});
          var note=String(parsed.riskNote||'').replace(/[\r\n]+/g,' ').trim();
          if(note.length<=150&&!/[0-9０-９]/.test(note))explanation=note;
          status='GEMINI';
        }
      }
    }catch(e){status='ANALYSIS_RULES';}
  }
  var fmt=function(n){return Math.round(Number(n)||0).toLocaleString('vi-VN');};
  var summary='Đề xuất: '+names[recommended.scenario]+' · bố trí '+recommended.carsServed+'/'+recommended.carsTotal+
    ' xe · dự toán '+fmt(recommended.costVnd)+' đ.';
  var trade='Đánh đổi: '+(recommended.scenario===cheapest.scenario?
    (comparable.every(function(x){return x.costComplete===true;})?'Đây cũng là phương án có tổng chi phí thấp nhất trong các kết quả tìm được.':'Chi phí đã biết thấp nhất; còn khoản mục chưa xác minh.') :
    'Chênh lệch '+fmt(recommended.costVnd-cheapest.costVnd)+' đ so với phương án chi phí thấp nhất.');
  if(budget!==null && recommended.costVnd>budget)
    trade+=' Vượt ngân sách '+fmt(recommended.costVnd-budget)+' đ.';
  var risk='Cần xác minh: '+(explanation||'Bố trí tải từng tầng, tuyến đường bộ, lịch xe dài ngày và xác nhận 3PL.');
  return {status:status,recommendedScenario:recommended.scenario,
    text:[summary,trade,risk].join('\n'),sourceHash:result.sourceHash};
}
function VA_M2_khaoSatXeThayThe(input){VA_M3_quyen_(true);var p=input||{};return VA_M2.recoveryCandidates_(p.planId,p.tripId);}

/** V48 optional schema migration: run once from editor before registering dated returns.
 * Does not create return records, promote simulation-only scenarios or change SPREADSHEET_ID.
 */
function VA_M2_chuanBiDuLieuChieuVeV48(){
  VA_M2_actor_(true);
  var lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw new Error('Đang có thao tác ghi dữ liệu');
  try{
    var db=VA_db_(),ctx=VA_mapContext_(db),b=VA_block_('returns',ctx),m=b.meta,sh=b.sheet;
    var old=['return_id','pickup_id','dropoff_id','sku_id','qty_cars','earliest_min','latest_min','service_min','condition','quality_approved','status'];
    var extra=['ready_date','pickup_deadline_date','return_deadline_date','return_deadline_min','return_unload_min','ev_safety_approved'],all=old.concat(extra);
    if(b.headers.join('|')===all.join('|'))return {status:'OK_ALREADY_READY',range:b.currentRange,rows:b.count};
    if(b.headers.join('|')!==old.join('|'))throw new Error('Cấu trúc returns khác V47; không tự ghi đè');
    if(sh.getMaxColumns()<all.length)throw new Error('Tab nguồn không đủ cột trống; chưa thay đổi dữ liệu');
    var target=sh.getRange(b.headerRow,old.length+1,b.count+1,extra.length),before=target.getValues(),formula=target.getFormulas();
    if(before.some(function(r,i){return r.some(function(x,j){return x!==''&&x!==null||!!formula[i][j];});}))throw new Error('Có dữ liệu/công thức ở vùng mở rộng returns; chưa ghi đè');
    var mapRange=ctx.map.getRange(m.mapRow,3,1,9),prev=mapRange.getValues(),L=VA_colName_(all.length),h=b.headerRow,e=b.dataEnd;
    try{
      sh.getRange(h,old.length+1,1,extra.length).setValues([extra]);
      mapRange.setValues([['A'+h+':'+L+e,'A'+h+':'+L+h,'A'+(h+1)+':'+L+e,h,h+1,e,'A',all.length,b.count]]);SpreadsheetApp.flush();
      var check=VA_block_('returns');if(check.headers.join('|')!==all.join('|')||check.count!==b.count)throw new Error('Kiểm tra phạm vi returns không khớp');
      var result={status:'OK_SCHEMA_ONLY',range:check.currentRange,rows:check.count,added:extra,approvedRecordsCreated:0};Logger.log(JSON.stringify(result));return result;
    }catch(e){sh.getRange(h,old.length+1,1,extra.length).clearContent();mapRange.setValues(prev);SpreadsheetApp.flush();throw e;}
  }finally{lock.releaseLock();}
}

/** V50 one-time setup on the VA SIMULATION workbook only. Do not use for a live fleet.
 * Copies the already declared NS01 scenario into returns (not NS02), no invented demand.
 * No DriveApp, no range hard-coding, no changes to other tables or existing return rows.
 * Idempotent; fails closed if there is not an empty row and separator available.
 */
function VA_M2_chuanBiDuLieuV50(){
  VA_M2_actor_(true);
  var lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw new Error('Đang có thao tác ghi dữ liệu');
  try{
    var ctx=VA_mapContext_(VA_db_()),b=VA_block_('returns',ctx),m=b.meta,sh=b.sheet;
    var src=VA_readTable_('longhaul_return_scenarios',{limit:100}),r=src.rows.find(function(x){return String(x.scenario_id)==='RET-DEMO-NS-01';});
    if(!r||String(r.status)!=='SIMULATION_ONLY'||Number(r.approval_target_sim)!==1||Number(r.active_live)!==0||String(r.origin_id)!=='D03'||String(r.destination_id)!=='F01'||String(r.condition)!=='NORMAL')throw new Error('Thiếu đúng kịch bản V47 NS01 mô phỏng; không tự tạo hàng');
    var q=Number(r.quantity_cars);if(!Number.isSafeInteger(q)||q<=0)throw new Error('Số lượng NS01 không hợp lệ');
    var nodes=VA_readTable_('nodes',{limit:100}).rows,skus=VA_readTable_('skus',{limit:100}).rows;
    var from=nodes.find(function(x){return String(x.node_id)===String(r.origin_id);}),to=nodes.find(function(x){return String(x.node_id)===String(r.destination_id);}),sku=skus.find(function(x){return String(x.sku_id)===String(r.sku_id);});
    if(!from||!to||!sku||String(sku.powertrain)==='BEV'||!(Number(from.handling_cars_hour)>0&&Number(to.handling_cars_hour)>0))throw new Error('Thiếu SKU/năng suất mô phỏng được khai báo');
    var ready=VA_M2.date_(r.ready_date),due=VA_M2.date_(r.deadline_date),id='SIM-'+String(r.scenario_id);
    if(due<ready)throw new Error('Ngày kịch bản không hợp lệ');
    var rec=[id,String(r.origin_id),String(r.destination_id),String(r.sku_id),q,Number(from.open_min),Number(from.close_min),Math.ceil(60*q/Number(from.handling_cars_hour)),String(r.condition),1,'APPROVED',ready,due,due,Number(to.close_min),Math.ceil(60*q/Number(to.handling_cars_hour)),0];
    var old=['return_id','pickup_id','dropoff_id','sku_id','qty_cars','earliest_min','latest_min','service_min','condition','quality_approved','status'],extra=['ready_date','pickup_deadline_date','return_deadline_date','return_deadline_min','return_unload_min','ev_safety_approved'],headers=old.concat(extra),w=b.headers.length;
    if(b.headers.join('|')!==old.join('|')&&b.headers.join('|')!==headers.join('|'))throw new Error('Schema returns khác V47/V50; không ghi đè');
    var existing=VA_readTable_('returns',{limit:6000});if(existing.total>existing.rows.length)throw new Error('Không đọc đủ returns');
    if(existing.rows.some(function(x){return String(x.return_id)===id;})){
      if(w!==headers.length)throw new Error('Mã NS01 đã tồn tại nhưng thiếu schema ngày');
      return {status:'OK_ALREADY_PRESENT',returnId:id,range:b.currentRange,rows:b.count};
    }
    var h=b.headerRow,e=b.dataEnd,row=e+1;
    if(sh.getMaxColumns()<headers.length||sh.getMaxRows()<row+1)throw new Error('Không đủ vùng trống; chưa thay đổi dữ liệu');
    function blank(range){return range.getValues().every(function(rr){return rr.every(function(x){return x===''||x===null;});})&&range.getFormulas().every(function(rr){return rr.every(function(x){return !x;});});}
    var dest=sh.getRange(row,1,1,headers.length),gap=sh.getRange(row+1,1,1,headers.length),expand=sh.getRange(h,old.length+1,b.count+1,extra.length);
    if(!blank(dest)||!blank(gap)||w===old.length&&!blank(expand))throw new Error('Vùng kế tiếp không trống, chưa thay đổi dữ liệu');
    var mapRange=ctx.map.getRange(m.mapRow,3,1,9),prev=mapRange.getValues(),l=VA_colName_(headers.length);
    var noteCell=sh.getRange(row,1),notes='Dữ liệu mô phỏng, sao chép từ longhaul_return_scenarios '+r.scenario_id+'; approval_target_sim=1, active_live=0. Không phải giao dịch hoặc phê duyệt an toàn thật. Cửa sổ lấy hàng theo giờ mở cửa DC, hạn về theo giờ đóng cửa F01; phục vụ ceil(60*q/năng suất khai báo).';
    var sourceMeta=VA_meta_('longhaul_return_scenarios',ctx),sourceNote=ctx.map.getRange(sourceMeta.mapRow,14),priorNote=sourceNote.getValue();
    try{
      if(w===old.length)sh.getRange(h,old.length+1,1,extra.length).setValues([extra]);
      sh.getRange(row,12,1,3).setNumberFormat('@');dest.setValues([rec]);noteCell.setNote(notes);
      sourceNote.setValue('Kịch bản gốc mô phỏng. NS01 có bản sao SIM-RET-DEMO-NS-01 trong returns để chạy M2–M4; không kích hoạt live. NS02 giữ riêng để kiểm thử.');
      mapRange.setValues([['A'+h+':'+l+row,'A'+h+':'+l+h,'A'+(h+1)+':'+l+row,h,h+1,row,'A',headers.length,b.count+1]]);
      SpreadsheetApp.flush();
      var check=VA_block_('returns'),read=VA_readTable_('returns',{limit:6000}),out=read.rows.find(function(x){return String(x.return_id)===id;});
      if(check.headers.join('|')!==headers.join('|')||check.count!==b.count+1||!out||Number(out.qty_cars)!==q||VA_M2.date_(out.ready_date)!==ready||VA_M2.date_(out.return_deadline_date)!==due)throw new Error('Kiểm tra sau ghi không khớp');
      var result={status:'OK_SIMULATION_ONLY',returnId:id,range:check.currentRange,rows:check.count,readyDate:ready,deadline:due,qtyCars:q};Logger.log(JSON.stringify(result));return result;
    }catch(err){dest.clearContent();noteCell.clearNote();if(w===old.length)sh.getRange(h,old.length+1,1,extra.length).clearContent();mapRange.setValues(prev);sourceNote.setValue(priorNote);SpreadsheetApp.flush();throw err;}
  }finally{lock.releaseLock();}
}

/** Read-only diagnostic for the exact 3PL error and declared north-south scenarios. */
function VA_M2_kiemTraDuLieuChieuVe(){
  var rs=VA_readTable_('returns',{limit:6000}),sc=VA_readTable_('longhaul_return_scenarios',{limit:100});
  var result={status:'OK_READ_ONLY',returns:rs.rows.map(function(r){return {returnId:r.return_id,pickup:r.pickup_id,dropoff:r.dropoff_id,qty:r.qty_cars,condition:r.condition,status:r.status,qualityApproved:r.quality_approved,evSafetyApproved:r.ev_safety_approved,readyDate:r.ready_date,deadline:r.return_deadline_date};}),scenarios:sc.rows.map(function(r){return {scenario:r.scenario_id,qty:r.quantity_cars,status:r.status,ready:r.ready_date,deadline:r.deadline_date};}),northSouthDemoPrepared:rs.rows.some(function(r){return String(r.return_id)==='SIM-RET-DEMO-NS-01';})};
  Logger.log(JSON.stringify(result,null,2));return result;
}
