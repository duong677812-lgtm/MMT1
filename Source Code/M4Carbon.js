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