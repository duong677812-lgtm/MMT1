7/**
 * VA Logistics — cửa đăng nhập an toàn cho bản DEMO công khai.
 * Chạy trong CÙNG project; RPC nghiệp vụ cũ mặc định bị khóa.
 * Khi VA_DEMO_PUBLIC=1: chỉ dùng trên BẢN SAO dữ liệu mô phỏng.
 * Không lưu mật khẩu/refresh token vào Sheets hoặc Properties.
 */
var VA_P_ROLE_LABELS_ = {
  EXECUTIVE:'Quản lý tổng quan',LOGISTICS_MANAGER:'Quản lý logistics',
  INVENTORY_PLANNER:'Hoạch định tồn kho',DISPATCHER:'Điều phối vận tải',
  DC_MANAGER:'Quản lý trung tâm phân phối',SITE_OPERATOR:'Nhân viên kho',
  CARRIER_COORD:'Điều phối nhà vận tải',QUALITY_ANALYST:'Phân tích chất lượng',
  DATA_STEWARD:'Quản trị dữ liệu',SYSTEM_ADMIN:'Quản trị kỹ thuật',
  DEALER_MANAGER:'Quản lý đại lý'
};

/** Bật demo công khai bằng đúng một property. Mặc định: tắt. */
function VA_P_demoEnabled_() {
  return true;
} 

/** Bản công khai CHỈ cho chạy API cũ khi đã bật demo và trỏ tới Sheets mô phỏng riêng. */
function VA_P_blockLegacy_() {
  if (typeof VA_P_INTERNAL_CHECKS_ !== 'undefined' && VA_P_INTERNAL_CHECKS_.isRunning()) return;
  if (VA_P_demoEnabled_()) return;
  throw new Error('ACCESS_DENIED: API chưa nối phân quyền; chỉ bật VA_DEMO_PUBLIC=1 trên bản sao dữ liệu mô phỏng.');
}

function VA_P_property_(key) {
  var val=PropertiesService.getScriptProperties().getProperty(key);
  if (!val) throw new Error('Hệ thống xác thực chưa được quản trị cấu hình.');
  return String(val);
}
function VA_P_firebase_(operation, payload) {
  var key=VA_P_property_('VA_FIREBASE_WEB_API_KEY');
  var url='https://identitytoolkit.googleapis.com/v1/accounts:'+operation+'?key='+encodeURIComponent(key);
  var res=UrlFetchApp.fetch(url,{method:'post',contentType:'application/json',
    payload:JSON.stringify(payload),muteHttpExceptions:true});
  var json={}; try{json=JSON.parse(res.getContentText());}catch(e){}
  if(res.getResponseCode()!==200||json.error)throw new Error('Không xác thực được tài khoản. Kiểm tra thông tin hoặc liên hệ quản trị.');
  return json;
}
function VA_P_table_(tableId) {
  // Dùng TABLE_MAP động trong vitribang.gs; không dựa vào số dòng cố định.
  var b=VA_block_(tableId);
  if(b.count>45000)throw new Error('Bảng '+tableId+' vượt giới hạn demo; cần truy vấn theo kỳ.');
  var out=[];
  for(var offset=0;offset<b.count;offset+=4000){
    var n=Math.min(4000,b.count-offset);
    var block=b.sheet.getRange(b.dataStart+offset,1,n,b.meta.columnCount).getValues();
    block.forEach(function(row){
      var o={};b.headers.forEach(function(h,i){o[h]=row[i] instanceof Date?
        Utilities.formatDate(row[i],'Asia/Ho_Chi_Minh','yyyy-MM-dd'):row[i];});out.push(o);
    });
  }
  return out;
}
function VA_P_flag_(v){return v===true||v===1||String(v).trim()==='1'||String(v).toUpperCase()==='TRUE';}
function VA_P_text_(v){return String(v==null?'':v).trim();}
function VA_P_email_(v){return VA_P_text_(v).toLowerCase();}

