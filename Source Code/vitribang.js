function VA_db_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('Thiếu Script Property SPREADSHEET_ID');
  return SpreadsheetApp.openById(id);
}


function VA_colName_(index) {
  let out = '';
  for (let n = index; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + (n - 1) % 26) + out;
  }
  return out;
}


// V39 data foundation: resolve a registered table by its title and verified header.
// Context is local to a single read-only scan. Never keep across writes.
function VA_mapClean_(value) {
  return String(value == null ? '' : value).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').trim();
}
function VA_mapKey_(value) {return VA_mapClean_(value).toUpperCase();}
function VA_mapContext_(db) {
  db=db||VA_db_();
  const map=db.getSheetByName('TABLE_MAP');
  if(!map)throw Error('Thiếu TABLE_MAP');
  const rows=map.getDataRange().getValues(), required=['table_id','tab_name','header_plus_data','header_range','data_range','header_row','data_start_row','end_row','id_column','column_count','data_rows'];
  if(!rows.length||required.some((h,i)=>VA_mapClean_(rows[0][i])!==h))throw Error('TABLE_MAP sai thứ tự cột A:K');
  const ids=Object.create(null), tabs=Object.create(null), entries=[];
  rows.slice(1).forEach((r,i)=>{
    const id=VA_mapClean_(r[0]);if(!id)return;
    const key=VA_mapKey_(id), tab=VA_mapClean_(r[1]), width=Number(r[9]);
    if(ids[key])throw Error('TABLE_MAP trùng ID '+id);
    if(!tab||VA_mapKey_(r[8])!=='A'||!Number.isInteger(width)||width<1)throw Error('TABLE_MAP sai tab/cột ID/column_count: '+id);
    const m={id:id,tab:tab,columnCount:width,initialRange:String(r[2]||''),policy:String(r[14]||''),source:String(r[16]||''),mapRow:i+2,raw:r};
    ids[key]=m;entries.push(m);(tabs[tab]||(tabs[tab]=[])).push(m);
  });
  return {db:db,map:map,ids:ids,tabs:tabs,entries:entries,scans:Object.create(null),headers:Object.create(null)};
}
function VA_meta_(tableId,context) {
  const c=context||VA_mapContext_(),m=c.ids[VA_mapKey_(tableId)];
  if(!m)throw Error('Không có TABLE_MAP cho bảng '+tableId);
  return m;
}
function VA_mapScan_(c,tab) {
  if(c.scans[tab])return c.scans[tab];
  const sh=c.db.getSheetByName(tab);if(!sh)throw Error('Thiếu tab '+tab);
  const lastRow=sh.getLastRow(),a=lastRow?sh.getRange(1,1,lastRow,1).getDisplayValues().map(r=>VA_mapClean_(r[0])):[];
  const labels=Object.create(null);
  a.forEach((v,i)=>{const k=VA_mapKey_(v),m=c.ids[k];if(m&&m.tab===tab)(labels[k]||(labels[k]=[])).push(i+1);});
  return c.scans[tab]={sh:sh,a:a,lastRow:lastRow,labels:labels};
}
function VA_mapHeader_(c,m) {
  const key=VA_mapKey_(m.id);if(c.headers[key])return c.headers[key];
  const scan=VA_mapScan_(c,m.tab),sh=scan.sh,w=m.columnCount,labels=scan.labels[key]||[];
  if(w>sh.getMaxColumns())throw Error('column_count vượt số cột: '+m.id);
  const candidates=[],rejected=[];
  labels.forEach(labelRow=>{
    const h=labelRow+2;if(h>scan.lastRow){rejected.push(labelRow);return;}
    const headers=sh.getRange(h,1,1,w).getDisplayValues()[0].map(VA_mapClean_);
    if(headers.some(x=>!x)||new Set(headers).size!==headers.length){rejected.push(labelRow);return;}
    if(key==='BACKEND_GATES'){
      if(headers.join('|')!=='gate|description|state|resolution'){rejected.push(labelRow);return;}
    }else if(labels.length>1){
      if(!headers.every(x=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(x))||!/^(?:id|key)$|_(?:id|key)$/i.test(headers[0])){rejected.push(labelRow);return;}
    }
    candidates.push({labelRow:labelRow,headerRow:h,headers:headers});
  });
  if(candidates.length!==1)throw Error('Không xác định duy nhất header '+m.id+' tại '+m.tab+'; nhãn='+labels.join(',')+'; hợp lệ='+candidates.map(x=>x.labelRow).join(',')+'; loại='+rejected.join(','));
  return c.headers[key]=candidates[0];
}
/**
 * Ranges are always resolved at read/write time from TABLE_ID, NOT static C:E.
 * Stop at a blank separator OR a verified next table title. This also protects
 * tables with missing separator rows (e.g. SOURCE_REGISTRY / ASSUMPTIONS_CATALOG).
 * Width is schema metadata, not guessed from arbitrary cells.
 */
