// ===== V47 ORIGINAL SECTION: M4Carbon.js =====
/** MMT1 carbon engine 1.0. Pure functions. All amounts kg CO2e.
 * Methods: GHG Protocol ch.4; GLEC; ECG-VDA 2025.
 * No default coefficient is certified. Caller supplies versioned factors.
 */
var MMT1Carbon = (function () {
  'use strict';
  function assert(v,m){if(!v)throw new Error(m);}
  function num(v,label,optional){
    if(v===null||v===undefined||v===''){if(optional)return null;throw new Error('Thiếu '+label);}
    var n=Number(v);assert(Number.isFinite(n)&&n>=0,'Số không hợp lệ: '+label);return n;
  }
  function energy(rows){
    assert(rows.length>0,'Chưa có năng lượng');
    var seen={},sup={},units={},basis={};
    rows.forEach(function(r){assert(r.id&&!seen[r.id],'Trùng ID năng lượng');seen[r.id]=r;});
    rows.forEach(function(r){if(r.supersedes){assert(seen[r.supersedes]&&r.supersedes!==r.id,'Bản thay thế không hợp lệ');assert(!sup[r.supersedes],'Một bản ghi có nhiều bản thay thế');sup[r.supersedes]=r.id;}});
    Object.keys(seen).forEach(function(id){var visited={},k=id;while(k){assert(!visited[k],'Vòng lặp thay thế');visited[k]=true;k=sup[k];}});
    var active=rows.filter(function(r){return !sup[r.id];});
    active.forEach(function(r){assert(r.basis==='INCREMENTAL'||r.basis==='CUMULATIVE','Lượng đổ thêm không phải tiêu hao');units[r.factorId]=true;basis[r.basis]=true;num(r.quantity,'năng lượng');assert(Number.isFinite(Date.parse(r.at)),'Ngày năng lượng không hợp lệ');});
    assert(Object.keys(units).length===1,'Mỗi hoạt động chỉ dùng một phiên bản hệ số; tách hoạt động khi đổi nhiên liệu/hệ số');
    assert(Object.keys(basis).length===1,'Không trộn lũy kế và phát sinh trong cùng hoạt động');
    active.sort(function(a,b){return a.at.localeCompare(b.at)||a.id.localeCompare(b.id);});
    var quantity=0;
    if(active[0].basis==='INCREMENTAL')quantity=active.reduce(function(s,r){return s+Number(r.quantity);},0);
    else active.forEach(function(r,i){assert(i===0||r.at!==active[i-1].at,'Hai số lũy kế cùng thời điểm');assert(Number(r.quantity)>=quantity,'Lũy kế không được giảm');quantity=Number(r.quantity);});
    return {quantity:quantity,rows:active,factorId:active[0].factorId};
  }
  function factor(f,unit,mode,at){
    assert(f&&f.id,'Thiếu hệ số');assert(f.unit===unit,'Đơn vị hoạt động không khớp hệ số');
    assert((f.modes||[]).indexOf(mode)>=0,'Hệ số không dùng cho phương thức này');
    assert(/^https:\/\//.test(f.sourceUrl||'')&&f.locator&&f.version&&f.geography,'Hệ số thiếu nguồn/trang/phiên bản/địa lý');
    var date=String(at||'').slice(0,10);assert(/^\d{4}-\d{2}-\d{2}$/.test(date),'Thiếu ngày hoạt động');
    assert((!f.validFrom||date>=f.validFrom)&&(!f.validTo||date<=f.validTo),'Hệ số ngoài thời hạn');
    var w=num(f.wtw,'WTW'),t=num(f.ttw,'TTW',true),u=num(f.wtt,'WTT',true);
    assert(t===null||u===null||Math.abs(w-t-u)<=Math.max(0.00001,w*0.001),'WTW khác TTW + WTT');
    return {wtw:w,ttw:t,wtt:u};
  }
  function calculate(a,f,energyRows){
    var q,unit=a.unit,sourceRows=[],formula='';
    assert(['ROAD','RAIL','SEA_CONT','RORO','HUB'].indexOf(a.mode)>=0,'Phương thức không hợp lệ');
    if(a.method==='ENERGY'){
      assert(['L_DIESEL','L_GASOLINE','KWH'].indexOf(unit)>=0,'Đơn vị năng lượng không hợp lệ');
      var e=energy(energyRows||[]);assert(e.factorId===a.factorId,'Hệ số năng lượng khác hoạt động');q=e.quantity;sourceRows=e.rows;
      formula='Tổng tiêu hao hợp lệ × hệ số';
    }else if(a.method==='ROAD_MODEL'){
      assert(a.mode==='ROAD'&&unit==='L_DIESEL','Mô hình L/100 km chỉ dùng đường bộ diesel');
      q=num(a.loadedKm,'km có tải')*num(a.loadedRate,'L/100 km có tải')/100+
        num(a.emptyKm,'km rỗng')*num(a.emptyRate,'L/100 km rỗng')/100;
      // Idle only if supplied, explicitly excluded from rates; otherwise unknown, not silently zero.
      if(a.idleLitres!==null&&a.idleLitres!==undefined&&a.idleLitres!==''){
        assert(a.idleExcluded===true,'Chỉ cộng chạy chờ khi định mức chưa gồm phần này');q+=num(a.idleLitres,'L chạy chờ');
      }
      assert(a.rateBasis,'Thiếu nguồn/giả định định mức');formula='(km tải × định mức tải + km rỗng × định mức rỗng)/100; cộng chờ nếu khai báo';
    }else if(a.method==='ACTIVITY'){
      assert(['TONNE_KM','TEU_KM'].indexOf(unit)>=0,'Đơn vị hoạt động không hợp lệ');
      if(unit==='TEU_KM')assert(a.mode==='SEA_CONT','TEU-km chỉ dùng container biển');
      q=num(a.amount,'tấn hoặc TEU')*num(a.distanceKm,'km');
      assert(a.distanceBasis&&a.allocationBasis,'Thiếu cơ sở cự ly/phân bổ');formula='Khối lượng tấn hoặc TEU phân bổ × km × hệ số';
    }else throw new Error('Phương pháp không hợp lệ');
    var ef=factor(f,unit,a.mode,a.at);
    sourceRows.forEach(function(r){factor(f,unit,a.mode,r.at);});
    return {activityId:a.id,mode:a.mode,method:a.method,quantity:q,unit:unit,
      wtw:q*ef.wtw,ttw:ef.ttw===null?null:q*ef.ttw,wtt:ef.wtt===null?null:q*ef.wtt,
      factorId:f.id,factorVersion:f.version,sourceUrl:f.sourceUrl,locator:f.locator,
      geography:f.geography,formula:formula,energyIds:sourceRows.map(function(r){return r.id;}),
      evidenceIds:[a.evidenceId].concat(sourceRows.map(function(r){return r.evidenceId;})).filter(Boolean),
      classification:'SIMULATION_ESTIMATE',scope:'SIMULATION_ONLY'};
  }
  function manifest(text){
    var ids={};return String(text||'').split(',').map(function(x){
      var v=x.trim().split(':');assert(v.length===2&&/^[A-Za-z0-9_-]{1,60}$/.test(v[0]),'Danh sách chặng: L1:ROAD,H1:HUB,L2:RAIL');
      assert(['ROAD','RAIL','SEA_CONT','RORO','HUB'].indexOf(v[1])>=0&&!ids[v[0]],'Phương thức sai hoặc trùng mã chặng');ids[v[0]]=true;return {id:v[0],mode:v[1]};
    });
  }
  function aggregate(required,results,scope){
    var by={};results.forEach(function(r){assert(!by[r.activityId],'Trùng kết quả chặng');by[r.activityId]=r;});
    var missing=[],transport=0,hub=0,nt=0,nh=0;
    required.forEach(function(a){var r=by[a.id];if(!r||r.mode!==a.mode||r.wtw===null||r.wtw===undefined){missing.push(a.id);return;}
      if(a.mode==='HUB'){hub+=r.wtw;nh++;}else{transport+=r.wtw;nt++;}});
    var tMissing=required.some(function(a){return a.mode!=='HUB'&&missing.indexOf(a.id)>=0;});
    return {knownSubtotalKg:nt+nh?transport+hub:null,transportKnownKg:nt?transport:null,hubKnownKg:nh?hub:null,
      completeTransportKg:nt&&!tMissing?transport:null,
      completeChainKg:scope==='FULL_CHAIN'&&required.some(function(x){return x.mode==='HUB';})&&!missing.length?transport+hub:null,
      missing:missing,calculated:nt+nh,expected:required.length,coverage:required.length?100*(nt+nh)/required.length:null};
  }
  function allocate(total,items){
    num(total,'tổng phát thải');var sum=0,ids={};items.forEach(function(i){assert(i.id&&!ids[i.id],'Trùng/thiếu đối tượng phân bổ');ids[i.id]=true;sum+=num(i.weight,'trọng số');});assert(sum>0,'Tổng trọng số phải > 0');
    return items.map(function(i){return {id:i.id,kg:total*i.weight/sum};});
  }
  function ratio(n,d){return d>0?100*n/d:null;}
  return {num:num,assert:assert,energy:energy,calculate:calculate,manifest:manifest,aggregate:aggregate,allocate:allocate,ratio:ratio};
})();
if(typeof module!=='undefined')module.exports=MMT1Carbon;

// ===== V47 ORIGINAL SECTION: M4.js =====
/**
 * VA Logistics | M4 — dashboard ESG và nhật ký vận hành MÔ PHỎNG.
 * Một file backend M4.gs; sử dụng VA_db_, VA_block_, VA_readTable_,
 * VA_appendRow_, VA_TaiKhoan_current_ từ dự án hiện có.
 * Không có GPS thực, không tạo số CO2/điểm ESG khi thiếu bằng chứng.
 * KHÔNG ghi M1 stock, không phát lệnh điều xe hoặc booking.
 */
var VA_M4 = (function () {
  'use strict';
  var TZ = 'Asia/Ho_Chi_Minh';
  var EVENTS = ['event_id','route_id','trip_id','event_type','occurred_at',
    'location_id','km_total','km_empty','fuel_type','energy_used','energy_unit',
    'cost_vnd','evidence_ref','severity','note','created_at','created_by',
    'request_id','scope'];
  var FACTORS = ['factor_id','fuel_type','unit','kg_co2e_per_unit','source_url',
    'valid_from','valid_to','approved_by','status','updated_at'];
  var KINDS = ['DISPATCHED','CHECKPOINT','DELIVERED','INCIDENT','ACTUALS_RECORDED'];
  // Giữ bảng M4 cũ nếu đủ cột, kể cả thứ tự cột khác nhau.
  // Nếu schema cũ không tương thích, sử dụng bảng VA v2 tách biệt, không ghi đè.
  function activeTable_(name) {
    if (name !== 'm4_events' && name !== 'm4_factors') return name;
    var required = name === 'm4_events' ? EVENTS : FACTORS;
    try {
      var old = VA_block_(name);
      if (old.headers[0] === required[0] &&
          required.every(function (h) { return old.headers.indexOf(h) >= 0; })) {
        return name;
      }
    } catch (e) {
      if (!/Không có TABLE_MAP cho bảng/.test(String(e.message))) throw e;
    }
    return name + '_va_v2';
  }
  // Giá trị mặc định ƯỚC TÍNH (không phải số đo). Có thể đổi trong Script Properties.
  //  - M4_DIESEL_KGCO2E_PER_L: GLEC Framework v3.2 (2025) diesel WTW = 3,4777 kgCO2e/lít (TTW = 2,6726).
  //  - M4_DIESEL_L_PER_KM: mức tiêu thụ giả định của xe đầu kéo chở ô tô (0,38 lít/km) – hãy thay bằng số đo của đội xe.
  function defaults_() {
    var p = PropertiesService.getScriptProperties();
    var ef = Number(p.getProperty('M4_DIESEL_KGCO2E_PER_L')), lpk = Number(p.getProperty('M4_DIESEL_L_PER_KM'));
    return {efKgPerL: ef > 0 ? ef : 3.4777, litersPerKm: lpk > 0 ? lpk : null,
      efSource: 'Tham chiếu diesel WTW 3,4777 kgCO2e/L; chưa xác minh cho mỗi chuyến',
      lpkSource: lpk > 0 ? 'Cấu hình có ghi nguồn' : 'Ưu tiên định mức từng loại xe từ vehicle_types'};
  }
  function number_(v) {if(v===null||v===undefined||v==='')return null;var x=Number(v);return Number.isFinite(x)?x:null;}
  function val_(v){var x=number_(v);return x===null?0:x;}
  function iso_(v){if(v instanceof Date)return v.toISOString();if(!v)return '';var d=new Date(v);return isNaN(d)?'':d.toISOString();}
  function day_(v){if(v instanceof Date)return Utilities.formatDate(v,TZ,'yyyy-MM-dd');
    var s=String(v||'');if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
    var d=new Date(s);return isNaN(d)?'':Utilities.formatDate(d,TZ,'yyyy-MM-dd');}
  function localTime_(v){var s=String(v||'').trim();
    if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s))return iso_(s+':00+07:00');
    return iso_(v);}
  function table_(id,limit){var name=activeTable_(id);try {var r=VA_readTable_(name,{limit:limit||6000});
      if(r.total>r.rows.length)throw new Error('Bảng '+id+' vượt giới hạn đọc');return r.rows;
    }catch(e){if(/Không có TABLE_MAP cho bảng/.test(String(e.message)))return null;throw e;}}
  function parse_(s,other){try{return JSON.parse(String(s||''));}catch(e){return other;}}
  function user_(write){if(!write)return {canWrite:false,id:'',email:''};
    var u=VA_TaiKhoan_current_(),props=PropertiesService.getScriptProperties();
    var emails=String(props.getProperty('M4_OPERATOR_EMAILS')||props.getProperty('M3_APPROVER_EMAILS')||props.getProperty('M2_PLANNER_EMAILS')||props.getProperty('M1_APPROVER_EMAILS')||'')
      .toLowerCase().split(',').map(function(e){return e.trim();}).filter(Boolean);
    var ok=emails.indexOf(String(u.email||'').toLowerCase())>=0;
    if(!ok)throw new Error('Chưa được cấp quyền M4_OPERATOR_EMAILS.');
    return {canWrite:true,id:u.userId,email:u.email};
  }
  function mayWrite_(){try{return user_(true).canWrite;}catch(e){return false;}}
  function place_(id,nodes){var p=nodes[String(id)]||{};var lat=number_(p.latitude),lng=number_(p.longitude);
    return {name:String(p.name||id||'Chưa rõ'),lat:lat,lng:lng};}
  function range_(o){var today=Utilities.formatDate(new Date(),TZ,'yyyy-MM-dd');var a=day_(o&&o.fromDate)||today.slice(0,4)+'-01-01',b=day_(o&&o.toDate)||today;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(a)||!/^\d{4}-\d{2}-\d{2}$/.test(b)||a>b)
      throw new Error('Khoảng ngày báo cáo không hợp lệ');
    if(Number(b.slice(0,4))-Number(a.slice(0,4))>2)throw new Error('Chỉ cho phép báo cáo trong tối đa 3 năm');
    return {from:a,to:b};}
  function factor_(rows,fuel,unit,day){var matches=(rows||[]).filter(function(x){
      return String(x.status)==='ACTIVE_VERIFIED'&&String(x.fuel_type)===fuel&&
        String(x.unit).toUpperCase()===unit&&number_(x.kg_co2e_per_unit)>0&&
        /^https:\/\//.test(String(x.source_url||''))&&String(x.approved_by||'').trim()&&
        (!day_(x.valid_from)||day>=day_(x.valid_from))&&(!day_(x.valid_to)||day<=day_(x.valid_to));
    });
    matches.sort(function(a,b){return day_(b.valid_from).localeCompare(day_(a.valid_from));});
    return matches[0]||null;}
  // Progress is a sequence of manually confirmed milestones, never an interpolated GPS location.
  function milestones_(t){
    var planned=Array.isArray(t.trackingStops)?t.trackingStops:(Array.isArray(t.stops)?t.stops:[]).map(function(s){return {id:s.id,kind:'DELIVERY',orderId:s.orderId,qtyCars:s.qtyCars,arrivalMin:s.arrivalMin};});
    planned=planned.filter(function(x){return x&&String(x.id||'').trim();}).map(function(x){return {id:String(x.id),kind:['DELIVERY','RETURN_PICKUP','RETURN_DEPOT'].indexOf(x.kind)>=0?x.kind:'DELIVERY',orderId:String(x.orderId||''),qtyCars:number_(x.qtyCars),arrivalMin:number_(x.arrivalMin)};});
    // Legacy itineraries: only the explicitly saved final return to origin can be inferred.
    var ids=Array.isArray(t.routePointIds)?t.routePointIds:[],last=String(ids[ids.length-1]||'');
    if(!Array.isArray(t.trackingStops)&&last&&last===String(t.originId)&&planned.length&&planned[planned.length-1].id!==last)planned.push({id:last,kind:'RETURN_DEPOT',orderId:'',qtyCars:null,arrivalMin:null});
    // Consecutive operations at the same place constitute one physical arrival milestone.
    // A later revisit after another location remains a distinct milestone.
    var visits=[];planned.forEach(function(s){
      var prev=visits[visits.length-1];
      if(prev&&prev.id===s.id){
        if(prev.kinds.indexOf(s.kind)<0)prev.kinds.push(s.kind);
        if(s.orderId&&prev.orderIds.indexOf(s.orderId)<0)prev.orderIds.push(s.orderId);
        if(s.kind==='DELIVERY'&&s.qtyCars!==null)prev.qtyCars=(prev.qtyCars===null?0:prev.qtyCars)+s.qtyCars;
      }else visits.push(Object.assign({},s,{kinds:[s.kind],orderIds:s.orderId?[s.orderId]:[],qtyCars:s.kind==='DELIVERY'?s.qtyCars:null}));
    });
    return visits;
  }
  function progress_(t,events){
    var stops=milestones_(t),done=[],started=null,finished=null,ignored=0,last=null,manual=false;
    // Spreadsheet row order breaks ties between identical server timestamps.
    (events||[]).forEach(function(e){
      var k=String(e.event_type),id=String(e.location_id||''),at=iso_(e.occurred_at),note=String(e.note||'');
      if(!at)return;
      if(k==='DISPATCHED'&&!started&&!finished){started=at;if(id===String(t.originId))last={id:id,at:at,kind:'DISPATCHED'};if(note.indexOf('M4_TRACK_V1:')===0)manual=true;}
      else if(k==='CHECKPOINT'){
        var m=/^M4_TRACK_V1:STOP:(\d+)$/.exec(note),next=stops[done.length];
        if(!started||finished||!m||Number(m[1])!==done.length||!next||id!==next.id){ignored++;return;}
        manual=true;done.push({id:id,at:at,kind:next.kind});last=done[done.length-1];
      }else if(k==='DELIVERED'&&!finished){finished=at;if(note==='M4_TRACK_V1:COMPLETE')manual=true;}
    });
    return {stops:stops,confirmed:done,startedAt:started||'',finishedAt:finished||'',lastConfirmed:last,nextIndex:done.length,ignoredLegacy:ignored,manualTimeline:manual};
  }
  function trackingView_(t,events,nodes){
    var p=progress_(t,events);
    p.stops=p.stops.map(function(s,i){return Object.assign({},s,place_(s.id,nodes),{index:i,confirmedAt:p.confirmed[i]?p.confirmed[i].at:''});});
    if(p.lastConfirmed)p.lastConfirmed=Object.assign({},p.lastConfirmed,place_(p.lastConfirmed.id,nodes));
    return p;
  }
  function overview_(){
    var plans=table_('m3_plans',300)||[],events=table_('m4_events',10000)||[],nodes=Object.create(null),by=Object.create(null),out=[];
    (table_('nodes',2000)||[]).forEach(function(r){nodes[String(r.node_id)]=r;});
    (table_('dealers',2000)||[]).forEach(function(r){nodes[String(r.dealer_id)]=r;});
    events.filter(function(e){return String(e.scope)==='SIMULATION_ONLY';}).forEach(function(e){var k=String(e.route_id)+'|'+String(e.trip_id);(by[k]||(by[k]=[])).push(e);});
    plans.filter(function(p){return String(p.status)==='APPROVED_SIMULATION_FOR_M4';}).forEach(function(p){var ts=parse_(p.itinerary_json,[]);if(!Array.isArray(ts))return;ts.forEach(function(t){var es=(by[String(p.m3_id)+'|'+String(t.tripId)]||[]).slice().sort(function(a,b){return iso_(a.occurred_at).localeCompare(iso_(b.occurred_at));});var v=trackingView_(t,es,nodes);if(v.lastConfirmed)out.push({routeId:String(p.m3_id),tripId:String(t.tripId),vehicleId:String(t.vehicleId||''),location:v.lastConfirmed,completed:!!v.finishedAt,confirmed:v.nextIndex,total:v.stops.length});});});
    // Trang chủ chỉ hiện mốc mới nhất của mỗi xe, tránh nhân bản xe theo các chuyến lịch sử.
    var latest=Object.create(null);out.forEach(function(t){var k=t.vehicleId||t.routeId+'|'+t.tripId;if(!latest[k]||t.location.at>latest[k].location.at)latest[k]=t;});
    return Object.keys(latest).map(function(k){return latest[k];});
  }
  function dashboard_(options){
    var span=range_(options),rawPlans=table_('m3_plans',300)||[],rawM2=table_('m2_plans',300)||[],
      rawEvents=table_('m4_events',10000),rawFactors=table_('m4_factors',500),
      rawNodes=table_('nodes',2000)||[],rawDealers=table_('dealers',2000)||[],
      rawVehicles=table_('vehicles',200)||[],rawTypes=table_('vehicle_types',100)||[];
    var eventReady=rawEvents!==null, factorReady=rawFactors!==null;
    var setup=eventReady&&factorReady, operator=mayWrite_();
    var approvalCounts={approved:0,drafts:0,outsidePeriod:0};
    rawEvents=rawEvents||[];rawFactors=rawFactors||[];
    var nodes=Object.create(null);rawNodes.forEach(function(r){nodes[String(r.node_id)]=r;});
    rawDealers.forEach(function(r){nodes[String(r.dealer_id)]=r;});
    var vehicleBy=Object.create(null),typeBy=Object.create(null);
    rawVehicles.forEach(function(v){vehicleBy[String(v.vehicle_id)]=v;});
    rawTypes.forEach(function(t){typeBy[String(t.type_id)]=t;});
    function rateForTrip_(trip){
      // liters_100km: bảng master mô phỏng, phân biệt xe lồng C8/C6/C5/C3.
      var v=vehicleBy[String(trip.vehicleId||'')]||{};
      var ty=typeBy[String(v.type_id||trip.typeId||'')]||{};
      var l=number_(ty.litres_100km);
      if(l!==null&&l>0&&l<=200)return {litersPerKm:l/100,source:'VEHICLE_TYPE_SIMULATED_RATE'};
      return {litersPerKm:DEF.litersPerKm,source:DEF.litersPerKm?'CONFIG_OVERRIDE':'UNKNOWN'};
    }
    var eventsByTrip=Object.create(null);
    rawEvents.filter(function(e){return String(e.scope)==='SIMULATION_ONLY';}).forEach(function(e){
      var k=String(e.route_id)+'|'+String(e.trip_id);
      (eventsByTrip[k]||(eventsByTrip[k]=[])).push(e);
    });
    var m2Dates=Object.create(null);rawM2.forEach(function(r){m2Dates[String(r.plan_id)]=day_(r.planning_date);});
    var DEF=defaults_();
    var seenTrip=Object.create(null),trips=[],alerts=[];
    var plannedCostTotal=0,plannedCostKnown=0,plannedKmTotal=0,plannedKmKnown=0;
    rawPlans.forEach(function(p){if(String(p.status)==='APPROVED_SIMULATION_FOR_M4')approvalCounts.approved++;else if(String(p.status)==='NEEDS_VERIFICATION')approvalCounts.drafts++;});
    rawPlans.filter(function(p){return String(p.status)==='APPROVED_SIMULATION_FOR_M4';})
      .forEach(function(plan){
        var date=m2Dates[String(plan.m2_plan_id)]||day_(plan.approved_at)||span.from;
        // Kỳ báo cáo dựa vào ngày kế hoạch M2; thời gian duyệt M3 vẫn lưu riêng.
        var approvedDay=day_(plan.approved_at);
        if(date<span.from||date>span.to){approvalCounts.outsidePeriod++;return;}
        // Tách riêng số DỰ TOÁN M3 với số ĐÃ GHI NHẬN M4.
        var summary=parse_(plan.summary_json,{});
        var estimateCost=number_(summary.costVnd);
        var estimateKm=number_(summary.kmEstimated);
        if(estimateCost!==null&&estimateCost>=0){plannedCostTotal+=estimateCost;plannedCostKnown++;}
        if(estimateKm!==null&&estimateKm>=0){plannedKmTotal+=estimateKm;plannedKmKnown++;}
        var legs=parse_(plan.itinerary_json,[]);
        if(!Array.isArray(legs))return;
        legs.forEach(function(t){
          var key=String(plan.m3_id)+'|'+String(t.tripId||'');
          if(!t.tripId||seenTrip[key])return;seenTrip[key]=true;
          var events=(eventsByTrip[key]||[]).slice().sort(function(a,b){return iso_(a.occurred_at).localeCompare(iso_(b.occurred_at));});
          function last_(field){for(var i=events.length-1;i>=0;i--)if(events[i][field]!==''&&events[i][field]!==null&&events[i][field]!==undefined)return events[i][field];return null;}
          var started=events.find(function(e){return e.event_type==='DISPATCHED';});
          var delivered=events.filter(function(e){return e.event_type==='DELIVERED';}).slice(-1)[0];
          var tracking=trackingView_(t,events,nodes);
          var hasStarted=!!tracking.startedAt||!!tracking.finishedAt;
          var stops=Array.isArray(t.stops)?t.stops:[];
          var finalStop=stops.length?stops[stops.length-1]:null;
          var originId=String(t.originId||''),destinationId=String(finalStop&&finalStop.id||'');
          var fuel=String(last_('fuel_type')||''),unit=String(last_('energy_unit')||'').toUpperCase();
          var energy=number_(last_('energy_used'));
          var energyEvent=events.filter(function(e){return e.energy_used!==''&&e.energy_used!==null&&e.energy_used!==undefined;}).slice(-1)[0];
          var evidenceDay=day_(energyEvent&&energyEvent.occurred_at)||approvedDay||span.from;
          var factor=fuel&&unit&&energy!==null?factor_(rawFactors,fuel,unit,evidenceDay):null;
          var co2=factor?energy*Number(factor.kg_co2e_per_unit):null;
          var kmTotal=number_(last_('km_total')),kmEmpty=number_(last_('km_empty')),
            cost=number_(last_('cost_vnd'));
          if(kmTotal!==null&&kmEmpty!==null&&kmEmpty>kmTotal)alerts.push({type:'DATA',tripId:String(t.tripId),text:'Km chạy rỗng lớn hơn tổng km, cần đối soát.'});
          if(energy!==null&&!factor)alerts.push({type:'CO2',tripId:String(t.tripId),text:'Chưa có hệ số phát thải ACTIVE_VERIFIED phù hợp năng lượng/đơn vị/ngày.'});
          if(!delivered&&hasStarted)alerts.push({type:'STATUS',tripId:String(t.tripId),text:'Chuyến chưa có sự kiện bàn giao/POD.'});
          // ƯỚC TÍNH CO2e: dùng khi chưa có năng lượng thực tế × hệ số xác minh.
          var plannedKm=number_(t.km),plannedEmpty=number_(t.emptyKm);
          var returnMetric=t.returnMetric||null,cycleEvidence=null;
          if(returnMetric&&tracking.finishedAt&&tracking.startedAt&&tracking.confirmed.length===tracking.stops.length&&tracking.stops.length&&tracking.stops[tracking.stops.length-1].id===originId){
            cycleEvidence=events.filter(function(e){return String(e.event_type)==='ACTUALS_RECORDED'&&iso_(e.occurred_at)>=tracking.finishedAt&&String(e.evidence_ref||'').trim()&&VA_returnKmV50_(e.km_total)!==null&&VA_returnKmV50_(e.km_empty)!==null&&Number(e.km_total)>0&&Number(e.km_empty)<=Number(e.km_total);}).slice(-1)[0]||null;
          }
          var kmBasis=kmTotal!==null?kmTotal:plannedKm;
          var co2Est=null,co2Basis='NONE';
          if(co2!==null){co2Est=co2;co2Basis='MEASURED';}
          else if(kmBasis!==null&&kmBasis>0){
            var r=rateForTrip_(t);
            // Không sử dụng lít/km cho rail/sea hoặc khi thiếu định mức loại xe.
            if(r.litersPerKm!==null&&r.litersPerKm>0&&String(t.kind||'ROAD')==='ROAD'){
              co2Est=kmBasis*r.litersPerKm*DEF.efKgPerL;
              co2Basis=(kmTotal!==null?'ESTIMATE_ACTUAL_KM':'ESTIMATE_PLANNED_KM')+'_'+r.source;
            }else alerts.push({type:'CO2',tripId:String(t.tripId),
              text:'Thiếu định mức nhiên liệu theo loại xe hoặc chặng không phải đường bộ; không tính CO₂e bằng L/km chung.'});
          }
          trips.push({routeId:String(plan.m3_id),tripId:String(t.tripId),routeKind:t.kind||null,vehicleId:String(t.vehicleId||''),carrierId:String(t.carrierId||''),carrierName:String(t.carrierName||''),quoteId:String(t.quoteId||''),trackingMode:t.kind==='3PL_QUOTE'?'MANUAL_SIMULATION_NOT_CONNECTED':'MANUAL_SIMULATION',
            lastOrderId:(Array.isArray(t.stops)&&t.stops.length)?String(t.stops[t.stops.length-1].orderId||''):'',
            plannedArrivalMin:(Array.isArray(t.stops)&&t.stops.length)?number_(t.stops[t.stops.length-1].arrivalMin):null,
            plannedKm:plannedKm,plannedEmptyKm:plannedEmpty,returnMetric:returnMetric,returnCycleEmptyKm:cycleEvidence?Number(cycleEvidence.km_empty):null,returnCycleEvidence:cycleEvidence?String(cycleEvidence.evidence_ref):null,co2EstKg:co2Est,co2Basis:co2Basis,
            co2PerCarKg:(co2Est!==null&&val_(t.carCount)>0)?co2Est/val_(t.carCount):null,
            originId:originId,destinationId:destinationId,origin:place_(originId,nodes),
            destination:place_(destinationId,nodes),status:delivered?'DELIVERED':hasStarted?'IN_TRANSIT':'APPROVED_NOT_DISPATCHED',
            tracking:tracking,
            plannedStops:stops.map(function(s){return {id:String(s.id||''),name:place_(s.id,nodes).name,lat:place_(s.id,nodes).lat,lng:place_(s.id,nodes).lng};}),
            selectedOptionId:String(t.optionId||''),
            planDate:date,approvedAt:iso_(plan.approved_at),startedAt:started?iso_(started.occurred_at):'',
            deliveredAt:delivered?iso_(delivered.occurred_at):'',cars:val_(t.carCount),kmTotal:kmTotal,
            kmEmpty:kmEmpty,fuelType:fuel,energyUsed:energy,energyUnit:unit,co2Kg:co2,
            costVnd:cost,factorRef:factor?String(factor.factor_id):'',
            pod:delivered?String(delivered.evidence_ref||''):'',
            routeSource:String(t.routeSource||'NO_PERSISTED_GEOMETRY'),geometryEncoding:String(t.geometryEncoding||''),geometry:String(t.geometry||''),geometrySegments:Array.isArray(t.geometrySegments)?t.geometrySegments.filter(function(x){return typeof x==='string';}):[],
            routePoints:(t.routePointIds||[]).map(function(id){return place_(id,nodes);}),
            incidents:events.filter(function(e){return e.event_type==='INCIDENT';}).length,
            energyAt:energyEvent?iso_(energyEvent.occurred_at):''});
        });
      });
    var completed=trips.filter(function(t){return t.status==='DELIVERED';});
    var active=trips.filter(function(t){return t.status==='IN_TRANSIT';});
    var emissions=trips.filter(function(t){return t.co2Kg!==null;});
    var fuelTrips=trips.filter(function(t){return t.fuelType==='DIESEL'&&t.energyUnit==='L'&&t.energyUsed>0&&t.kmTotal!==null;});
    var kmTrips=trips.filter(function(t){return t.kmTotal!==null&&t.kmEmpty!==null&&t.kmTotal>0&&t.kmEmpty<=t.kmTotal;});
    var costTrips=trips.filter(function(t){return t.costVnd!==null;});
    var totalCo2=emissions.reduce(function(s,t){return s+t.co2Kg;},0);
    var estimated=trips.filter(function(t){return t.co2EstKg!==null;});
    var totalCo2Est=estimated.reduce(function(s,t){return s+t.co2EstKg;},0);
    var planPair=trips.filter(function(t){return t.plannedKm!==null&&t.plannedKm>0&&t.plannedEmptyKm!==null&&t.plannedEmptyKm<=t.plannedKm;});
    var carsEst=estimated.reduce(function(s,t){return s+(t.cars||0);},0);
    // Tạo tháng cho TOÀN BỘ kỳ báo cáo, không chỉ năm đầu tiên.
    var months=[],startYm=span.from.slice(0,7),endYm=span.to.slice(0,7);
    for(var y=Number(span.from.slice(0,4));y<=Number(span.to.slice(0,4));y++){
      for(var m=1;m<=12;m++){
        var mon=y+'-'+('0'+m).slice(-2);
        if(mon<startYm||mon>endYm)continue;
        var observed=emissions.filter(function(t){return day_(t.energyAt).slice(0,7)===mon;});
        var estM=estimated.filter(function(t){var d=t.co2Basis==='MEASURED'?day_(t.energyAt):t.planDate;return String(d).slice(0,7)===mon;});
        months.push({month:mon,kgCO2e:observed.length?observed.reduce(function(s,t){return s+t.co2Kg;},0):null,
          kgCO2eEst:estM.length?estM.reduce(function(s,t){return s+t.co2EstKg;},0):null});
      }
    }
    var corridorsBy=Object.create(null);
    trips.forEach(function(t){var key=t.originId+'>'+t.destinationId;
      var p=corridorsBy[key]||(corridorsBy[key]={origin:t.origin.name,destination:t.destination.name,tripCount:0,co2Kg:0,co2Covered:0,co2EstKg:0});
      if(t.co2EstKg!==null)p.co2EstKg+=t.co2EstKg;
      p.tripCount++;if(t.co2Kg!==null){p.co2Covered++;p.co2Kg+=t.co2Kg;}
    });
    // Đúng hạn: so thời điểm DELIVERED (giờ Việt Nam, tính từ 00:00 ngày kế hoạch) với hạn giao
    // (orders.deadline_min) của đơn ở điểm giao CUỐI của chuyến. Chỉ tính khi đủ cả hai dữ kiện.
    var ordersBy=Object.create(null);
    (table_('orders',2000)||[]).forEach(function(o){ordersBy[String(o.order_id)]=o;});
    var otN=0,otOk=0;
    trips.forEach(function(t){
      t.onTime=null;
      // Click timestamp today is not simulated delivery time for a historical plan.
      if(t.tracking&&t.tracking.manualTimeline)return;
      if(!t.deliveredAt||!t.lastOrderId||!ordersBy[t.lastOrderId])return;
      var dl=number_(ordersBy[t.lastOrderId].deadline_min);if(dl===null||!(dl>0))return;
      var ms=Date.parse(t.deliveredAt),base=Date.parse(t.planDate+'T00:00:00+07:00');
      if(!isFinite(ms)||!isFinite(base))return;
      var deliveredMin=Math.round((ms-base)/60000);
      t.deliveredMin=deliveredMin;t.deadlineMin=dl;t.onTime=deliveredMin<=dl;otN++;if(t.onTime)otOk++;
    });
    var onTimeRate=otN?100*otOk/otN:null;
    var kpis={totalApproved:trips.length,activeTrips:active.length,completedTrips:completed.length,
      co2Tonnes:emissions.length?totalCo2/1000:null,
      co2EstimateTonnes:estimated.length?totalCo2Est/1000:null,
      co2EstimateCoverage:trips.length?100*estimated.length/trips.length:null,
      co2MeasuredTrips:emissions.length,
      co2PerCarKg:carsEst>0?totalCo2Est/carsEst:null,
      emptyKmPlannedRatio:planPair.length?100*planPair.reduce(function(s,t){return s+t.plannedEmptyKm;},0)/planPair.reduce(function(s,t){return s+t.plannedKm;},0):null,
      plannedTotalKm:plannedKmKnown?plannedKmTotal:null,
      assumptions:{efKgPerL:DEF.efKgPerL,efSource:DEF.efSource,litersPerKm:DEF.litersPerKm,lpkSource:DEF.lpkSource},
      emissionCoverage:trips.length?100*emissions.length/trips.length:null,
      fuelKmPerLiter:fuelTrips.length?fuelTrips.reduce(function(s,t){return s+t.kmTotal;},0)/fuelTrips.reduce(function(s,t){return s+t.energyUsed;},0):null,
      emptyKmRatio:kmTrips.length?100*kmTrips.reduce(function(s,t){return s+t.kmEmpty;},0)/kmTrips.reduce(function(s,t){return s+t.kmTotal;},0):null,
      costVnd:costTrips.length?costTrips.reduce(function(s,t){return s+t.costVnd;},0):null,
       plannedCostVnd:plannedCostKnown?plannedCostTotal:null,
       plannedKm:plannedKmKnown?plannedKmTotal:null,
      incidents:trips.reduce(function(s,t){return s+t.incidents;},0),onTimeRate:onTimeRate,onTimeDenominator:otN};
    var ownReturn=trips.filter(function(t){return !!t.vehicleId&&!t.quoteId&&(!t.routeKind||t.routeKind==='ROAD');});
    kpis.returnKpiPlanned=VA_returnKpiV50_(ownReturn.map(function(t){return t.returnMetric||{baselineKm:null,actualKm:null};}),'M3_APPROVED_PLAN');
    // Only the same completed/recorded trips are in both numerator and denominator.
    // Own-road trips have no empty outbound legs in M3; full-cycle empty km is the return empty km.
    var measuredReturn=ownReturn.filter(function(t){return t.returnMetric&&VA_returnKmV50_(t.returnMetric.baselineKm)!==null&&t.returnCycleEmptyKm!==null;});
    kpis.returnKpiRecorded=VA_returnKpiV50_(measuredReturn.map(function(t){return {baselineKm:t.returnMetric.baselineKm,actualKm:t.returnCycleEmptyKm};}),'M4_RECORDED_CYCLE_VS_M3_PLANNED_COUNTERFACTUAL');
    kpis.returnKpiRecorded.eligibleTrips=ownReturn.length;
    var podCovered=completed.filter(function(t){return !!t.pod;}).length;
    if(!setup)alerts.unshift({type:'SETUP',tripId:'M4',text:'Chưa khởi tạo hai bảng m4_events và m4_factors. Chạy VA_M4_khoiTao một lần.'});
    return {status:'OK',data:{generatedAt:new Date().toISOString(),scope:'SIMULATION_ONLY',
      canWrite:eventReady&&operator,needsSetup:!setup,fromDate:span.from,toDate:span.to,
      trackingSetup:{eventReady:eventReady,factorReady:factorReady,operator:operator,approvalCounts:approvalCounts},
      kpis:kpis,indicators:{E:{value:kpis.emissionCoverage!==null&&kpis.emissionCoverage>0?kpis.emissionCoverage:kpis.co2EstimateCoverage},S:{value:null},G:{value:completed.length?100*podCovered/completed.length:null}},
      monthly:months,corridors:Object.keys(corridorsBy).map(function(k){return corridorsBy[k];}),
       trips:trips,alerts:alerts,
       factorCount:rawFactors.filter(function(r){return String(r.status)==='ACTIVE_VERIFIED'&&
         number_(r.kg_co2e_per_unit)>0&&/^https:\/\//.test(String(r.source_url||''))&&
         String(r.approved_by||'').trim();}).length,
       quality:{eventCount:rawEvents.filter(function(e){return String(e.scope)==='SIMULATION_ONLY';}).length,
         energyTripCount:trips.filter(function(t){return t.energyUsed!==null&&t.energyUsed>0;}).length,
         emissionsTripCount:emissions.length,plannedCostSource:plannedCostKnown,
         plannedKmSource:plannedKmKnown,
         eventTable:activeTable_('m4_events'),factorTable:activeTable_('m4_factors')}
    }};
  }
  function save_(p){
    var u=user_(true);
    try{VA_block_(activeTable_('m4_events'));}catch(e){throw new Error('Chưa khởi tạo M4; chạy VA_M4_khoiTao. '+e.message);}
    var rid=String(p&&p.requestId||'');if(!/^M4EV-[A-Za-z0-9-]{16,100}$/.test(rid))throw new Error('Mã thao tác không hợp lệ');
    var eventType=String(p.eventType||'');if(KINDS.indexOf(eventType)<0)throw new Error('Loại sự kiện không hợp lệ');
    var routeId=String(p.routeId||''),tripId=String(p.tripId||'');
    if(!/^M3P-[0-9a-f-]{36}$/i.test(routeId)||!tripId)throw new Error('Chưa chọn chuyến M3 hợp lệ');
    var plans=table_('m3_plans',300)||[],plan=plans.find(function(r){return String(r.m3_id)===routeId&&String(r.status)==='APPROVED_SIMULATION_FOR_M4';});
    if(!plan)throw new Error('Kế hoạch chưa được M3 xác nhận mô phỏng');
    var trips=parse_(plan.itinerary_json,[]),trip=Array.isArray(trips)&&trips.find(function(t){return String(t.tripId)===tripId;});if(!trip)throw new Error('Chuyến không thuộc kế hoạch M3');
    var trackingEvent=['DISPATCHED','CHECKPOINT','DELIVERED'].indexOf(eventType)>=0;
    if(trackingEvent&&p.trackingAction!==true)throw new Error('Xác nhận xuất bến, điểm dừng và hoàn tất từ bảng tiến độ M4.');
    var when=trackingEvent?new Date().toISOString():localTime_(p.occurredAt);if(!when)throw new Error('Thời gian không hợp lệ');
    var km=number_(p.kmTotal),empty=number_(p.kmEmpty),energy=number_(p.energyUsed),cost=number_(p.costVnd);
    if([km,empty,energy,cost].some(function(x){return x!==null&&(x<0||x>1e12);})||(km!==null&&empty!==null&&empty>km))throw new Error('Số liệu km, năng lượng hoặc chi phí không hợp lệ');
    var fuel=String(p.fuelType||''),unit=String(p.energyUnit||'').toUpperCase();
    if(fuel&&!['DIESEL','GASOLINE','ELECTRICITY'].includes(fuel))throw new Error('Loại năng lượng không hợp lệ');
    if(energy!==null&&(!fuel||unit!==(fuel==='ELECTRICITY'?'KWH':'L')))throw new Error('Đơn vị năng lượng không khớp');
    var evidence=String(p.evidenceRef||'').trim(),note=String(p.note||'').trim();
    if(evidence.length>170||note.length>400||/^\s*[=+@]/.test(evidence)||/^\s*[=+@]/.test(note))throw new Error('Nội dung chứng từ/ghi chú không hợp lệ');
    if(eventType==='DELIVERED'&&!evidence)throw new Error('Cần mã POD khi ghi nhận bàn giao');
    var severity=String(p.severity||'');if(eventType==='INCIDENT'&&(!note||['LOW','MEDIUM','HIGH'].indexOf(severity)<0))throw new Error('Sự cố cần mô tả và mức độ');
    var existing=table_('m4_events',10000)||[];
    if(existing.some(function(e){return String(e.request_id)===rid&&String(e.route_id)===routeId&&String(e.trip_id)===tripId&&String(e.event_type)===eventType}))return {status:'ALREADY_SAVED',message:'Sự kiện đã ghi trước đó, không tạo bản trùng.'};
    // Kiểm tra số lũy kế không được giảm theo thời gian trong một chuyến.
    var relevant=existing.filter(function(e){return String(e.route_id)===routeId&&String(e.trip_id)===tripId&&String(e.scope)==='SIMULATION_ONLY';})
      .sort(function(a,b){return iso_(a.occurred_at).localeCompare(iso_(b.occurred_at));});
    if(relevant.length&&when<iso_(relevant[relevant.length-1].occurred_at))throw new Error('Không được ghi sự kiện ngược thời gian so với bản ghi mới nhất');
    function latest_(key){for(var i=relevant.length-1;i>=0;i--)if(relevant[i][key]!==''&&relevant[i][key]!==null)return number_(relevant[i][key]);return null;}
    [['km_total',km],['km_empty',empty],['cost_vnd',cost]].forEach(function(pair){var prev=latest_(pair[0]);if(prev!==null&&pair[1]!==null&&pair[1]+1e-7<prev)throw new Error('Số lũy kế '+pair[0]+' không được giảm');});
    if(relevant.some(function(e){return String(e.event_type)==='DELIVERED';})&&['DISPATCHED','DELIVERED','CHECKPOINT'].indexOf(eventType)>=0)throw new Error('Chuyến đã bàn giao; không thể quay lại trạng thái đang vận chuyển');
    var eventId=rid,location=String(p.locationId||'').slice(0,85);
    if(trackingEvent){
      var progress=progress_(trip,relevant),step='';
      if(eventType==='DISPATCHED'){
        if(progress.startedAt||progress.finishedAt)throw new Error('Chuyến đã xuất bến hoặc hoàn tất. Tải lại tiến độ.');
        if(!trip.originId||location!==String(trip.originId))throw new Error('Điểm xuất bến không khớp kế hoạch M3');
        note='M4_TRACK_V1:DISPATCH';step='D';
      }else if(eventType==='CHECKPOINT'){
        if(!progress.startedAt||progress.finishedAt)throw new Error('Chuyến chưa xuất bến hoặc đã hoàn tất');
        var idx=p.stopIndex,next=progress.stops[progress.nextIndex];
        if(!Number.isInteger(idx)||idx!==progress.nextIndex||!next||location!==next.id)throw new Error('Mốc không đúng thứ tự hoặc đã được xác nhận. Tải lại tiến độ.');
        note='M4_TRACK_V1:STOP:'+idx;step='S'+idx;
      }else{
        if(!progress.startedAt||progress.finishedAt||!progress.stops.length||progress.nextIndex!==progress.stops.length)throw new Error('Cần xác nhận tất cả điểm dừng trước khi hoàn tất chuyến');
        if(location!==progress.stops[progress.stops.length-1].id)throw new Error('Điểm hoàn tất không khớp mốc cuối');
        note='M4_TRACK_V1:COMPLETE';step='F';
      }
      // Deterministic ID + VA_appendRow_ script lock: two concurrent clicks cannot append the same milestone twice.
      eventId='M4STEP-'+routeId+'-'+tripId+'-'+step;
    }
    var rec={event_id:eventId,route_id:routeId,trip_id:tripId,event_type:eventType,occurred_at:when,
      location_id:location,km_total:km===null?'':km,km_empty:empty===null?'':empty,
      fuel_type:fuel,energy_used:energy===null?'':energy,energy_unit:unit,cost_vnd:cost===null?'':cost,
      evidence_ref:evidence,severity:severity,note:note,created_at:new Date().toISOString(),
      created_by:u.id,request_id:rid,scope:'SIMULATION_ONLY'};
    try{VA_appendRow_(activeTable_('m4_events'),rec);}catch(e){
      if(/Trùng ID/.test(String(e.message)))return {status:'ALREADY_SAVED',message:'Sự kiện đã ghi trước đó.'};throw e;
    }
    return {status:'OK',message:'Đã ghi nhật ký M4 dạng mô phỏng. Không cập nhật M1 hoặc điều xe thực.'};
  }
  function analyze_(o){var d=dashboard_(o).data,k=d.kpis;
    var observations=[];
    if(k.totalApproved===0)observations.push('Chưa có chuyến M3 được phê duyệt mô phỏng trong kỳ.');
    else{
      if(k.co2EstimateTonnes!==null)observations.push('CO₂e ước tính '+k.co2EstimateTonnes.toFixed(2)+' tấn ('+(k.co2PerCarKg===null?'—':k.co2PerCarKg.toFixed(0))+' kg/xe), dùng định mức từng loại xe và hệ số diesel WTW tham chiếu; cần thay bằng tiêu hao thực tế.');
      if(k.emissionCoverage===null||k.emissionCoverage<100)observations.push('Chỉ '+(k.emissionCoverage===null?'0':k.emissionCoverage.toFixed(1))+'% chuyến có dữ liệu CO₂e có hệ số xác minh; ưu tiên bổ sung năng lượng và hệ số nguồn.');
      if(k.emptyKmRatio!==null&&k.emptyKmRatio>0)observations.push('Tỷ lệ chạy rỗng ghi nhận '+k.emptyKmRatio.toFixed(1)+'%; rà soát ghép chiều về ở M2/M3 trước khi kết luận khả năng giảm.');
      if(k.incidents>0)observations.push('Có '+k.incidents+' sự cố được ghi nhận; rà soát nhật ký từng chuyến trước khi đánh giá an toàn.');
      if(k.completedTrips===0)observations.push('Chưa có chuyến có POD hoàn tất; chưa thể kết luận hiệu quả giao nhận thực tế.');
    }
    var fallback=observations.slice(0,3).join('\n')||'Chưa có tín hiệu bất thường có căn cứ trong bộ số liệu hiện có.';
    var key=String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY')||'');
    if(!key)return {status:'RULE_BASED',text:fallback};
    try{
      var model=String(PropertiesService.getScriptProperties().getProperty('GEMINI_MODEL')||'gemini-2.5-flash');
      if(!/^[A-Za-z0-9._-]{3,70}$/.test(model))return {status:'RULE_BASED',text:fallback};
      var prompt='Bạn là trợ lý phân tích logistics mô phỏng. Chỉ dùng JSON; không suy ra GPS, giảm CO2, điểm ESG hay chứng từ chưa có. Nêu tối đa 2 insight ngắn (<=75 từ) có số liệu và hành động. JSON: '+
        JSON.stringify({kpis:k,scope:d.scope,alerts:d.alerts.slice(0,5)});
      var resp=UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{
        method:'post',contentType:'application/json',headers:{'x-goog-api-key':key},
        payload:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0.1,maxOutputTokens:230}}),muteHttpExceptions:true});
      if(resp.getResponseCode()!==200)return {status:'RULE_BASED',text:fallback};
      var body=JSON.parse(resp.getContentText()),parts=body.candidates&&body.candidates[0]&&body.candidates[0].content&&body.candidates[0].content.parts||[];
      var answer=parts.map(function(x){return x.text||'';}).join('').trim();
      return answer&&answer.length<900?{status:'OK',text:answer}:{status:'RULE_BASED',text:fallback};
    }catch(e){return {status:'RULE_BASED',text:fallback};}
  }
  return {EVENTS:EVENTS,FACTORS:FACTORS,activeTable_:activeTable_,dashboard_:dashboard_,save_:save_,analyze_:analyze_,overview_:overview_};
})();