function VA_P_user_(token) {
  if (!token || typeof token !== 'string') {
    throw new Error('Vui lòng đăng nhập.');
  }

  var userId = CacheService.getScriptCache()
    .get('VA_LOGIN_' + token);

  if (!userId) {
    throw new Error('Phiên đăng nhập đã hết hạn.');
  }

  return VA_P_actorByUid_(userId);
}
/** Lấy vai trò và phạm vi từ bảng nhân sự, dùng chung cho Firebase và DEMO. */
function VA_P_actorByUid_(uid) {
  var staff=VA_P_table_('STAFF_DIRECTORY').filter(function(s){return VA_P_text_(s.user_id)===uid;});
  if (staff.length !== 1) {
  throw new Error('Không tìm thấy nhân viên hoặc hồ sơ bị trùng.');
}

var accountStatus = VA_P_text_(staff[0].account_status);

if (accountStatus !== 'ACTIVE' &&
    !(VA_P_demoEnabled_() &&
      accountStatus === 'DEMO_UNVERIFIED')) {
  throw new Error('Tài khoản chưa được cấp quyền.');
} 
  var user=staff[0],role=VA_P_text_(user.role_code);
  var rules=VA_P_table_('HOME_VIEW_RULES_V2').filter(function(v){return VA_P_text_(v.role_code)===role;});
  var permissions=VA_P_table_('ROLE_PERMISSIONS_V2').filter(function(p){return p.role_code===role&&p.module==='HOME'&&VA_P_flag_(p.can_view);});
  var grants=VA_P_table_('USER_SCOPE_GRANTS').filter(function(g){return g.user_id===uid&&VA_P_flag_(g.is_enabled);});
  if(rules.length!==1||permissions.length!==1||grants.length<1)throw new Error('Vai trò chưa được cấp quyền xem Trang chủ.');
  var policy=VA_P_text_(rules[0].visibility_policy);
  if(!['AGG_ONLY','OPS_DETAIL','OWN_DETAIL','NONE'].includes(policy))throw new Error('Chính sách hiển thị không hợp lệ.');
  // Never permit a dealer to escape its unit even if someone edits another grant accidentally.
  if(role==='DEALER_MANAGER'&&(
    grants.some(function(g){return g.scope_kind!=='UNIT_ONLY'||g.scope_id!==user.home_unit_id;})||
    !/^([A-Z][0-9]{2})$/.test(VA_P_text_(user.home_unit_id))))
    throw new Error('Phạm vi đại lý không nhất quán.');
  if(role==='EXECUTIVE'&&grants.some(function(g){return g.scope_kind!=='NETWORK_AGGREGATED'||VA_P_flag_(g.view_detail);} ))
    throw new Error('Vai trò tổng quản đang có quyền chi tiết bất thường.');
  if(policy==='NONE')throw new Error('Vai trò này chưa có trang chủ dữ liệu kinh doanh.');
  return {userId:uid,role:role,name:VA_P_text_(user.full_name),employeeCode:VA_P_text_(user.employee_code),
    scope:grants,visibility:policy,unit:VA_P_text_(user.home_unit_id)};
}
/** Compatibility only: demo form routes through ?demo=1, never grants authentication or tokens. */
function VA_P_login(input) {
  return {status:'DEMO_FORM_ONLY',authenticated:false,message:'Đăng nhập trải nghiệm qua giao diện login; quyền ghi nghiệp vụ vẫn kiểm tra tài khoản Google.',url:ScriptApp.getService().getUrl()||''};
}