function VA_block_(tableId,context) {
  const c=context||VA_mapContext_(),m=VA_meta_(tableId,c),scan=VA_mapScan_(c,m.tab),sh=scan.sh;
  const head=VA_mapHeader_(c,m),headerRow=head.headerRow,dataStart=headerRow+1,width=m.columnCount;
  let dataEnd=headerRow;
  for(let row=dataStart;row<=scan.lastRow;row++){
    const id=scan.a[row-1],other=c.ids[VA_mapKey_(id)];
    if(!id){
      const values=sh.getRange(row,1,1,width).getDisplayValues()[0];
      if(values.some(v=>VA_mapClean_(v)!==''))throw Error('Bảng '+tableId+': thiếu ID hoặc hàng ngăn cách không trống tại '+row);
      break;
    }
    if(other&&other.tab===m.tab&&other.id!==m.id){
      // Repeated table IDs in DATA_DICTIONARY are normal data, not titles.
      const next=VA_mapHeader_(c,other);
      if(next.labelRow===row)break;
    }
    dataEnd=row;
  }
  return {meta:m,sheet:sh,headers:head.headers,headerRow:headerRow,dataStart:dataStart,dataEnd:dataEnd,count:Math.max(0,dataEnd-headerRow),currentRange:'A'+headerRow+':'+VA_colName_(width)+dataEnd};
}

function VA_serializable_(value) {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}


function VA_toRow_(headers, obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Record phải là object');
  }
  const unknown = Object.keys(obj).filter(k => !headers.includes(k));
  if (unknown.length) throw new Error('Cột không tồn tại: ' + unknown.join(','));
  return headers.map(key => {
    const v = obj[key] === undefined ? '' : obj[key];
    // Tránh Google Sheets coi text nhận từ người dùng là công thức.
    return typeof v === 'string' && /^[=+@]/.test(v) ? "'" + v : v;
  });
}


/** reserved_slots is a positive count. A Sheets numeric serial may be exposed as Date if format is date.
 * Recover the civil-day serial in the spreadsheet timezone, before JSON serialization.
 * Only early serial dates (not arbitrary date strings) are eligible. The quote validator checks capacity.
 * No writes, no guessed per-quote slots, no extra Sheets API. */
function VA_reservedSlotsRead_(value,tz) {
  if (!(value instanceof Date)) return VA_serializable_(value);
  const civil=Utilities.formatDate(value,tz,'yyyy-MM-dd HH:mm:ss');
  if (!/^\d{4}-\d{2}-\d{2} 00:00:00$/.test(civil)) return VA_serializable_(value);
  const serial=(Date.parse(civil.slice(0,10)+'T00:00:00Z')-Date.UTC(1899,11,30))/86400000;
  // Early calendar dates can be serial counts; contemporary dates cannot. Capacity is checked in M2/M3.
  return Number.isSafeInteger(serial)&&serial>0&&civil.slice(0,4)<='1900'?serial:VA_serializable_(value);
}

/** Đọc dữ liệu cho trang hoặc thuật toán. Trả về object theo header hiện tại. */
function VA_readTable_(tableId, options) {
  const b = VA_block_(tableId);
  const o = options || {};
  const offset = o.offset === undefined ? 0 : Number(o.offset);
  const limit = o.limit === undefined ? 100 : Number(o.limit);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 20000) {
    throw new Error('offset/limit không hợp lệ');
  }
  const n = Math.max(0, Math.min(limit, b.count - offset));
  const vals = n ? b.sheet.getRange(b.dataStart + offset, 1, n, b.meta.columnCount).getValues() : [];
  const tableKey=VA_mapKey_(tableId);
  const countKey={CARRIER_SERVICE_CONSTRAINTS:'reserved_slots',LONGHAUL_RETURN_SCENARIOS:'quantity_cars'}[tableKey];
  const dateKeys={CARRIER_QUOTES:['valid_from','valid_to'],LONGHAUL_RETURN_SCENARIOS:['ready_date','deadline_date'],RETURNS:['ready_date','pickup_deadline_date','return_deadline_date']}[tableKey]||[];
  const needsTz=vals.some(row=>b.headers.some((key,i)=>(key===countKey||dateKeys.includes(key))&&row[i] instanceof Date));
  const tz=needsTz?b.sheet.getParent().getSpreadsheetTimeZone():null;
  function readCell(value,key){
    if(tz&&value instanceof Date){
      if(key===countKey)return VA_reservedSlotsRead_(value,tz);
      if(dateKeys.includes(key))return Utilities.formatDate(value,tz,'yyyy-MM-dd');
    }
    return VA_serializable_(value);
  }
  return {
    table: tableId, total: b.count, rangeNow: b.currentRange,
    rows: vals.map(row => Object.fromEntries(b.headers.map((key, i) => [key, readCell(row[i],key)])))
  };
}


/** Chỉ dùng trong backend module, không cho HTML gọi trực tiếp. */
function VA_appendRow_(tableId, obj) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('Hệ thống đang ghi dữ liệu, hãy thử lại');
  try {
    const b = VA_block_(tableId);
    if (['REFERENCE_METADATA'].includes(b.meta.policy)) {
      throw new Error('Bảng chỉ dùng làm metadata: ' + tableId);
    }
    const row = VA_toRow_(b.headers, obj);
    if (!String(row[0] || '').trim()) throw new Error('ID không được trống');
    if (b.count) {
      const ids = b.sheet.getRange(b.dataStart, 1, b.count, 1).getValues();
      if (ids.some(r => String(r[0]) === String(row[0]))) throw new Error('Trùng ID: ' + row[0]);
    }
    // CHÈN hàng mới, không viết đè nhãn/bảng nằm phía dưới.
    b.sheet.insertRowsAfter(b.dataEnd, 1);
    b.sheet.getRange(b.dataEnd + 1, 1, 1, b.meta.columnCount).setValues([row]);
    SpreadsheetApp.flush();
    return {table: tableId, insertedId: row[0], total: b.count + 1};
  } finally { lock.releaseLock(); }
}