/** Chạy một lần. Chỉ tạo thêm M4 tables; không ghi đè M1/M2/M3. */
function VA_M4_khoiTao(){
  var lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw new Error('M4 đang được khởi tạo');
  try{
    var db=VA_db_(),map=db.getSheetByName('TABLE_MAP');if(!map)throw new Error('Thiếu TABLE_MAP');
    var tab=db.getSheetByName('M4_Theo_doi_ESG')||db.insertSheet('M4_Theo_doi_ESG');
    var defs=[{name:VA_M4.activeTable_('m4_events'),heads:VA_M4.EVENTS},{name:VA_M4.activeTable_('m4_factors'),heads:VA_M4.FACTORS}],created=[];
    defs.forEach(function(def){
      var old=map.getDataRange().getValues().slice(1).filter(function(r){return String(r[0])===def.name;});
      if(old.length>1)throw new Error('Trùng TABLE_MAP cho '+def.name);
      if(old.length){var b=VA_block_(def.name);
        var missing=def.heads.filter(function(h){return b.headers.indexOf(h)<0;});
        if(missing.length)throw new Error('Bảng '+def.name+' thiếu các cột bắt buộc: '+missing.join(', '));
        return;
      }
      var labels=tab.getRange(1,1,Math.max(1,tab.getLastRow()),1)
        .createTextFinder(def.name.toUpperCase()).matchEntireCell(true).matchCase(true).findAll();
      if(labels.length)throw new Error('Có nhãn '+def.name+' nhưng chưa đăng ký; kiểm tra thủ công');
      var row=tab.getLastRow()+3,header=row+2;
      if(tab.getMaxColumns()<def.heads.length)tab.insertColumnsAfter(tab.getMaxColumns(),def.heads.length-tab.getMaxColumns());
      if(tab.getMaxRows()<header+2)tab.insertRowsAfter(tab.getMaxRows(),header+2-tab.getMaxRows());
      tab.getRange(row,1).setValue(def.name.toUpperCase());
      tab.getRange(header,1,1,def.heads.length).setValues([def.heads]).setFontWeight('bold').setBackground('#e7f7ef');
      var last=VA_colName_(def.heads.length),loc='A'+header+':'+last+header;
      map.appendRow([def.name,tab.getName(),loc,loc,'A'+(header+1)+':'+last+header,
        header,header+1,header,'A',def.heads.length,0,'OUTPUT_EMPTY','M4',
        def.heads===VA_M4.EVENTS?'Nhật ký tiến độ mô phỏng':'Hệ số có nguồn do người dùng xác nhận',
        'EDITABLE_TRANSACTION','VA_M4_ghiSuKien','Dữ liệu kiểm chứng M4',
        def.name.toUpperCase(),'Giữ lịch sử']);
      created.push(def.name);
    });
    SpreadsheetApp.flush();var result={status:'OK',created:created};Logger.log(JSON.stringify(result));return result;
  }finally{lock.releaseLock();}
}
function VA_M4_dashboard(input){return VA_M4.dashboard_(input||{});}
function VA_M4_ghiSuKien(input){if(!input)return {status:'NEEDS_WEBAPP',message:'Ghi sự kiện từ giao diện M4.'};return VA_M4.save_(input);}
function VA_M4_AI_nhanDinh(input){return VA_M4.analyze_(input||{});}
function VA_M4_kiemTra(){var r=VA_M4.dashboard_({fromDate:'2026-01-01',toDate:'2026-12-31'});
  var out={status:r.status,needsSetup:r.data.needsSetup,approved:r.data.kpis.totalApproved,
    trips:r.data.trips.length,factors:r.data.factorCount,
    quality:r.data.quality,plannedCostVnd:r.data.kpis.plannedCostVnd,
    alerts:r.data.alerts.slice(0,4)};
  Logger.log(JSON.stringify(out,null,2));return out;}