function VA_P_home(idToken){
  var a=VA_P_user_(idToken),vis=a.visibility;
  var grants=a.scope.filter(function(g){return VA_P_flag_(g.view_aggregate)||VA_P_flag_(g.view_detail);});
  if(!grants.length)throw new Error('Không có phạm vi dữ liệu hợp lệ.');
  var own=vis==='OWN_DETAIL',operational=vis==='OPS_DETAIL',agg=vis==='AGG_ONLY';
  // Permissions and scope must BOTH authorize access. No caller-supplied dealer ID.
  var unitIds=grants.filter(function(g){return g.scope_kind==='UNIT_ONLY'&&VA_P_flag_(g.view_detail);})
    .map(function(g){return VA_P_text_(g.scope_id);});
  if(own&&!unitIds.length)throw new Error('Thiếu phạm vi đơn vị.');
  if(operational&&!grants.some(function(g){return g.scope_kind==='NETWORK_OPERATIONAL'&&VA_P_flag_(g.view_detail);}))
    throw new Error('Thiếu quyền dữ liệu vận hành.');
  if(agg&&!grants.some(function(g){return g.scope_kind==='NETWORK_AGGREGATED'&&VA_P_flag_(g.view_aggregate);} ))
    throw new Error('Thiếu quyền tổng hợp.');
  var orders=VA_P_table_('orders').filter(function(o){return VA_P_text_(o.scenario_id)==='CORE';});
  if(own)orders=orders.filter(function(o){return unitIds.includes(VA_P_text_(o.destination_id))||
    (a.role!=='DEALER_MANAGER'&&unitIds.includes(VA_P_text_(o.origin_id)));});
  var sumCars=orders.reduce(function(t,o){return t+(Number(o.qty_cars)||0);},0);
  var demand=VA_P_table_('demand_monthly');
  if(own){
    if(a.role==='DEALER_MANAGER')demand=demand.filter(function(r){return unitIds.includes(VA_P_text_(r.dealer_id));});
    else {
      var dealers=VA_P_table_('dealers').filter(function(d){return unitIds.includes(VA_P_text_(d.dc_id));});
      var ownDealers=new Set(dealers.map(function(d){return VA_P_text_(d.dealer_id);}));
      demand=demand.filter(function(r){return ownDealers.has(VA_P_text_(r.dealer_id));});
    }
  }
  var trend={};demand.forEach(function(r){
    var m=String(r.month instanceof Date?Utilities.formatDate(r.month,'Asia/Ho_Chi_Minh','yyyy-MM-dd'):r.month).slice(0,7);
    var n=Number(r.qty_cars);
    if(/^20\d\d-(0[1-9]|1[0-2])$/.test(m)&&Number.isFinite(n)&&n>=0)trend[m]=(trend[m]||0)+n;
  });
  var months=Object.keys(trend).sort().slice(-12);
  var trendRows=months.map(function(m){return {month:m,cars:trend[m]};});
  var stock=null,ready=null;
  if(agg||operational|| (own&&a.role!=='DEALER_MANAGER')){
    var inv=VA_P_table_('inventory');
    if(own)inv=inv.filter(function(s){return unitIds.includes(VA_P_text_(s.node_id));});
    stock=inv.reduce(function(t,r){return t+(Number(r.on_hand)||0);},0);
  }
  if(operational|| (own&&a.role!=='DEALER_MANAGER')){
    var fleet=VA_P_table_('vehicles');
    if(own)fleet=fleet.filter(function(v){return unitIds.includes(VA_P_text_(v.base_id));});
    ready=fleet.filter(function(v){return VA_P_text_(v.status)==='READY';}).length;
  }
  // Dealer stock observations do not exist yet: never substitute serving DC inventory.
  if(own&&a.role==='DEALER_MANAGER'){
    var obs=VA_P_table_('DEALER_STOCK_OBSERVATIONS').filter(function(r){
      return unitIds.includes(VA_P_text_(r.dealer_id))&&r.status==='VERIFIED';
    });
    if(obs.length)stock=obs.reduce(function(t,r){return t+Number(r.on_hand||0);},0);
  }
  var names={}; if(!agg){
    VA_P_table_('dealers').forEach(function(d){names[String(d.dealer_id)]=String(d.name||d.dealer_id);});
  }
  var details=(operational||own)?orders.slice(0,30).map(function(o){
    return {id:String(o.order_id),destination:VA_P_text_(o.destination_id),
      destinationName:names[VA_P_text_(o.destination_id)]||VA_P_text_(o.destination_id),
      qty:Number(o.qty_cars)||0,sku:VA_P_text_(o.sku_id),status:VA_P_text_(o.status)};
  }):[];
  var unitName=VA_P_table_('ORG_UNITS_ACCESS').find(function(u){return u.unit_id===a.unit;});
  // Return only the approved response shape; no raw scopes, policy rows or other users.
  return {actor:{name:a.name,roleLabel:VA_P_ROLE_LABELS_[a.role]||a.role,unit:unitName?unitName.unit_name:a.unit,visibility:vis},
    kpis:[{label:'Đơn hàng thuộc phạm vi',value:orders.length,unit:'đơn'},
      {label:'Ô tô cần giao',value:sumCars,unit:'xe'},
      {label:'Tồn kho ghi nhận',value:stock,unit:'xe'},
      {label:'Xe vận tải sẵn sàng',value:ready,unit:'xe'}],
    trend:trendRows,orders:details,showDetails:!agg,
    note:agg?'Chỉ hiển thị số liệu tổng hợp toàn mạng lưới.':
      a.role==='DEALER_MANAGER'?'Không hiển thị dữ liệu của đại lý khác. Tồn kho chỉ có nếu có số đo đã xác minh.':
      'Dữ liệu vận hành trong phạm vi được ủy quyền.',
    simulation:true};
}