/**
 * Ghi lại kết quả thuật toán. Bảng đầu ra không được coi là dữ liệu gốc.
 * Thực hiện trong một lần khóa để tránh ghi đè từ các phiên chạy khác nhau.
 */
function VA_replaceCalculated_(tableId, records) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('Hệ thống đang ghi kết quả');
  try {
    const b = VA_block_(tableId);
    if (b.meta.policy !== 'CALCULATED_OUTPUT') throw new Error('Không phải bảng kết quả: ' + tableId);
    if (!Array.isArray(records) || records.length > 20000) throw new Error('Số lượng bản ghi kết quả không hợp lệ');
    const rows = records.map(r => VA_toRow_(b.headers, r));
    if (rows.some(r => !String(r[0] || '').trim())) throw new Error('Mỗi kết quả phải có ID');
    if (new Set(rows.map(r => String(r[0]))).size !== rows.length) throw new Error('Có ID kết quả trùng');
    // Thay đúng một khối dữ liệu, các bảng bên dưới được Google Sheets dịch vị trí.
    if (b.count) b.sheet.deleteRows(b.dataStart, b.count);
    if (rows.length) {
      b.sheet.insertRowsAfter(b.headerRow, rows.length);
      // Ghi theo lô để hạn chế quá tải Apps Script.
      for (let start = 0; start < rows.length; start += 1000) {
        const batch = rows.slice(start, start + 1000);
        b.sheet.getRange(b.headerRow + 1 + start, 1, batch.length, b.meta.columnCount).setValues(batch);
      }
    }
    SpreadsheetApp.flush();
    return {table: tableId, replaced: rows.length};
  } finally {lock.releaseLock();}
}


/** Test chỉ đọc, KHÔNG sửa Excel/Google Sheets. */
function VA_testDynamicMap() {
  const db = VA_db_();
  const mapSheet = db.getSheetByName('TABLE_MAP');

  if (!mapSheet) {
    throw new Error('Thiếu TABLE_MAP');
  }

  const scanContext=VA_mapContext_(db);
  const ids = mapSheet.getDataRange().getValues()
    .slice(1)
    .map(function (row) {
      return String(row[0] || '').trim();
    })
    .filter(Boolean);

  const failed = [];

  ids.forEach(function (id) {
    try {
      VA_block_(id,scanContext);
    } catch (error) {
      failed.push({
        table: id,
        error: error.message
      });
    }
  });

  const result = {
    total: ids.length,
    passed: ids.length - failed.length,
    failed: failed
  };

  Logger.log(JSON.stringify(result, null, 2));

  // Tự in thông tin chẩn đoán nếu BACKEND_GATES còn lỗi.
  if (failed.some(function (item) {
    return item.table === 'BACKEND_GATES';
  })) {
    const meta = VA_meta_('BACKEND_GATES');
    const sh = db.getSheetByName(meta.tab);

    if (!sh) {
      throw new Error('Thiếu tab ' + meta.tab);
    }

    const width = Number(meta.columnCount);
    const lastRow = sh.getLastRow();

    const columnA = lastRow
      ? sh.getRange(1, 1, lastRow, 1).getDisplayValues()
      : [];

    const candidates = [];

    columnA.forEach(function (row, index) {
      const label = String(row[0] || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\u00A0/g, ' ')
        .trim()
        .toUpperCase();

      if (label !== 'BACKEND_GATES') return;

      const labelRow = index + 1;

      if (labelRow + 2 > sh.getMaxRows()) return;

      const nearby = sh
        .getRange(labelRow, 1, 3, width)
        .getDisplayValues();

      candidates.push({
        labelRow: labelRow,
        label: nearby[0],
        note: nearby[1],
        headerRow: labelRow + 2,
        headers: nearby[2]
      });
    });

    Logger.log(
      'CHI_TIET_BACKEND_GATES:\n' +
      JSON.stringify({
        columnCount: width,
        initialRange: meta.initialRange,
        candidates: candidates
      }, null, 2)
    );
  }

  if (failed.length) {
    throw new Error(
      'Có ' + failed.length +
      ' bảng chưa đọc được; xem cả phần CHI_TIET_BACKEND_GATES trong nhật ký'
    );
  }

  return result;
}