/** Chỉ đọc: chẩn đoán dữ liệu bàn giao M3 -> M4; không gọi VIETMAP. */
function VA_M4_kiemTraTheoDoi(input){
  var data=VA_M4.dashboard_(input||{fromDate:'2026-01-01',toDate:'2026-12-31'}).data;
  var report={version:'M4_MILESTONE_MAP_V15',canWrite:data.canWrite,trackingSetup:data.trackingSetup,
    eventTable:data.quality.eventTable,trips:data.trips.map(function(t){return {routeId:t.routeId,tripId:t.tripId,vehicleId:t.vehicleId,status:t.status,
      planDate:t.planDate,routeSource:t.routeSource,geometryEncoding:t.geometryEncoding,geometryChars:t.geometry.length,
      geometrySegments:t.geometrySegments.length,milestones:t.tracking.stops.length,confirmed:t.tracking.nextIndex,
      lastConfirmed:t.tracking.lastConfirmed?t.tracking.lastConfirmed.id:null};})};
  Logger.log(JSON.stringify(report,null,2));return report;
}

/** Chỉ đọc: kiểm tra M4 đang dùng bảng nào và bảng cũ có bao nhiêu dòng. */
function VA_M4_kiemTraCauTruc() {
  var types = [
    {name:'m4_events', required:VA_M4.EVENTS},
    {name:'m4_factors', required:VA_M4.FACTORS}
  ];
  var result = types.map(function (x) {
    var old;
    try {
      old = VA_block_(x.name);
    } catch (e) {
      if (!/Không có TABLE_MAP cho bảng/.test(String(e.message))) throw e;
      old = null;
    }
    return {
      logicalTable:x.name,
      actualTable:VA_M4.activeTable_(x.name),
      previousRows:old?old.count:0,
      previousHeaders:old?old.headers:[],
      missingRequired:old?x.required.filter(function(h){return old.headers.indexOf(h)<0;}):[]
    };
  });
  Logger.log(JSON.stringify(result,null,2));
  return result;
}