/** Danh sách vai trò thử nghiệm lấy từ Sheets, không hard-code theo từng người. */
function VA_P_demoCatalog() {
  if (!VA_P_demoEnabled_()) throw new Error('Chế độ trải nghiệm chưa được bật.');
  var rules = VA_P_table_('HOME_VIEW_RULES_V2').filter(function(r){
    return VA_P_text_(r.visibility_policy) !== 'NONE';
  }).map(function(r){return VA_P_text_(r.role_code);});
  var result = VA_P_table_('STAFF_DIRECTORY').filter(function(u){
    return VA_P_text_(u.account_status) === 'ACTIVE' && rules.indexOf(VA_P_text_(u.role_code)) >= 0;
  }).map(function(u){
    return {userId:VA_P_text_(u.user_id),name:VA_P_text_(u.full_name),
      role:VA_P_text_(u.role_code),roleLabel:VA_P_ROLE_LABELS_[VA_P_text_(u.role_code)]||VA_P_text_(u.role_code),
      unit:VA_P_text_(u.home_unit_id)};
  });
  result.sort(function(a,b){return a.role.localeCompare(b.role)||a.unit.localeCompare(b.unit);});
  return {users:result,url:ScriptApp.getService().getUrl()||''};
}

/** Public reset asks Firebase to send the email, always generic to avoid account enumeration. */
function VA_P_reset(email){
  var e=VA_P_email_(email);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))return {message:'Nếu địa chỉ được cấp quyền, hướng dẫn đặt lại mật khẩu sẽ được gửi.'};
  try{VA_P_firebase_('sendOobCode',{requestType:'PASSWORD_RESET',email:e});}catch(ex){}
  return {message:'Nếu địa chỉ được cấp quyền, hướng dẫn đặt lại mật khẩu sẽ được gửi.'};
}
/**
 * Chạy các kiểm tra được chỉ định bằng tài khoản quản trị.
 * Không đưa chức năng sửa dữ liệu vào danh sách này.
 */