function VA_testDynamicM1() {
  return {
    history: VA_readTable_('demand_monthly', {limit: 2}),
    stock: VA_readTable_('inventory', {limit: 2}),
    sourceOfTruth: 'SIMULATION; các bảng OUTPUT chưa tính mới'
  };
}
function VA_chanDoan6Bang() {
  var ids = [
    'BACKEND_GATES',
    'REPAIR_LOG',
    'WORKFLOW_LINKS',
    'DATA_EVENTS',
    'DATA_VERSIONS',
    'IMPORT_BATCHES'
  ];

  var db = VA_db_();
  var sh = db.getSheetByName('Kiem_tra');

  if (!sh) {
    throw new Error('Không tìm thấy tab Kiem_tra');
  }

  var lastRow = sh.getLastRow();

  if (!lastRow) {
    throw new Error('Tab Kiem_tra đang trống');
  }

  var columnA = sh
    .getRange(1, 1, lastRow, 1)
    .getDisplayValues();

  function normalize(value) {
    return String(value == null ? '' : value)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim()
      .toUpperCase();
  }

  var report = ids.map(function (id) {
    var candidates = [];

    columnA.forEach(function (row, index) {
      if (normalize(row[0]) !== id) return;

      var sheetRow = index + 1;

      var width = Math.min(
        8,
        sh.getMaxColumns()
      );

      var height = Math.min(
        4,
        sh.getMaxRows() - sheetRow + 1
      );

      var nearby = sh
        .getRange(sheetRow, 1, height, width)
        .getDisplayValues();

      candidates.push({
        labelRow: sheetRow,
        originalLabel: row[0],

        // Nhãn thật thường nằm trước header 2 dòng.
        // Xuất vùng A:H để đối chiếu cấu trúc.
        nearbyRows: nearby.map(function (cells, offset) {
          return {
            row: sheetRow + offset,
            cells: cells
          };
        })
      });
    });

    var currentError = '';

    try {
      VA_block_(id);
    } catch (error) {
      currentError = error.message;
    }

    return {
      table: id,
      labelsFoundAfterNormalization: candidates.length,
      candidates: candidates,
      currentError: currentError
    };
  });

  Logger.log(JSON.stringify(report, null, 2));

  return report;
}
function VA_kiemTraBackendGates() {
  var meta = VA_meta_('BACKEND_GATES');
  var sh = VA_db_().getSheetByName(meta.tab);

  if (!sh) {
    throw new Error('Không tìm thấy tab ' + meta.tab);
  }

  var width = Number(meta.columnCount);

  var report = {
    table: 'BACKEND_GATES',
    tab: meta.tab,
    columnCount: width,
    initialRange: meta.initialRange,
    candidates: [1343, 1387].map(function (labelRow) {
      var rows = sh
        .getRange(labelRow, 1, 3, width)
        .getDisplayValues();

      return {
        labelRow: labelRow,
        label: rows[0],
        note: rows[1],
        headerRow: labelRow + 2,
        headers: rows[2]
      };
    })
  };

  Logger.log(JSON.stringify(report, null, 2));

  return report;
} 