/**
 * Chạy 1 lần (tùy chọn): nạp hệ số diesel GLEC v3.2 (WTW 3,4777 kgCO2e/lít) vào m4_factors
 * để CO₂e ĐO ĐẠC (năng lượng thực tế × hệ số) hoạt động ngay. Không ghi đè hàng đã có.
 * Điện/xăng phụ thuộc lưới/nhiên liệu từng nơi nên KHÔNG nạp mặc định – tự nhập kèm nguồn.
 */
function VA_M4_napHeSoMacDinh() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('Đang có thao tác ghi khác');
  try {
    var table = VA_M4.activeTable_('m4_factors');
    var rows = VA_readTable_(table, {limit: 500}).rows;
    var has = rows.some(function (r) {
      return String(r.fuel_type) === 'DIESEL' && String(r.status) === 'ACTIVE_VERIFIED';
    });
    if (has) return {status: 'OK', created: 0, message: 'Đã có hệ số DIESEL hợp lệ.'};
    VA_appendRow_(table, {
      factor_id: 'FAC-DIESEL-GLEC32-WTW', fuel_type: 'DIESEL', unit: 'L', kg_co2e_per_unit: 3.4777,
      source_url: 'https://www.smartfreightcentre.org/en/our-programs/global-logistics-emissions-council/',
      valid_from: '2025-01-01', valid_to: '', approved_by: 'SYSTEM_DEFAULT_GLEC_V3_2',
      status: 'ACTIVE_VERIFIED', updated_at: new Date().toISOString()
    });
    return {status: 'OK', created: 1, message: 'Đã nạp hệ số diesel GLEC v3.2 (WTW).'};
  } finally { lock.releaseLock(); }
}

