/**
LỚP ĐIỀU PHỐI DỮ LIỆU CHUNG (v1.0)
 */

var VA_CORE = (function() {
  // Các key có nghĩa là "đầu vào hoặc màn hình đã bị thay đổi/cần làm mới";
  // tăng version KHÔNG có nghĩa thuật toán phía sau đã tính lại xong.
  var KEYS = [
    'PROFILE', 'CONFIG',
    'M1_DEMAND', 'M1_STOCK', 'M1_VIEW',
    'M2_ORDERS', 'M2_FLEET', 'M2_VIEW',
    'M3_NETWORK', 'M3_VIEW',
    'M4_EXECUTION', 'M4_VIEW',
    'HOME_VIEW', 'IMPORTS'
  ];

  var EVENT_KEYS = {
    PROFILE_UPDATED: ['PROFILE'],
    CONFIG_UPDATED: ['CONFIG','M1_VIEW','M2_VIEW','M3_VIEW','M4_VIEW','HOME_VIEW'],
    MONTHLY_DEMAND_IMPORTED: ['M1_DEMAND','M1_VIEW','HOME_VIEW','IMPORTS'],
    STOCK_SNAPSHOT_IMPORTED: ['M1_STOCK','M1_VIEW','M2_VIEW','M3_VIEW','HOME_VIEW','IMPORTS'],
    ORDER_CONFIRMED: ['M2_ORDERS','M2_VIEW','M3_VIEW','HOME_VIEW'],
    FLEET_UPDATED: ['M2_FLEET','M2_VIEW','M3_VIEW','HOME_VIEW'],
    NETWORK_UPDATED: ['M3_NETWORK','M3_VIEW','HOME_VIEW'],
    M1_REPLENISHMENT_APPROVED: ['M2_ORDERS','M1_VIEW','M2_VIEW','M3_VIEW','HOME_VIEW'],
    M1_REPLENISHMENT_CANCELLED: ['M2_ORDERS','M1_VIEW','M2_VIEW','M3_VIEW','HOME_VIEW'],
    M2_PLAN_PROPOSED: ['M2_VIEW','M3_VIEW'],
    M3_TRIP_APPROVED: ['M3_VIEW','M4_VIEW','HOME_VIEW'],
    TRIP_DISPATCHED: ['M1_STOCK','M1_VIEW','M4_EXECUTION','M4_VIEW','HOME_VIEW'],
    DELIVERY_RECEIVED: ['M1_STOCK','M1_VIEW','M4_EXECUTION','M4_VIEW','HOME_VIEW'],
    ACTUALS_RECORDED: ['M4_EXECUTION','M4_VIEW','HOME_VIEW']
  };

  function assert_(condition, message) {
    if (!condition) throw new Error('[AppCore] ' + message);
  }
  function exactHeaders_(block, expected) {
    assert_(JSON.stringify(block.headers) === JSON.stringify(expected),
      'Sai header ' + block.meta.id + ': ' + block.headers.join(','));
  }
  function ensureStructure_() {
    var v = VA_block_('DATA_VERSIONS');
    var e = VA_block_('DATA_EVENTS');
    exactHeaders_(v, ['dataset_key','version','updated_at','last_event_id']);
    exactHeaders_(e, ['event_id','event_type','source_module','entity_type','entity_id','actor_id','occurred_at','request_id','detail_ref']);
    return { versions: v, events: e };
  }

  // Đọc nhanh 14 hàng bảng phiên bản; KHÔNG đọc toàn bộ 70 bảng.
  function versionRows_() {
    var info = VA_readTable_('DATA_VERSIONS', {limit: 100});
    assert_(info.total <= 100, 'DATA_VERSIONS bất thường (>100 dòng)');
    var out = {};
    info.rows.forEach(function (r) {
      var k = String(r.dataset_key || '').trim();
      assert_(KEYS.indexOf(k) >= 0, 'Dataset key lạ: ' + k);
      assert_(!Object.prototype.hasOwnProperty.call(out,k), 'Trùng dataset key: ' + k);
      var n = Number(r.version);
      assert_(Number.isInteger(n) && n >= 0, 'Version không hợp lệ: ' + k);
      out[k] = n;
    });
    return out;
  }

  function missing_(current) {
    return KEYS.filter(function(k){ return !Object.prototype.hasOwnProperty.call(current,k); });
  }

  /** Dùng để đọc dữ liệu ghi khi ĐÃ nắm LockService; không được gọi VA_appendRow_ ở đây. */
  function appendUnlocked_(tableId, obj, expectedHeaders) {
    var b = VA_block_(tableId);
    exactHeaders_(b, expectedHeaders);
    var row = VA_toRow_(b.headers, obj);
    assert_(String(row[0] || '').trim().length > 0, 'ID trống cho bảng ' + tableId);
    // Chèn vào khối đang quản lý; các bảng nằm dưới tự dịch dòng.
    b.sheet.insertRowsAfter(b.dataEnd, 1);
    b.sheet.getRange(b.dataEnd + 1, 1, 1, b.meta.columnCount).setValues([row]);
  }

  function bumpUnlocked_(affected, eventId, nowIso) {
    var b = VA_block_('DATA_VERSIONS');
    exactHeaders_(b, ['dataset_key','version','updated_at','last_event_id']);
    assert_(b.count === KEYS.length, 'Chưa khởi tạo đủ DATA_VERSIONS. Chạy VA_Core_khoiTao()');
    var rows = b.sheet.getRange(b.dataStart, 1, b.count, 4).getValues();
    var seen = {};
    rows.forEach(function(row) {
      var key = String(row[0]);
      assert_(KEYS.indexOf(key) >= 0 && !seen[key], 'Key rỗng, trùng hoặc không thuộc hệ thống: ' + key);
      seen[key] = true;
      if (affected.indexOf(key) >= 0) {
        var n = Number(row[1]);
        assert_(Number.isInteger(n) && n >= 0, 'Phiên bản lỗi: ' + key);
        row[1] = n + 1;
        row[2] = nowIso;
        row[3] = eventId;
      }
    });
    assert_(KEYS.every(function(k){ return seen[k]; }), 'Thiếu key DATA_VERSIONS');
    b.sheet.getRange(b.dataStart, 1, b.count, 4).setValues(rows);
  }

  function assertText_(value, label, maxLen) {
    assert_(typeof value === 'string' && value.trim() && value.length <= maxLen,
      label + ' phải là chuỗi không rỗng, tối đa ' + maxLen + ' ký tự');
    return value.trim();
  }

  /**
   * HỢP ĐỒNG DÙNG CHO MODULE TƯƠNG LAI, KHÔNG GỌI TRỰC TIẾP TỪ WEB.
   * Ví dụ module đã xác thực quyền có thể gọi:
   *   VA_Core_withMutation_({eventType:'ORDER_CONFIRMED', sourceModule:'M2',
   *     entityType:'orders',entityId:'ORD-...', actorId:'USER-...',
   *     requestId:'unique-request-id', expectedVersions:{M2_ORDERS:0}},
   *     function(){ ghi_don_tai_day; }); // minh hoa, khong phai code chay
   *
   * Mutator phải tự validate nghiệp vụ + quyền, không gọi VA_appendRow_
   * hay VA_replaceCalculated_ vì các hàm đó lấy lock lần nữa.
   * Google Sheets KHÔNG có giao dịch rollback nhiều bảng: không coi đoạn
   * này là giao dịch ACID. Luồng ghi nhiều bảng phải có idempotency và
   * kế hoạch phục hồi lỗi riêng trước khi kích hoạt trên website.
   */
  function withMutation_(event, mutate) {
    assert_(event && typeof event === 'object', 'Thiếu mô tả sự kiện');
    assert_(typeof mutate === 'function', 'Phải cung cấp hàm cập nhật dữ liệu');
    var kind = assertText_(event.eventType,'eventType',64);
    assert_(Object.prototype.hasOwnProperty.call(EVENT_KEYS,kind), 'Sự kiện chưa được hỗ trợ: ' + kind);
    var sourceModule = assertText_(event.sourceModule,'sourceModule',32);
    var entityType = assertText_(event.entityType,'entityType',64);
    var entityId = assertText_(event.entityId,'entityId',180);
    var actorId = assertText_(event.actorId,'actorId',180);
    var requestId = assertText_(event.requestId,'requestId',180);
    var expected = event.expectedVersions || {};
    assert_(typeof expected === 'object' && !Array.isArray(expected), 'expectedVersions sai');
    Object.keys(expected).forEach(function(k) {
      assert_(KEYS.indexOf(k)>=0 && Number.isInteger(expected[k]) && expected[k]>=0,
        'expectedVersions không hợp lệ: '+k);
    });

    var lock = LockService.getScriptLock();
    assert_(lock.tryLock(20000), 'Không lấy được khóa ghi, thử lại sau');
    try {
      ensureStructure_();
      var versions = versionRows_();
      assert_(missing_(versions).length === 0, 'Chưa khởi tạo DATA_VERSIONS');
      var evBlock = VA_block_('DATA_EVENTS');
      // request_id là idempotency key: cùng thao tác chỉ ghi đúng một lần.
      // Đặt giới hạn để không quét bảng không kiểm soát ở bản prototype.
      assert_(evBlock.count <= 20000, 'DATA_EVENTS quá lớn; cần phân trang/lưu trữ chuyên dụng');
      if (evBlock.count) {
        var existing = evBlock.sheet.getRange(evBlock.dataStart, 1, evBlock.count, 9).getValues();
        var old = existing.find(function(r){ return String(r[7]) === requestId; });
        if (old) return {status:'ALREADY_APPLIED', eventId:String(old[0]), requestId:requestId};
      }
      Object.keys(expected).forEach(function(k) {
        assert_(versions[k] === expected[k], 'STALE_DATA: '+k+' đã thay đổi ('+expected[k]+' → '+versions[k]+')');
      });
      // Hàm module phải ghi nghiệp vụ và trả kết quả có thể serialize.
      var mutationResult = mutate();
      var now = new Date().toISOString();
      var eventId = 'EV-' + Utilities.getUuid();
      appendUnlocked_('DATA_EVENTS', {
        event_id:eventId, event_type:kind, source_module:sourceModule,
        entity_type:entityType, entity_id:entityId, actor_id:actorId,
        occurred_at:now, request_id:requestId, detail_ref:String(event.detailRef || '')
      }, ['event_id','event_type','source_module','entity_type','entity_id','actor_id','occurred_at','request_id','detail_ref']);
      bumpUnlocked_(EVENT_KEYS[kind],eventId,now);
      SpreadsheetApp.flush();
      return {status:'OK', eventId:eventId, requestId:requestId,
        affected:EVENT_KEYS[kind].slice(), result:mutationResult};
    } finally {
      lock.releaseLock();
    }
  }

  return {
    KEYS: KEYS,
    EVENT_KEYS: EVENT_KEYS,
    ensureStructure_:ensureStructure_,
    versionRows_:versionRows_,
    missing_:missing_,
    withMutation_:withMutation_
  };
})();