// V39: central range audit/refresh; all business data remain untouched.
// Existing TABLE_MAP convention: empty table has data_rows=0 and end_row=header_row.
function VA_mapAuditPlan_(db) {
  const c=VA_mapContext_(db),changes=[],errors=[],blocks=[];
  c.entries.forEach(m=>{
    try {
      const b=VA_block_(m.id,c),w=m.columnCount,h=b.headerRow,e=b.dataEnd,L=VA_colName_(w);
      const next=[b.currentRange,'A'+h+':'+L+h,'A'+(h+1)+':'+L+e,h,h+1,e,'A',w,b.count];
      blocks.push({id:m.id,tab:m.tab,title:h-2,header:h,end:e});
      if(next.some((v,i)=>String(v)!==String(m.raw[i+2])))changes.push({table:m.id,tab:m.tab,mapRow:m.mapRow,oldRange:String(m.raw[2]||''),newRange:b.currentRange,oldCount:Number(m.raw[10]),newCount:b.count,values:next});
    }catch(e){errors.push({table:m.id,error:String(e.message||e)});}
  });
  Object.keys(c.tabs).forEach(tab=>{
    const a=blocks.filter(x=>x.tab===tab).sort((x,y)=>x.title-y.title);
    for(let i=1;i<a.length;i++)if(a[i-1].end>=a[i].title)errors.push({table:a[i].id,error:'Chồng vùng với '+a[i-1].id+' tại '+tab});
  });
  return {total:c.entries.length,changes:changes,errors:errors};
}
function VA_mapAdmin_(db){
  const cleanEmail=v=>String(v||'').trim().toLowerCase();
  const a=cleanEmail(Session.getActiveUser().getEmail()),e=cleanEmail(Session.getEffectiveUser().getEmail());
  if(!a||a!==e)throw Error('Chỉ tài khoản quản trị chạy trực tiếp trong Apps Script.');
  const p=PropertiesService.getScriptProperties(),admin=['VA_ADMIN_EMAILS','VA_SETTINGS_ADMIN_EMAILS','VA_DIAGNOSTIC_ADMIN_EMAILS'].map(k=>p.getProperty(k)||'').join(',').split(/[,;\n]+/).map(cleanEmail).filter(Boolean);
  if(admin.includes(a))return;
  let owner='';try{const u=DriveApp.getFileById(db.getId()).getOwner();owner=u?cleanEmail(u.getEmail()):'';}catch(err){}
  if(owner!==a)throw Error('Chưa xác minh quyền chủ dữ liệu/quản trị.');
}
function VA_mapTarget_(){
  // Optional staging ID. No lookup by filename and never switch current database automatically.
  const p=PropertiesService.getScriptProperties(),id=String(p.getProperty('VA_3PL_TARGET_ID')||'').trim();
  return id?SpreadsheetApp.openById(id):VA_db_();
}
function VA_3PLSchemaAudit_(db){
  const c=VA_mapContext_(db);
  function read(id,fields){const b=VA_block_(id,c);const absent=fields.filter(x=>!b.headers.includes(x));if(absent.length)throw Error(id+' thiếu trường '+absent.join(', '));return b.count?b.sheet.getRange(b.dataStart,1,b.count,b.headers.length).getValues().map(r=>Object.fromEntries(b.headers.map((k,i)=>[k,r[i]]))):[];}
  const q=read('carrier_quotes',['quote_id','carrier_id','approved','approval_target_sim','charging_unit','rate_vnd_car','capacity_pool_id','valid_from','valid_to','quota_trips','used_trips','capacity_cars','lead_hours','pickup_min','cutoff_min','cost_scope']);
  const s=read('carrier_service_constraints',['quote_id','capacity_pool_id','allowed_sku_ids_sim','allowed_powertrain_sim','reserved_slots','quota_trips','quota_period','commercial_confirmed']);
  const p=read('carrier_partners',['carrier_id','display_name','tracking_mode','connection_status']);
  const l=read('carrier_tracking_links',['link_id','trip_id','carrier_id','external_shipment_id','tracking_mode','connection_status','last_synced_at']);
  const sk=read('skus',['sku_id']);
  const key=v=>String(v==null?'':v).trim(),uniq=(rows,k)=>new Set(rows.map(r=>key(r[k]))).size===rows.length&&rows.every(r=>key(r[k]));
  if(!uniq(q,'quote_id')||!uniq(s,'quote_id')||!uniq(p,'carrier_id')||!uniq(l,'link_id'))throw Error('Trùng hoặc thiếu khóa 3PL');
  const sBy=new Map(s.map(r=>[key(r.quote_id),r])),pIds=new Set(p.map(r=>key(r.carrier_id))),skuIds=new Set(sk.map(r=>key(r.sku_id))),errors=[];
  if(q.length!==s.length)errors.push('Số báo giá và ràng buộc không khớp');
  q.forEach(r=>{const id=key(r.quote_id),x=sBy.get(id);if(!x||!pIds.has(key(r.carrier_id))){errors.push(id+': thiếu ràng buộc/đối tác');return;}
    if(!key(r.capacity_pool_id)||key(r.capacity_pool_id)!==key(x.capacity_pool_id))errors.push(id+': pool không khớp');
    if(['Q-001-G','Q-002-G','Q-002-S'].includes(id)){
      const allowed=key(x.allowed_sku_ids_sim).split(';').map(key).filter(Boolean);
      if(!allowed.length||allowed.some(k=>!skuIds.has(k)))errors.push(id+': danh sách SKU thiếu/sai');
      if(key(r.charging_unit)!=='CAR'||typeof r.rate_vnd_car!=='number'||!(r.rate_vnd_car>0))errors.push(id+': đơn giá CAR không phải số dương');
      if(Number(r.approved)!==0||Number(x.commercial_confirmed)!==0)errors.push(id+': trạng thái đã bật trước kiểm thử');
    }
  });
  ['Q-001-G','Q-002-G','Q-002-S'].forEach(id=>{if(!q.some(r=>key(r.quote_id)===id))errors.push('Thiếu '+id);});
  if(l.some(r=>!pIds.has(key(r.carrier_id))))errors.push('carrier_tracking_links có mã đối tác không tồn tại');
  return {quotes:q.length,constraints:s.length,partners:p.length,trackingLinks:l.length,approved:q.filter(r=>['1','TRUE'].includes(VA_mapKey_(r.approved))).length,errors:errors};
}
/** Run once in editor after integration: verify target copy and refresh metadata if valid. */
function VA_kiemTraVaDongBo3PL(){
  const db=VA_mapTarget_();VA_mapAdmin_(db);
  const lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw Error('Đang có thao tác ghi khác.');
  try{
    const plan=VA_mapAuditPlan_(db),schema=VA_3PLSchemaAudit_(db);
    const report={spreadsheet:db.getName(),tables:plan.total,changedRanges:plan.changes.map(x=>({id:x.table,from:x.oldRange,to:x.newRange,rows:x.newCount})),mappingErrors:plan.errors,threePL:schema,status:'CHECK_ONLY'};
    if(plan.errors.length||schema.errors.length){Logger.log(JSON.stringify(report,null,2));throw Error('Còn lỗi dữ liệu/mapping; chưa ghi TABLE_MAP.');}
    const map=db.getSheetByName('TABLE_MAP');
    // Only C:K; no changes to table policy, permissions, business records or SPREADSHEET_ID.
    // Group consecutive changed rows so each write is limited to metadata.
    const list=plan.changes.slice().sort((a,b)=>a.mapRow-b.mapRow);let i=0;
    while(i<list.length){let j=i+1;while(j<list.length&&list[j].mapRow===list[j-1].mapRow+1)j++;
      map.getRange(list[i].mapRow,3,j-i,9).setValues(list.slice(i,j).map(x=>x.values));i=j;}
    SpreadsheetApp.flush();
    const verify=VA_mapAuditPlan_(db);if(verify.errors.length||verify.changes.length)throw Error('Đồng bộ chưa hoàn tất; chạy lại kiểm tra, không kích hoạt dữ liệu.');
    report.status='OK_MAPPING_AND_3PL_SCHEMA_ONLY';report.updated=list.length;Logger.log(JSON.stringify(report,null,2));return report;
  }finally{lock.releaseLock();}
}
/** VA demo data — copy-on-write. Never redate an existing approved plan or history.
 * Only the explicitly enumerated simulation inputs are shifted together; all actual logs remain in source.
 * Run VA_taoDataDemoNgayHienTai in editor as owner/admin. It returns a NEW spreadsheet ID; does not switch it automatically.
 */
