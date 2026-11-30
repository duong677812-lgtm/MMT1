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