/** CHẠY 1 LẦN. Chỉ thêm các dòng version=0, KHÔNG tạo sự kiện giả. */
function VA_Core_khoiTao() {
  var lock=LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('Đang có thao tác ghi khác');
  try {
    VA_CORE.ensureStructure_();
    var versions=VA_CORE.versionRows_();
    var missing=VA_CORE.missing_(versions);
    if (missing.length) {
      var block=VA_block_('DATA_VERSIONS');
      block.sheet.insertRowsAfter(block.dataEnd,missing.length);
      var rows=missing.map(function(k){return [k,0,'',''];});
      block.sheet.getRange(block.dataEnd+1,1,rows.length,4).setValues(rows);
      SpreadsheetApp.flush();
    }
    var now=VA_CORE.versionRows_();
    var result={status:'OK',table:'DATA_VERSIONS',total:VA_CORE.KEYS.length,
      created:missing.length,versions:now};
    Logger.log(JSON.stringify(result,null,2));
    return result;
  } finally {lock.releaseLock();}
}

/** KIỂM TRA CHỈ ĐỌC: không thay đổi Excel, không gọi Gemini. */
function VA_Core_kiemTra() {
  VA_CORE.ensureStructure_();
  var versions=VA_CORE.versionRows_();
  var missing=VA_CORE.missing_(versions);
  var events=VA_readTable_('DATA_EVENTS',{limit:1});
  var links=VA_readTable_('WORKFLOW_LINKS',{limit:1});
  var imports=VA_readTable_('IMPORT_BATCHES',{limit:1});
  var result={status:missing.length?'CHECK':'OK',versionKeys:Object.keys(versions).length,
    expectedKeys:VA_CORE.KEYS.length,missingKeys:missing,
    events:events.total,workflowLinks:links.total,importBatches:imports.total};
  Logger.log(JSON.stringify(result,null,2));
  if (missing.length) throw new Error('Chưa khởi tạo đủ phiên bản: '+missing.join(','));
  return result;
}

/** API CHỈ ĐỌC cho UI: dùng khi chuyển trang/refresh để phát hiện dữ liệu đổi. */
function VA_getVersions() {
  var versions=VA_CORE.versionRows_();
  var missing=VA_CORE.missing_(versions);
  return {status:missing.length?'NOT_INITIALIZED':'OK',versions:versions,
    missingKeys:missing,meaning:'Version thay đổi nghĩa là cần tải/tính lại; không có nghĩa dữ liệu đã tự được tối ưu lại.'};
}

/** Nền bootstrap ban đầu; hồ sơ cá nhân được bổ sung ở bước Tài khoản. */
function VA_bootstrap() {
  var v=VA_getVersions();
  return {status:v.status,app:'VA AI Logistics',
    menu:['Trang chủ','Dự báo & Tồn kho','Gom đơn & Phân xe','Tối ưu vận tải',
      'Theo dõi & Báo cáo ESG','Cài đặt hệ thống','Tài khoản'],
    profile:null,profileStatus:'PENDING_ACCOUNT_MODULE',
    moduleVersions:v.versions};
}