var VA_DEMO_SHIFT_FIELDS_ = Object.freeze({
  inventory:['as_of'],inbound:['eta'],shifts:['start_at','end_at'],maintenance:['start_at','end_at'],
  carrier_quotes:['valid_from','valid_to'],longhaul_return_scenarios:['ready_date','deadline_date'],
  returns:['ready_date','pickup_deadline_date','return_deadline_date'],
  mode_services:['booking_cutoff','depart_at','arrive_at'],mode_requests:['ready_at','deadline'],
  transport_schedules:['cutoff_at','etd','eta','released_at'],booking_ledger:['hold_expires_at'],
  shipment_requests:['ready_at','deadline'],vehicle_units:['inspected_at'],
  transfer_connections:['arrival_at','ready_for_loading_at','cutoff_at'],route_alternatives:['arrival_at']
});
var VA_DEMO_RESET_TABLES_ = Object.freeze(['m1_transfer_requests','m2_plans','m3_plans','WORKFLOW_LINKS','DATA_EVENTS','m4_events_va_v2','m4_events','clusters','assignments','unserved','backhaul','planning_runs','trips','route_legs','planned_events','mode_comparison','approvals','leg_logs','delivery_proofs','stock_movements','fuel_events','safety_events','gps_events','comparison','dashboard','alerts','carrier_tracking_links','forecast_eval','forecast_monthly','stock_plan','replenishment','reservation_releases','closing_inventory','WMS_STOCK_STAGING','ERP_ORDER_STAGING']);
function VA_demoCivil_(v,tz){
  if(v instanceof Date && Number.isFinite(v.getTime()))return Utilities.formatDate(v,tz,'yyyy-MM-dd');
  if(typeof v==='number'&&v>40000&&v<70000)return new Date(Date.UTC(1899,11,30)+Math.floor(v)*86400000).toISOString().slice(0,10);
  var s=String(v||'').trim(),m=s.match(/^(\d{4}-\d{2}-\d{2})(?:$|T| )/);if(!m)throw Error('Ngày dữ liệu không hợp lệ: '+s);
  var d=new Date(m[1]+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==m[1])throw Error('Ngày dữ liệu không tồn tại: '+s);return m[1];
}
function VA_demoAddDay_(day,delta){return new Date(Date.parse(day+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);}
function VA_demoShiftValue_(v,delta,tz,dateOnly){
  if(v===''||v==null)return '';
  var day=VA_demoCivil_(v,tz), next=VA_demoAddDay_(day,delta);
  if(dateOnly)return next;
  // Date and numeric serial preserve local clock time; explicit ISO strings preserve offset.
  if(v instanceof Date)return new Date(v.getTime()+delta*86400000);
  if(typeof v==='number')return v+delta;
  var s=String(v);if(/^\d{4}-\d{2}-\d{2}$/.test(s))return next;
  if(!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s))throw Error('Timestamp mô phỏng không hợp lệ: '+s);
  return next+s.slice(10);
}
function VA_demoRead_(ctx,id){var b=VA_block_(id,ctx);return {b:b,rows:b.count?b.sheet.getRange(b.dataStart,1,b.count,b.headers.length).getValues():[]};}
function VA_demoConfig_(ctx){var x=VA_demoRead_(ctx,'VA_CONFIG'),o={};x.rows.forEach(function(r){o[String(r[0])]=r[1];});return o;}
function VA_demoMapUpdate_(ctx,b,width,end){var l=VA_colName_(width),h=b.headerRow;ctx.map.getRange(b.meta.mapRow,3,1,9).setValues([['A'+h+':'+l+end,'A'+h+':'+l+h,'A'+(h+1)+':'+l+end,h,h+1,end,'A',width,end-h]]);}
function VA_demoCountFix_(ctx){
  var q=VA_demoRead_(ctx,'carrier_quotes'),caps={};q.rows.forEach(function(r){caps[String(r[q.b.headers.indexOf('quote_id')])]=Number(r[q.b.headers.indexOf('capacity_cars')]);});
  var changes=0,tz=ctx.db.getSpreadsheetTimeZone();
  [['carrier_service_constraints','reserved_slots'],['longhaul_return_scenarios','quantity_cars']].forEach(function(a){
    var x=VA_demoRead_(ctx,a[0]),i=x.b.headers.indexOf(a[1]);if(i<0)throw Error('Thiếu trường '+a.join('.'));
    var values=x.rows.map(function(r){var raw=r[i],n=Number(raw instanceof Date?VA_reservedSlotsRead_(raw,tz):raw),limit=a[0]==='carrier_service_constraints'?caps[String(r[0])]:Number.MAX_SAFE_INTEGER;if(raw===''||raw==null||!Number.isSafeInteger(n)||n<=0||!Number.isFinite(limit)||n>limit)throw Error(a.join('.')+' sai giá trị '+r[0]+'; không tự đoán số');return [n];});
    if(values.length){var range=x.b.sheet.getRange(x.b.dataStart,i+1,values.length,1);range.setNumberFormat('0');range.setValues(values);changes+=values.length;}
  });return changes;
}
function VA_demoPrepareReturn_(ctx){
  var s=VA_demoRead_(ctx,'longhaul_return_scenarios'),source=s.rows.map(function(r){return Object.fromEntries(s.b.headers.map(function(k,i){return [k,r[i]];}));}).find(function(x){return String(x.scenario_id)==='RET-DEMO-NS-01';});
  if(!source||String(source.status)!=='SIMULATION_ONLY'||Number(source.active_live)!==0||Number(source.approval_target_sim)!==1||String(source.condition)!=='NORMAL'||source.origin_id!=='D03'||source.destination_id!=='F01')throw Error('Thiếu kịch bản Bắc–Nam NS01 đã khai báo. Không tự tạo hàng.');
  var n=VA_demoRead_(ctx,'nodes'),nodes={};n.rows.forEach(function(r){var o=Object.fromEntries(n.b.headers.map(function(k,i){return [k,r[i]];}));nodes[String(o.node_id)]=o;});
  var sk=VA_demoRead_(ctx,'skus'),sku=sk.rows.find(function(r){return String(r[sk.b.headers.indexOf('sku_id')])===String(source.sku_id);});
  var from=nodes[source.origin_id],to=nodes[source.destination_id],qty=Number(source.quantity_cars),tz=ctx.db.getSpreadsheetTimeZone(),ready=VA_demoCivil_(source.ready_date,tz),due=VA_demoCivil_(source.deadline_date,tz);
  if(!from||!to||!sku||String(sku[sk.b.headers.indexOf('powertrain')])==='BEV'||!Number.isSafeInteger(qty)||qty<=0||!(Number(from.handling_cars_hour)>0&&Number(to.handling_cars_hour)>0)||due<ready)throw Error('NS01 thiếu dữ liệu nguồn hoặc không phù hợp an toàn.');
  var x=VA_demoRead_(ctx,'returns'),b=x.b,old=['return_id','pickup_id','dropoff_id','sku_id','qty_cars','earliest_min','latest_min','service_min','condition','quality_approved','status'],extra=['ready_date','pickup_deadline_date','return_deadline_date','return_deadline_min','return_unload_min','ev_safety_approved'],all=old.concat(extra),w=b.headers.length;
  if(b.headers.join('|')!==old.join('|')&&b.headers.join('|')!==all.join('|'))throw Error('Schema returns chưa tương thích.');
  var id='SIM-'+source.scenario_id,found=x.rows.findIndex(function(r){return String(r[0])===id;});
  if(found>=0){if(w!==17||Number(x.rows[found][4])!==qty||String(x.rows[found][8])!=='NORMAL')throw Error('Bản sao NS01 cũ không khớp nguồn.');return 'ALREADY_PRESENT';}
  var row=b.dataEnd+1,sh=b.sheet;function blank(r){return r.getValues().every(function(a){return a.every(function(v){return v===''||v==null;});})&&r.getFormulas().every(function(a){return a.every(function(v){return !v;});});}
  if(sh.getMaxColumns()<17||sh.getMaxRows()<row+1||!blank(sh.getRange(row,1,2,17))||w===11&&!blank(sh.getRange(b.headerRow,12,b.count+1,6)))throw Error('Thiếu vùng trống an toàn để thêm NS01; chưa ghi.');
  if(w===11)sh.getRange(b.headerRow,12,1,6).setValues([extra]);
  var rec=[id,source.origin_id,source.destination_id,source.sku_id,qty,Number(from.open_min),Number(from.close_min),Math.ceil(60*qty/Number(from.handling_cars_hour)),source.condition,1,'APPROVED',ready,due,due,Number(to.close_min),Math.ceil(60*qty/Number(to.handling_cars_hour)),0];
  sh.getRange(row,12,1,3).setNumberFormat('@');sh.getRange(row,1,1,17).setValues([rec]);sh.getRange(row,1).setNote('Chỉ mô phỏng, nguồn NS01; không phê duyệt thương mại/an toàn thật. NS02 không kích hoạt.');
  VA_demoMapUpdate_(ctx,b,17,row);return 'CREATED_SIMULATION_ONLY';
}
function VA_demoSetConfig_(ctx,day){var x=VA_demoRead_(ctx,'VA_CONFIG'),b=x.b,sh=b.sheet,values={planning_date:day,dashboard_year:Number(day.slice(0,4)),demo_data_anchor:day,demo_data_mode:'ROLLING_SCENARIO_COPY'},seen={};
  x.rows.forEach(function(r,i){var key=String(r[0]);if(Object.prototype.hasOwnProperty.call(values,key)){var c=sh.getRange(b.dataStart+i,2);c.setNumberFormat(key==='dashboard_year'?'0':'@');c.setValue(values[key]);seen[key]=true;}});
  var add=[];if(!seen.demo_data_anchor)add.push(['demo_data_anchor',day,'Mốc của bộ dữ liệu mô phỏng, không phải lịch sử thực','SIMULATION_ONLY']);if(!seen.demo_data_mode)add.push(['demo_data_mode','ROLLING_SCENARIO_COPY','Bản sao độc lập, không sử dụng cho sản xuất','SIMULATION_ONLY']);
  if(add.length){var row=b.dataEnd+1,area=sh.getRange(row,1,add.length+1,4);if(area.getValues().some(function(r){return r.some(function(v){return v!==''&&v!=null;});})||area.getFormulas().some(function(r){return r.some(Boolean);}))throw Error('Thiếu vùng trống VA_CONFIG');sh.getRange(row,2,add.length,1).setNumberFormat('@');sh.getRange(row,1,add.length,4).setValues(add);VA_demoMapUpdate_(ctx,b,4,b.dataEnd+add.length);}
}
function VA_taoDataDemoNgayHienTai(){
  var original=VA_db_();VA_mapAdmin_(original);
  var lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw Error('Đang có thao tác ghi khác.');var copy=null;
  try{
    var ctx=VA_mapContext_(original),cfg=VA_demoConfig_(ctx),tz=original.getSpreadsheetTimeZone();
    if(String(cfg.mode)!=='SIMULATION')throw Error('Chỉ cho phép bản dữ liệu mô phỏng.');
    var ledger=original.getSheetByName('MMT1_M4_ESG_V3');if(ledger&&ledger.getLastRow()>1&&ledger.getRange(2,2,ledger.getLastRow()-1,1).getValues().some(function(r){return String(r[0])!=='FACTOR';}))throw Error('Nhật ký ESG đã có giao dịch ngoài hệ số; hãy chọn bản mẫu nguồn chưa phát sinh nhật ký ESG để tạo demo mới.');
    // Fail closed on arbitrary live data. The unmarked original fixture must use the declared Jan 5 anchor.
    var anchor=cfg.demo_data_anchor?VA_demoCivil_(cfg.demo_data_anchor,tz):'2026-01-05';
    if(cfg.demo_data_anchor&&String(cfg.demo_data_mode)!=='ROLLING_SCENARIO_COPY')throw Error('Mốc demo thiếu dấu xác nhận.');
    var inv=VA_demoRead_(ctx,'inventory'),as=inv.b.headers.indexOf('as_of');if(as<0||!inv.rows.length||inv.rows.some(function(r){return VA_demoCivil_(r[as],tz)!==VA_demoAddDay_(anchor,-1);}))throw Error('Snapshot không còn là bộ dữ liệu mô phỏng gốc. Không dịch ngày tồn kho thực hoặc đã thay đổi.');
    var day=Utilities.formatDate(new Date(),'Asia/Ho_Chi_Minh','yyyy-MM-dd'),delta=Math.round((Date.parse(day+'T00:00:00Z')-Date.parse(anchor+'T00:00:00Z'))/86400000);
    if(!['Asia/Ho_Chi_Minh','Asia/Saigon','Asia/Bangkok','Asia/Hanoi','Etc/GMT-7'].includes(tz))
  throw Error('Múi giờ bảng nguồn không tương thích UTC+7: '+tz+'. Kiểm tra cài đặt Google Sheets.');
    // Validate all targeted blocks and date cells before copying. No modification to original.
    Object.keys(VA_DEMO_SHIFT_FIELDS_).forEach(function(id){var x=VA_demoRead_(ctx,id);VA_DEMO_SHIFT_FIELDS_[id].forEach(function(f){var j=x.b.headers.indexOf(f);if(j<0){if(id==='returns')return;throw Error('Thiếu '+id+'.'+f);}x.rows.forEach(function(r){if(r[j]!==''&&r[j]!=null)VA_demoShiftValue_(r[j],delta,tz,false);});});});
    VA_DEMO_RESET_TABLES_.forEach(function(id){VA_demoRead_(ctx,id);});
    copy=original.copy('VA_Logistics_Data_DEMO_'+day+'_'+Utilities.getUuid().slice(0,8));SpreadsheetApp.flush();
    var c=VA_mapContext_(copy),report={status:'WORKING',anchorFrom:anchor,anchorTo:day,shiftDays:delta,originalId:original.getId(),spreadsheetId:copy.getId(),url:copy.getUrl(),dateCells:0,cleared:[],countsFixed:0};
    Object.keys(VA_DEMO_SHIFT_FIELDS_).forEach(function(id){var x=VA_demoRead_(c,id);VA_DEMO_SHIFT_FIELDS_[id].forEach(function(f){var j=x.b.headers.indexOf(f);if(j<0)return;var only=['valid_from','valid_to','ready_date','deadline_date','pickup_deadline_date','return_deadline_date'].includes(f),values=x.rows.map(function(r){var v=r[j];if(v!==''&&v!=null)report.dateCells++;return [VA_demoShiftValue_(v,delta,tz,only)];});if(values.length){var rg=x.b.sheet.getRange(x.b.dataStart,j+1,values.length,1);if(only)rg.setNumberFormat('@');rg.setValues(values);}});});
    report.countsFixed=VA_demoCountFix_(c);
    VA_DEMO_RESET_TABLES_.forEach(function(id){var x=VA_demoRead_(c,id),b=x.b;if(b.count){b.sheet.getRange(b.dataStart,1,b.count,b.headers.length).clearContent();report.cleared.push({table:id,rows:b.count});}VA_demoMapUpdate_(c,b,b.headers.length,b.headerRow);});
    var session=copy.getSheetByName('_VA_M3_SESSIONS_V48');if(session&&session.getLastRow()>1)session.getRange(2,1,session.getLastRow()-1,session.getLastColumn()).clearContent();
    var vers=VA_demoRead_(c,'DATA_VERSIONS'),j=vers.b.headers.indexOf('last_event_id'),k=vers.b.headers.indexOf('updated_at');if(vers.rows.length&&j>=0)vers.b.sheet.getRange(vers.b.dataStart,j+1,vers.rows.length,1).clearContent();if(vers.rows.length&&k>=0)vers.b.sheet.getRange(vers.b.dataStart,k+1,vers.rows.length,1).setNumberFormat('@').setValues(vers.rows.map(function(){return [new Date().toISOString()];}));
    // Re-scan after writes, then update the one optional input and configuration.
    c=VA_mapContext_(copy);report.northSouth=VA_demoPrepareReturn_(c);c=VA_mapContext_(copy);VA_demoSetConfig_(c,day);SpreadsheetApp.flush();
    var check=VA_mapContext_(copy),rr=VA_demoRead_(check,'returns'),cfg2=VA_demoConfig_(check);if(VA_demoCivil_(cfg2.demo_data_anchor,tz)!==day||!rr.rows.some(function(r){return r[0]==='SIM-RET-DEMO-NS-01';})||VA_demoRead_(check,'m2_plans').rows.length||VA_demoRead_(check,'m3_plans').rows.length)throw Error('Kiểm tra sau ghi chưa đạt. Không chuyển SPREADSHEET_ID.');
    report.status='OK_SIMULATION_COPY';Logger.log(JSON.stringify(report,null,2));return report;
  }catch(e){if(copy)Logger.log('Bản sao chưa hoàn tất, KHÔNG sử dụng: '+copy.getUrl());throw e;}finally{lock.releaseLock();}
}