/** VA DEMO – OPTIONAL GPS SOURCE. This reads only a separate optional telemetry sheet;
 *  it does NOT create/fabricate GPS signals and does not change existing M4 KPIs.
 *  VA_GPS_FEED headers: vehicle_id, trip_id, route_id, lat, lng, recorded_at, source
 *  Source value GPS_PROVIDER_VERIFIED needs a real authenticated provider integration;
 *  a manually-entered row remains TEST_FEED regardless of its label in this prototype.
 */
function VA_M4_docViTriGPS() {
  var book=VA_db_(),tab=book.getSheetByName('VA_GPS_FEED');
  if(!tab)return {status:'NOT_CONNECTED',positions:[],message:'Chưa có nguồn GPS. Theo dõi theo mốc xác nhận tại M4.'};
  var last=tab.getLastRow(),width=Math.min(30,tab.getLastColumn());
  if(last<2||width<5)return {status:'EMPTY',positions:[]};
  var rows=tab.getRange(Math.max(2,last-1999),1,Math.min(last-1,2000),width).getValues();
  var hdr=tab.getRange(1,1,1,width).getValues()[0].map(function(x){return String(x||'').trim().toLowerCase();});
  var required=['vehicle_id','trip_id','route_id','lat','lng','recorded_at','source'];
  if(required.some(function(k){return hdr.indexOf(k)<0;}))
    return {status:'BAD_SCHEMA',positions:[],message:'VA_GPS_FEED thiếu trường bắt buộc.'};
  function get(row,key){var pos=hdr.indexOf(key);return pos<0?'':row[pos];}
  var latest=Object.create(null),now=Date.now();
  rows.forEach(function(row){
    var lat=Number(get(row,'lat')),lng=Number(get(row,'lng')),
      ts=get(row,'recorded_at'),time=ts instanceof Date?ts.getTime():Date.parse(String(ts||''));
    if(!isFinite(lat)||!isFinite(lng)||lat<7||lat>24||lng<101||lng>111||!isFinite(time))return;
    if(time>now+5*60000||time<now-7*86400000)return;
    var vehicleId=String(get(row,'vehicle_id')||''),tripId=String(get(row,'trip_id')||''),
      routeId=String(get(row,'route_id')||'');
    if(!vehicleId||!tripId||!routeId)return;
    var key=vehicleId+'|'+tripId+'|'+routeId;
    if(!latest[key]||time>latest[key]._time){
      latest[key]={vehicleId:vehicleId,tripId:tripId,routeId:routeId,lat:lat,lng:lng,
        recordedAt:new Date(time).toISOString(),source:String(get(row,'source')||'TEST_FEED'),_time:time};
    }
  });
  var positions=Object.keys(latest).map(function(k){var p=latest[k];delete p._time;return p;}).slice(0,200);
  return {status:'FEED_AVAILABLE',positions:positions,
    note:'Nguồn do bên triển khai khai báo; muốn chứng minh GPS trực tiếp cần kết nối và xác thực thiết bị/nhà cung cấp.'};
}