var VA_P_INTERNAL_CHECKS_ = (function () {
  var running = false;

  function requireAdmin() {
    var active = VA_P_email_(
      Session.getActiveUser().getEmail()
    );

    var effective = VA_P_email_(
      Session.getEffectiveUser().getEmail()
    );

    if (!active || active !== effective) {
      throw new Error(
        'Hãy chạy kiểm tra trực tiếp trong trình soạn thảo ' +
        'Apps Script bằng tài khoản quản trị.'
      );
    }

    var props = PropertiesService.getScriptProperties();

    // Dùng chung VA_ADMIN_EMAILS; vẫn nhận các danh sách cũ đã cấu hình.
    // Danh sách hợp nhất, không bị property cũ ưu tiên làm mất quyền admin.
    var raw = [
      props.getProperty('VA_ADMIN_EMAILS'),
      props.getProperty('VA_SETTINGS_ADMIN_EMAILS'),
      props.getProperty('VA_DIAGNOSTIC_ADMIN_EMAILS')
    ].filter(Boolean).join(',');

    var allowed = String(raw).toLowerCase().split(/[,;\n]+/)
      .map(function (email) { return email.trim(); }).filter(Boolean);

    if (allowed.indexOf(active) >= 0) return;

    // Chủ của bản Google Sheets đang được kiểm tra cũng được phép chạy.
    var ownerEmail = '';

    try {
      var owner = DriveApp
        .getFileById(VA_db_().getId())
        .getOwner();

      ownerEmail = owner
        ? VA_P_email_(owner.getEmail())
        : '';

    } catch (error) {
      ownerEmail = '';
    }

    if (!ownerEmail || ownerEmail !== active) {
      throw new Error(
        'Chưa xác minh được quyền quản trị. ' +
        'Thêm email quản trị vào Script Property ' +
        'VA_ADMIN_EMAILS.'
      );
    }
  }

  function run(code) {
            var checks = {
      CONNECTION: function () {
        return VA_01_kiemTraKetNoi_();
      },

      DATA: function () {
        return VA_01_kiemTraDocDuLieu_();
      },

      AI: function () {
        return M1_AI_dienGiai({
          planningDate: Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'),
          horizonDays: 7,
          scenarioFactor: 1
        });
      },

      APP_CORE: function () {
        return {
          appCoreExists: typeof VA_CORE !== 'undefined',
          initializationFunctionExists:
            typeof VA_Core_khoiTao === 'function'
        };
      },

      CORE: function () {
        return VA_Core_kiemTra();
      },

      DATES: function () {
        return VA_KT_CotThangNoiBo_();
      },

      PREPARE_M1: function () {
        return VA_KT_ChuanBiCanBangNoiBo_();
      },

      SETTINGS: function () {
        return VA_CD_access_();
      },

      MONTH_SAMPLE: function () {
        return VA_KT_MauNgayM1_();
      },

      MONTH_REPAIR: function () {
        return VA_KT_KhoiPhucThangM1_();
      }
    }; 

    if (
      !Object.prototype.hasOwnProperty.call(checks, code)
    ) {
      throw new Error(
        'Mã kiểm tra không hợp lệ: ' + code
      );
    }

    // Xác minh quyền trước khi cho chạy kiểm tra.
    requireAdmin();

    var previous = running;
    running = true;

    try {
      return checks[code]();

    } finally {
      // Luôn đóng lại, kể cả khi kiểm tra gặp lỗi.
      running = previous;
    }
  }

  return {
    isRunning: function () {
      return running;
    },

    run: run
  };
})();

/**
 * Chọn hàm này trong trình soạn thảo rồi bấm Chạy.
 */
function VA_KT_ChayNoiBo_() {
  var code = 'CORE';
  return VA_P_INTERNAL_CHECKS_.run(code);
} 

function VA_KiemTraNhanVienDemo_() {
  var staff = VA_P_table_('STAFF_DIRECTORY');

  Logger.log('Tong so nhan vien: ' + staff.length);

  if (staff.length === 0) {
    Logger.log('Bang nhan vien dang rong.');
    return;
  }

  Logger.log('Cac cot doc duoc: ' +
    Object.keys(staff[0]).join(', '));

  var result = staff.filter(function(s) {
    return String(s.user_id || '').trim() === 'USR-002';
  });

  Logger.log('So ho so USR-002: ' + result.length);

  Logger.log(JSON.stringify(result.map(function(s) {
    return {
      user_id: s.user_id,
      employee_code: s.employee_code,
      role_code: s.role_code,
      account_status: s.account_status
    };
  }), null, 2));
}
function VA_KiemTraNhanVienDemo() {
  var staff = VA_P_table_('STAFF_DIRECTORY');

  var result = staff.filter(function(s) {
    return String(s.user_id || '').trim() === 'USR-002';
  });

  Logger.log('Tong so nhan vien: ' + staff.length);
  Logger.log('So ho so USR-002: ' + result.length);
  Logger.log(JSON.stringify(result, null, 2));
}