// ===== V47 ORIGINAL SECTION: M4ESG.js =====
/** MMT1 M4 ESG v3 — append-only application journal. Google Sheets owner can edit;
 * this is an audit trail, NOT a tamper-proof or independently assured database.
 * Existing project remains SIMULATION_ONLY. No automatic promotion to real data.
 */
var MMT1ESG = (function(){
  'use strict';
  var SHEET='MMT1_M4_ESG_V3';
  var HEAD=['event_id','kind','entity_key','route_id','trip_id','actor_id','recorded_at','previous_hash','payload_json','record_hash'];
  function A(v,m){if(!v)throw new Error(m);}
  function hash(x){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,String(x)).map(function(b){return ('0'+(b&255).toString(16)).slice(-2);}).join('');}
  function actor(review){
    var u=VA_TaiKhoan_current_(),p=PropertiesService.getScriptProperties();
    var key=review?'M4_REVIEWER_EMAILS':'M4_OPERATOR_EMAILS';
    var raw=p.getProperty(key)||(!review?(p.getProperty('M3_APPROVER_EMAILS')||p.getProperty('M2_PLANNER_EMAILS')||p.getProperty('M1_APPROVER_EMAILS')):'')||'';
    A(raw.toLowerCase().split(',').map(function(x){return x.trim();}).indexOf(String(u.email).toLowerCase())>=0,'Chưa được cấp quyền '+key);
    return {id:u.userId,email:u.email};
  }
  function access(){var o=false,r=false;try{actor(false);o=true;}catch(e){}try{actor(true);r=true;}catch(e){}return {operator:o,reviewer:r};}
  function safe(x,max,required){var s=String(x===undefined||x===null?'':x).trim();A(s.length<=(max||400)&&(!required||s),'Nội dung trống hoặc quá dài');A(!/^[=+@\-\t\r]/.test(s),'Nội dung không được bắt đầu bằng ký hiệu công thức');return s;}
  function id(x){var s=safe(x,100,true);A(/^[A-Za-z0-9_.:-]+$/.test(s),'Mã chỉ gồm chữ, số, _, -, ., :');return s;}
  function stamp(x){var s=String(x||'');A(/(?:Z|[+-]\d{2}:\d{2})$/.test(s)&&Number.isFinite(Date.parse(s)),'Thời gian phải có múi giờ');return new Date(s).toISOString();}
  function day(x,optional){if(!x&&optional)return '';A(/^\d{4}-\d{2}-\d{2}$/.test(String(x))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x,'Ngày không hợp lệ');return x;}
  function url(x){var s=safe(x,1000,true);A(/^https:\/\/[^\s]+$/.test(s),'Cần liên kết HTTPS');return s;}
  function key(kind,route,trip,entity){return [kind,route||'',trip||'',entity].join('|');}
  function journal(){
    var s=VA_db_().getSheetByName(SHEET);if(!s)return {ready:false,rows:[],latest:{}};
    var values=s.getDataRange().getValues();A(JSON.stringify(values[0])===JSON.stringify(HEAD),'Sai cấu trúc '+SHEET);
    A(values.length<=20001,'Nhật ký vượt 20.000 dòng; cần lưu trữ/phân trang');
    var latest={},seen={},rows=values.slice(1).filter(function(r){return r[0];}).map(function(r){
      A(!seen[r[0]],'Trùng event_id nhật ký');seen[r[0]]=true;
      A(hash(r.slice(0,9).join('\n'))===r[9],'Nhật ký đã thay đổi ngoài ứng dụng: '+r[0]);
      A(String(r[7]||'')===(latest[r[2]]?latest[r[2]].hash:''),'Chuỗi phiên bản không hợp lệ');
      var o={eventId:String(r[0]),kind:String(r[1]),key:String(r[2]),routeId:String(r[3]),tripId:String(r[4]),actor:String(r[5]),at:String(r[6]),data:JSON.parse(r[8]),hash:String(r[9])};latest[o.key]=o;return o;
    });return {ready:true,rows:rows,latest:latest};
  }
  function find(j,kind,r,t,i){return j.latest[key(kind,r,t,i)]||null;}
  function entries(j,kind,r,t){return Object.keys(j.latest).map(function(k){return j.latest[k];}).filter(function(e){return e.kind===kind&&(r===undefined||e.routeId===r)&&(t===undefined||e.tripId===t);});}
  function append(j,kind,r,t,i,p,u,request,expected){
    var k=key(kind,r,t,i),old=j.latest[k];A((old?old.hash:'')===(expected||''),'Dữ liệu đã đổi hoặc mã đã tồn tại. Tải lại trước khi sửa.');
    var body=JSON.stringify(p);A(body.length<40000,'Hồ sơ quá lớn');
    var values=[request,kind,k,r||'',t||'',u.id,new Date().toISOString(),old?old.hash:'',body];values.push(hash(values.join('\n')));
    var s=VA_db_().getSheetByName(SHEET);s.getRange(s.getLastRow()+1,1,1,HEAD.length).setNumberFormat('@').setValues([values]);
    return {status:'OK',message:'Đã lưu hồ sơ mô phỏng; giữ lịch sử phiên bản.',hash:values[9]};
  }
  function plan(route,trip){
    var r=VA_readTable_('m3_plans',{limit:300});A(r.total<=300,'Quá nhiều kế hoạch M3');
    var p=r.rows.find(function(x){return String(x.m3_id)===route&&String(x.status)==='APPROVED_SIMULATION_FOR_M4';});A(p,'Chưa có kế hoạch M3 đã duyệt');
    var t=JSON.parse(p.itinerary_json||'[]').find(function(x){return String(x.tripId)===trip;});A(t,'Chuyến không thuộc kế hoạch');
    return {row:p,trip:t,hash:hash(JSON.stringify([String(p.m3_id),String(p.created_by),String(p.approved_by),String(p.source_hash),String(p.itinerary_json),String(p.verification_json)]))};
  }
  function dependencyHash(j,target){
    if(target.kind!=='ACTIVITY')return '';
    return hash(entries(j,'ENERGY',target.routeId,target.tripId).filter(function(e){return e.data.activityId===target.data.id;}).map(function(e){return e.hash;}).sort().join('|'));
  }
  function approved(j,target){
    if(!target)return false;var rev=find(j,'REVIEW',target.routeId,target.tripId,target.key);
    return !!(rev&&rev.data.targetHash===target.hash&&rev.data.decision==='APPROVED'&&rev.actor!==target.actor&&rev.data.contextHash===dependencyHash(j,target));
  }
  function evidenceOk(j,r,t,eid){return approved(j,find(j,'EVIDENCE',r,t,eid));}
  function normalize(kind,p,j,r,t,u){
    var n=MMT1Carbon.num;
    if(kind==='FACTOR'){
      A(!find(j,'FACTOR','','',p.id),'Hệ số đã tồn tại; dùng ID phiên bản mới để giữ lịch sử phép tính');
      var f={id:id(p.id),unit:String(p.unit),modes:String(p.modes).split(',').map(function(x){return x.trim();}),
        wtw:n(p.wtw,'WTW'),ttw:n(p.ttw,'TTW',true),wtt:n(p.wtt,'WTT',true),sourceUrl:url(p.sourceUrl),locator:safe(p.locator,300,true),
        version:safe(p.version,100,true),geography:safe(p.geography,100,true),validFrom:day(p.validFrom,true),validTo:day(p.validTo,true),
        includesEmpty:p.includesEmpty===true,includesDaf:p.includesDaf===true,limitations:safe(p.limitations,800,true),scope:'SIMULATION_ONLY'};
      A(f.modes.length&&f.modes.every(function(m){return ['ROAD','RAIL','SEA_CONT','RORO','HUB'].indexOf(m)>=0;}),'Sai phương thức');
      A(['L_DIESEL','L_GASOLINE','KWH','TONNE_KM','TEU_KM'].indexOf(f.unit)>=0,'Sai đơn vị');
      A(!f.validFrom||!f.validTo||f.validFrom<=f.validTo,'Thời hạn đảo ngược');
      A(f.ttw===null||f.wtt===null||Math.abs(f.wtw-f.ttw-f.wtt)<=Math.max(0.00001,f.wtw*0.001),'WTW khác TTW + WTT');return f;
    }
    if(kind==='MANIFEST'){
      var m={id:'CHAIN',stages:MMT1Carbon.manifest(p.stages),scope:p.scope,description:safe(p.description,500,true)};
      A(['TRANSPORT_ONLY','FULL_CHAIN'].indexOf(m.scope)>=0,'Sai phạm vi');A(m.stages.length<=100,'Tối đa 100 chặng');
      A(m.stages.some(function(x){return x.mode!=='HUB';}),'Thiếu chặng vận tải');
      A(m.scope!=='FULL_CHAIN'||m.stages.some(function(x){return x.mode==='HUB';}),'Toàn chuỗi cần khai báo hub');
      var existing=entries(j,'ACTIVITY',r,t);A(existing.every(function(e){return m.stages.some(function(x){return x.id===e.data.id&&x.mode===e.data.mode;});}),'Không được bỏ/đổi phương thức chặng đã ghi');return m;
    }
    if(kind==='EVIDENCE'){
      var e={id:id(p.id),type:p.type,url:url(p.url),description:safe(p.description,500,true),at:stamp(p.at)};
      A(['ENERGY','POD','ACTIVITY','CORRECTION','APPROVAL'].indexOf(e.type)>=0,'Sai loại chứng từ');
      if(e.type==='POD'){e.delivered=n(p.delivered,'xe giao');e.accepted=n(p.accepted,'xe nhận');e.damaged=n(p.damaged,'xe hỏng');A([e.delivered,e.accepted,e.damaged].every(Number.isInteger)&&e.accepted+e.damaged===e.delivered,'Xe nhận nguyên vẹn + xe hỏng phải bằng xe giao');}
      return e;
    }
    if(kind==='ACTIVITY'){
      var m=find(j,'MANIFEST',r,t,'CHAIN');A(m,'Khai báo danh sách chặng trước');
      var a={id:id(p.id),mode:p.mode,method:p.method,unit:p.unit,factorId:id(p.factorId),at:stamp(p.at),evidenceId:id(p.evidenceId),
        loadedKm:n(p.loadedKm,'km tải',true),emptyKm:n(p.emptyKm,'km rỗng',true),loadedRate:n(p.loadedRate,'định mức tải',true),emptyRate:n(p.emptyRate,'định mức rỗng',true),
        idleLitres:n(p.idleLitres,'tiêu hao chờ',true),idleExcluded:p.idleExcluded===true,rateBasis:safe(p.rateBasis,500),
        amount:n(p.amount,'tấn/TEU',true),distanceKm:n(p.distanceKm,'km',true),distanceBasis:safe(p.distanceBasis,200),allocationBasis:safe(p.allocationBasis,500)};
      A(m.data.stages.some(function(x){return x.id===a.id&&x.mode===a.mode;}),'Chặng/phương thức không thuộc danh sách');
      var f=find(j,'FACTOR','','',a.factorId);A(f,'Chưa có hệ số');A(find(j,'EVIDENCE',r,t,a.evidenceId),'Chưa đăng ký chứng từ hoạt động');
      if(a.method==='ENERGY'){
        A(['L_DIESEL','L_GASOLINE','KWH'].indexOf(a.unit)>=0,'Sai đơn vị năng lượng');
        var dummy=[{id:'validate',factorId:a.factorId,basis:'INCREMENTAL',quantity:0,at:a.at}];MMT1Carbon.calculate(a,f.data,dummy);
      }else MMT1Carbon.calculate(a,f.data,[]);
      var old=find(j,'ACTIVITY',r,t,a.id);if(old&&entries(j,'ENERGY',r,t).some(function(e){return e.data.activityId===a.id;}))A(old.data.method===a.method&&old.data.factorId===a.factorId&&old.data.unit===a.unit,'Đã có năng lượng: không đổi phương pháp/hệ số/đơn vị; tạo hoạt động mới');
      return a;
    }
    if(kind==='ENERGY'){
      A(!find(j,'ENERGY',r,t,p.id),'Năng lượng là bất biến; tạo ID mới và ghi supersedes để điều chỉnh');
      var a=find(j,'ACTIVITY',r,t,p.activityId);A(a&&a.data.method==='ENERGY','Chặng chưa chọn phương pháp ENERGY');
      var e={id:id(p.id),activityId:id(p.activityId),factorId:a.data.factorId,basis:p.basis,quantity:n(p.quantity,'tiêu hao'),at:stamp(p.at),evidenceId:id(p.evidenceId),supersedes:p.supersedes?id(p.supersedes):''};
      var ev=find(j,'EVIDENCE',r,t,e.evidenceId);A(ev&&ev.data.type==='ENERGY','Cần chứng từ loại ENERGY');
      var list=entries(j,'ENERGY',r,t).filter(function(x){return x.data.activityId===e.activityId;}).map(function(x){return x.data;});
      MMT1Carbon.calculate(a.data,find(j,'FACTOR','','',a.data.factorId).data,list.concat([e]));return e;
    }
    if(kind==='CASE'){
      var c={id:id(p.id),title:safe(p.title,300,true),severity:p.severity,owner:safe(p.owner,150,true),dueAt:stamp(p.dueAt),state:p.state,evidenceId:p.evidenceId?id(p.evidenceId):''};
      A(['LOW','MEDIUM','HIGH'].indexOf(c.severity)>=0&&['OPEN','RESOLVED'].indexOf(c.state)>=0,'Sai mức độ/trạng thái');
      var old=find(j,'CASE',r,t,c.id);if(old)A(c.dueAt===old.data.dueAt,'Không dời hạn gốc; ghi hồ sơ mới giải thích ngoại lệ');
      if(c.state==='RESOLVED'){var proof=find(j,'EVIDENCE',r,t,c.evidenceId);A(proof&&proof.data.type==='CORRECTION'&&evidenceOk(j,r,t,c.evidenceId),'Đóng vụ việc cần chứng từ CORRECTION đã được duyệt');}return c;
    }
    if(kind==='PLAN_REVIEW'){
      var target=plan(r,t);A(String(target.row.created_by)!==u.id,'Người lập M3 không tự kiểm tra độc lập');
      var proof=find(j,'EVIDENCE',r,t,p.evidenceId);A(proof&&proof.data.type==='APPROVAL'&&evidenceOk(j,r,t,p.evidenceId),'Cần hồ sơ APPROVAL đã được kiểm tra');return {id:'PLAN',planHash:target.hash,evidenceId:id(p.evidenceId),decision:'APPROVED',note:safe(p.note,500,true)};
    }
    if(kind==='REVIEW'){
      var target=j.latest[String(p.targetKey)];A(target&&['FACTOR','MANIFEST','ACTIVITY','EVIDENCE','CASE'].indexOf(target.kind)>=0,'Không tìm thấy hồ sơ cần duyệt');
      A(target.routeId===r&&target.tripId===t&&target.hash===p.targetHash,'Hồ sơ đã thay đổi');A(target.actor!==u.id,'Không tự duyệt hồ sơ mình lập');
      A(['APPROVED','REJECTED'].indexOf(p.decision)>=0,'Sai quyết định');
      return {id:target.key,targetHash:target.hash,contextHash:dependencyHash(j,target),decision:p.decision,note:safe(p.note,500,true)};
    }
    throw new Error('Loại hồ sơ không hợp lệ');
  }
  function save(p){
    A(p&&typeof p==='object','Thiếu nội dung');var kind=String(p.kind),review=kind==='REVIEW'||kind==='PLAN_REVIEW',u=actor(review);
    var r=safe(p.routeId,100),t=safe(p.tripId,100),request=id(p.requestId);A(request.length>=16,'Mã thao tác quá ngắn');
    A(['FACTOR','MANIFEST','ACTIVITY','ENERGY','EVIDENCE','CASE','REVIEW','PLAN_REVIEW'].indexOf(kind)>=0,'Sai loại hồ sơ');
    var lock=LockService.getScriptLock();A(lock.tryLock(20000),'Đang ghi dữ liệu, thử lại');
    try{
      var j=journal();A(j.ready,'Chạy MMT1_M4_caiDat trước');
      var prior=j.rows.find(function(e){return e.eventId===request;});
      var signature=hash(JSON.stringify([kind,r,t,p.data,p.expectedHash||'']));
      if(prior){A(prior.actor===u.id&&prior.data.requestSignature===signature,'Mã thao tác đã dùng cho nội dung khác');return {status:'ALREADY_SAVED',message:'Đã lưu trước đó, không ghi trùng.'};}
      if(kind!=='FACTOR'&&!(kind==='REVIEW'&&!r&&!t))plan(r,t);else A(!r&&!t,'Hệ số dùng chung, không gắn chuyến');
      var data=normalize(kind,p.data||{},j,r,t,u);data.requestSignature=signature;
      return append(j,kind,r,t,data.id,data,u,request,p.expectedHash||'');
    }finally{lock.releaseLock();}
  }
  function seedFactors(){
    var src;try{src=VA_readTable_('emission_reference',{limit:100}).rows;}catch(e){return [];}
    var sources={};try{VA_readTable_('source_registry',{limit:200}).rows.forEach(function(x){sources[x.source_id]=x.url;});}catch(e){}
    return src.filter(function(x){return x.wtw_kg_co2e_unit!==''&&x.wtw_kg_co2e_unit!==null&&x.wtw_kg_co2e_unit!==undefined;}).map(function(x){
      var unit=String(x.activity_unit),scope=String(x.transport_scope),modes=unit==='L_DIESEL'?['ROAD','RAIL','HUB']:scope.indexOf('RAIL')>=0?['RAIL']:scope.indexOf('RORO')>=0?['RORO']:['SEA_CONT'];
      return {id:String(x.factor_id),unit:unit,modes:modes,wtw:Number(x.wtw_kg_co2e_unit),ttw:MMT1Carbon.num(x.ttw_kg_co2e_unit,'TTW',true),wtt:MMT1Carbon.num(x.wtt_kg_co2e_unit,'WTT',true),
        geography:String(x.geography),sourceUrl:sources[x.source_id]||'https://smartfreightcentre.org/news/13311209',locator:String(x.source_locator),version:'WORKBOOK_REFERENCE_2026_PENDING_REVIEW',
        validFrom:'',validTo:'',includesEmpty:unit==='TONNE_KM',includesDaf:Number(x.includes_daf)===1,limitations:String(x.limitations||'Tham chiếu mô phỏng; cần đối chiếu nguồn'),scope:'SIMULATION_ONLY',importedReference:true};
    });
  }
  function install(){
    var u=actor(false),lock=LockService.getScriptLock();A(lock.tryLock(20000),'Đang ghi dữ liệu');
    try{
      var db=VA_db_(),s=db.getSheetByName(SHEET);if(!s){s=db.insertSheet(SHEET);s.getRange(1,1,1,HEAD.length).setValues([HEAD]).setFontWeight('bold');s.setFrozenRows(1);}
      var j=journal(),count=0;seedFactors().forEach(function(f){if(!find(j,'FACTOR','','',f.id)){append(j,'FACTOR','','',f.id,f,u,'SETUP-'+Utilities.getUuid(),'');count++;}});
      return {status:'OK',message:'Đã tạo nhật ký ESG, nạp '+count+' hệ số THAM CHIẾU. Không tạo bằng chứng hoặc người duyệt giả.'};
    }finally{lock.releaseLock();}
  }
  function chain(j,r,t){
    var manifest=find(j,'MANIFEST',r,t,'CHAIN');if(!manifest)return null;
    var results=[],errors=[],trace=0;
    manifest.data.stages.forEach(function(stage){
      var a=find(j,'ACTIVITY',r,t,stage.id);if(!a){errors.push(stage.id+': chưa có hoạt động');return;}
      try{
        var f=find(j,'FACTOR','','',a.data.factorId);A(f,'Thiếu hệ số');
        var es=entries(j,'ENERGY',r,t).filter(function(x){return x.data.activityId===stage.id;}).map(function(x){return x.data;});
        var calc=MMT1Carbon.calculate(a.data,f.data,es);calc.activityHash=a.hash;calc.factorHash=f.hash;
        calc.reviewed=approved(j,a)&&approved(j,f)&&calc.evidenceIds.length>0&&calc.evidenceIds.every(function(id){return evidenceOk(j,r,t,id);});
        if(calc.reviewed)trace++;results.push(calc);
      }catch(e){errors.push(stage.id+': '+e.message);}
    });
    var out=MMT1Carbon.aggregate(manifest.data.stages,results,manifest.data.scope);
    out.results=results;out.errors=errors;out.scope=manifest.data.scope;out.reviewedCount=trace;out.manifestReviewed=approved(j,manifest);return out;
  }
  function enrich(d){
    var j=journal(),perms=access(),g1=0,g2=0,g3=0,expected=0,done=0,lookup={},chains=[];
    d.trips.forEach(function(t){
      var r=t.routeId,k=r+'|'+t.tripId;lookup[k]=true;
      var c=chain(j,r,t.tripId);t.carbonV3=c;t.co2PerCarKg=null;
      var pr=find(j,'PLAN_REVIEW',r,t.tripId,'PLAN');
      if(pr&&pr.data.planHash===plan(r,t.tripId).hash&&evidenceOk(j,r,t.tripId,pr.data.evidenceId))g1++;
      if(c){
        // V3 replaces legacy result for the SAME trip, never adds it again.
        t.co2EstKg=c.transportKnownKg;t.co2Kg=null;t.co2Basis='SIMULATION_V3_'+(c.completeTransportKg===null?'PARTIAL':'TRANSPORT_COMPLETE');t.co2PerCarKg=null;
        expected+=c.expected;g2+=c.manifestReviewed?c.reviewedCount:0;chains.push({routeId:r,tripId:t.tripId,carbon:c});
      }else expected++; // a trip without a manifest cannot disappear from denominator
      if(t.status==='DELIVERED'){
        done++;var pod=find(j,'EVIDENCE',r,t.tripId,t.pod);
        if(pod&&pod.data.type==='POD'&&pod.data.delivered===t.cars&&approved(j,pod))g3++;
      }
    });
    var cases=entries(j,'CASE').filter(function(e){return lookup[e.routeId+'|'+e.tripId];});
    var due=cases.filter(function(e){var date=Utilities.formatDate(new Date(e.data.dueAt),'Asia/Ho_Chi_Minh','yyyy-MM-dd');return date>=d.fromDate&&date<=d.toDate&&Date.parse(e.data.dueAt)<=Date.now();});
    function closed(e){return e.data.state==='RESOLVED'&&approved(j,e)&&evidenceOk(j,e.routeId,e.tripId,e.data.evidenceId);}
    var timely=due.filter(function(e){var rev=find(j,'REVIEW',e.routeId,e.tripId,e.key);return closed(e)&&Date.parse(e.at)<=Date.parse(e.data.dueAt)&&Date.parse(rev.at)<=Date.parse(e.data.dueAt);}).length;
    var metrics=[{id:'G1',name:'Hồ sơ chuyến được kiểm tra độc lập',n:g1,d:d.trips.length},
      {id:'G2',name:'Hoạt động truy xuất đủ và được kiểm tra',n:g2,d:expected},
      {id:'G3',name:'Chuyến hoàn tất có POD hợp lệ',n:g3,d:done},
      {id:'G4',name:'Vụ việc đến hạn được đóng đúng hạn',n:timely,d:due.length}];
    metrics.forEach(function(m){m.value=MMT1Carbon.ratio(m.n,m.d);});
    var valid=d.trips.filter(function(t){return t.co2EstKg!==null;});
    d.kpis.co2Tonnes=null;d.kpis.co2MeasuredTrips=0;d.kpis.emissionCoverage=0;
    d.kpis.co2EstimateTonnes=valid.length?valid.reduce(function(s,t){return s+t.co2EstKg;},0)/1000:null;
    d.kpis.co2EstimateCoverage=MMT1Carbon.ratio(valid.length,d.trips.length);d.kpis.co2PerCarKg=null;
    d.indicators.G.value=metrics[2].value;
    d.monthly.forEach(function(m){var ts=valid.filter(function(t){return t.planDate.slice(0,7)===m.month;});m.kgCO2e=null;m.kgCO2eEst=ts.length?ts.reduce(function(s,t){return s+t.co2EstKg;},0):null;});
    d.corridors.forEach(function(c){var ts=d.trips.filter(function(t){return t.origin.name===c.origin&&t.destination.name===c.destination;});c.co2Kg=0;c.co2Covered=0;c.co2EstKg=ts.reduce(function(s,t){return s+(t.co2EstKg||0);},0);});
    var visible=Object.keys(j.latest).map(function(k){return j.latest[k];}).filter(function(e){return e.kind==='FACTOR'||lookup[e.routeId+'|'+e.tripId];});
    // Evidence URLs and actor identities only returned to authenticated operators/reviewers.
    var records=perms.operator||perms.reviewer?visible:[];
    d.factorCount=entries(j,'FACTOR').filter(function(e){return approved(j,e);}).length;
    d.alerts=(d.alerts||[]).filter(function(a){return a.type!=='CO2';});
    chains.forEach(function(x){x.carbon.errors.forEach(function(msg){d.alerts.push({type:'CO2',tripId:x.tripId,text:msg});});});
    d.esgV3={ready:j.ready,permissions:perms,metrics:metrics,highOpen:cases.filter(function(e){return e.data.severity==='HIGH'&&!closed(e);}).length,
      chains:chains,records:records,factors:entries(j,'FACTOR').map(function(e){return {id:e.data.id,unit:e.data.unit,modes:e.data.modes,reviewed:approved(j,e)};}),
      scope:'SIMULATION_ONLY',periodBasis:'Ngày kế hoạch M2; G4 dùng hạn xử lý của các chuyến trong bộ lọc. Không phải báo cáo kiểm kê theo ngày tiêu thụ.',
      methodology:'GHG Protocol ch.4; GLEC; ECG-VDA 2025. G1–G4 là chỉ số nội bộ MMT1, không phải điểm ESG/chứng nhận.'};
    return d;
  }
  return {save:save,install:install,enrich:enrich,journal:journal,chain:chain};
})();
function MMT1_M4_caiDat(){var r=MMT1ESG.install();Logger.log(JSON.stringify(r));return r;}
function MMT1_M4_luuHoSo(input){return MMT1ESG.save(input);}
/** Run in Apps Script editor after installation. Pure checks, no fabricated events. */
function MMT1_M4_tuKiemTra(){
  var C=MMT1Carbon,checks=[];
  function check(name,condition){if(!condition)throw new Error('FAIL '+name);checks.push(name);}
  var rows=[{id:'A',factorId:'TEST',quantity:249.48,basis:'INCREMENTAL',at:'2026-01-01T00:00:00Z'},
    {id:'B',factorId:'TEST',quantity:374.22,basis:'INCREMENTAL',at:'2026-01-02T00:00:00Z'}];
  check('623.70 L phát sinh',Math.abs(C.energy(rows).quantity-623.7)<1e-8);
  var partial=C.aggregate(C.manifest('L1:ROAD,H1:HUB'),[{activityId:'L1',mode:'ROAD',wtw:100}],'FULL_CHAIN');
  check('Thiếu hub không phải 0',partial.completeChainKg===null&&partial.knownSubtotalKg===100);
  check('Mẫu số 0 là null',C.ratio(0,0)===null);
  var j=MMT1ESG.journal();check('Cấu trúc và chuỗi phiên bản nhật ký',j.ready);
  var result={status:'OK',checks:checks,rows:j.rows.length,scope:'SIMULATION_ONLY'};Logger.log(JSON.stringify(result));return result;
}
