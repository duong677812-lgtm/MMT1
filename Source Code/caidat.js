function VA_CD_urlTrangChu() {
  VA_P_blockLegacy_();
  return ScriptApp.getService().getUrl() || '';
}

function VA_CD_view_(mode) {
  const t = HtmlService.createTemplateFromFile('caidatweb');
  t.displayMode = mode;
  t.webAppUrl = VA_CD_urlTrangChu();

  return t.evaluate()
    .setTitle('VA Logistics | Cài đặt hệ thống')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function VA_CD_trangWeb_() {
  return VA_CD_view_('web');
}

function VA_mocaidatweb() {
  VA_P_blockLegacy_();
  const html = VA_CD_view_('sheet').setWidth(1080).setHeight(700);
  SpreadsheetApp.getUi().showModelessDialog(
    html, 'VA Logistics · Cài đặt hệ thống'
  );
}

function VA_CD_access_() {
  let email = '';

  try {
    email = String(VA_TaiKhoan_current_().email || '')
      .trim().toLowerCase();
  } catch (err) {
    return {email: '', canEdit: false, message: err.message};
  }

// BẢO MẬT: trước đây mọi người có tài khoản Google đều sửa được khóa API.
  // Nay chỉ email trong VA_SETTINGS_ADMIN_EMAILS (hoặc chủ bảng tính khi chưa cấu hình).
  const props = PropertiesService.getScriptProperties();
  const admins = String([props.getProperty('VA_ADMIN_EMAILS'), props.getProperty('VA_SETTINGS_ADMIN_EMAILS')].filter(Boolean).join(','))
    .toLowerCase().split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  let canEdit = false;

  if (email && admins.length) {
    canEdit = admins.indexOf(email) >= 0;

  } else if (email) {
    try {
      const ownerEmail = String(
        DriveApp.getFileById(VA_db_().getId())
          .getOwner()
          .getEmail() || ''
      ).trim().toLowerCase();

      canEdit = ownerEmail === email;
    } catch (err) {
      canEdit = false;
      Logger.log('Lỗi kiểm tra chủ sở hữu: ' + err.message);
    }
  }


  const message = canEdit ? '' :
    'Bạn chưa có quyền chỉnh Cài đặt. Chủ dự án mở Cài đặt dự án → ' +
    'Thuộc tính tập lệnh, thêm email quản trị vào VA_ADMIN_EMAILS rồi lưu.';

  return {email, canEdit, message};
}

function VA_CD_admin_() {
  const access = VA_CD_access_();
  if (!access.canEdit) {
    throw new Error(access.message || 'Thiếu quyền quản trị.');
  }
  return access.email;
}

function VA_CD_defs_() {
  return [
    ['planning_date', 'Ngày kịch bản mô phỏng', 'Kế hoạch', 'date', 'sheet'],
    ['horizon_days', 'Số ngày lập kế hoạch', 'Kế hoạch', 'days', 'sheet'],
    ['forecast_months', 'Số tháng dự báo', 'Kế hoạch', 'months', 'sheet'],
    ['M2_NO_MIX_ENERGY', 'Tách nhóm động lực khi xếp xe', 'Kế hoạch', 'flag', 'sheet'],
    ['M2_DECK_LAYOUT_JSON', 'Cấu hình tầng xe theo mã loại', 'Kế hoạch', 'layout', 'sheet'],

    ['GEMINI_MODEL', 'Tên mô hình Gemini', 'Trí tuệ nhân tạo', 'model'],
    ['GEMINI_API_KEY', 'Khóa API Gemini', 'Trí tuệ nhân tạo', 'secret'],

    ['M3_VIETMAP_API_KEY', 'Khóa API VIETMAP Route v4', 'Bản đồ', 'secret'],
    ['M3_ORS_API_KEY', 'Khóa API openrouteservice', 'Bản đồ', 'secret'],
    ['M3_PROVINCES_GEOJSON_URL', 'URL GeoJSON địa giới tỉnh thành', 'Bản đồ', 'url'],
    ['M3_TRUCK_SPECS_JSON', 'Kích thước và tải trọng xe', 'Bản đồ', 'truck'],

    ['M1_APPROVER_EMAILS', 'Người duyệt M1', 'Phân quyền', 'emails'],
    ['M2_PLANNER_EMAILS', 'Người lập kế hoạch M2', 'Phân quyền', 'emails'],
    ['M3_APPROVER_EMAILS', 'Người duyệt M3', 'Phân quyền', 'emails'],
    ['IMPORT_ADMIN_EMAILS', 'Người được nhập Excel', 'Phân quyền', 'emails']
  ];
}

function VA_CD_table_() {
  const b = VA_block_('VA_CONFIG');
  const k = b.headers.indexOf('key');
  const v = b.headers.indexOf('value');

  if (k < 0 || v < 0) {
    throw new Error('VA_CONFIG thiếu cột key hoặc value.');
  }

  const entries = new Map();
  const rows = b.count
    ? b.sheet.getRange(b.dataStart, 1, b.count, b.headers.length).getValues()
    : [];

  rows.forEach((row, i) => {
    const key = String(row[k] || '').trim();
    if (!key) return;
    if (entries.has(key)) throw new Error('VA_CONFIG trùng khóa ' + key);

    const value = row[v] instanceof Date
      ? M1_date_(row[v])
      : String(row[v] == null ? '' : row[v]);

    entries.set(key, {row: b.dataStart + i, value});
  });

  return {b, k, v, entries};
}

function VA_CD_field_(def, value, disabled) {
  const [key, label, group, type] = def;

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    key + '\n' + value,
    Utilities.Charset.UTF_8
  );

  return {
    key, label, group, type,
    disabled: Boolean(disabled),
    configured: value !== '',
    value: type === 'secret' ? '' : value,
    version: Utilities.base64EncodeWebSafe(digest)
  };
}

function VA_CD_doc() {
  VA_P_blockLegacy_();
  const access = VA_CD_access_();

  if (!access.canEdit) {
    return Object.assign(access, {fields: [], warning: ''});
  }

  const props = PropertiesService.getScriptProperties();
  let table;
  let warning = '';

  try {
    table = VA_CD_table_();
  } catch (err) {
    warning = 'Chưa đọc được VA_CONFIG. ' + err.message;
  }

  const fields = VA_CD_defs_().map(def => {
    const sheet = def[4] === 'sheet';
    const entry = sheet && table && table.entries.get(def[0]);

    const value = sheet
      ? (entry ? entry.value : '')
      : (props.getProperty(def[0]) || '');

    return VA_CD_field_(def, value, sheet && !table);
  });

  return Object.assign(access, {fields, warning});
}

function VA_CD_value_(type, raw) {
  if (typeof raw !== 'string') throw new Error('Giá trị phải là văn bản.');

  const s = raw.trim();
  if (Utilities.newBlob(s).getBytes().length > 8500) {
    throw new Error('Tối đa 8.500 byte.');
  }

  if (!s && ['layout','truck','model','url','emails','secret'].includes(type)) {
    return '';
  }

  if (type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('Chọn ngày hợp lệ.');
    return M1_date_(s);
  }

  if (type === 'days' || type === 'months') {
    const max = type === 'days' ? 31 : 12;
    if (!/^\d+$/.test(s) || +s < 1 || +s > max) {
      throw new Error('Nhập số nguyên từ 1 đến ' + max);
    }
    return String(Number(s));
  }

  if (type === 'flag' && !['0','1'].includes(s)) {
    throw new Error('Chọn Bật hoặc Tắt.');
  }

  if (type === 'model' && !/^[\w.-]{3,70}$/.test(s)) {
    throw new Error('Tên model không hợp lệ.');
  }

  if (type === 'url' && !/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#][^\s]*)?$/i.test(s)) {
    throw new Error('Nhập URL HTTPS của dữ liệu GeoJSON.');
  }

  if (type === 'secret' && /\s/.test(s)) {
    throw new Error('Khóa API có khoảng trắng.');
  }

  if (type === 'emails') {
    const list = s.toLowerCase().split(/[,;\n]+/)
      .map(x => x.trim()).filter(Boolean);

    if (!list.length || list.some(x => !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(x))) {
      throw new Error('Kiểm tra địa chỉ email trong danh sách.');
    }

    return [...new Set(list)].join(',');
  }

  if (type === 'layout' || type === 'truck') {
    let obj;
    try {
      obj = JSON.parse(s);
    } catch (_) {
      throw new Error('JSON sai cú pháp.');
    }

    const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!record(obj)) throw new Error('Nhập JSON object theo mã loại xe.');

    const allowed = type === 'truck'
      ? ['heightM','widthM','weightT','lengthM','axleLoadT','tareKg','auxKg']
      : ['lower_slots','lower_payload_kg','upper_payload_kg','max_ev_slots','verified'];

    for (const [id, spec] of Object.entries(obj)) {
      if (!id.trim() || !record(spec) || !Object.keys(spec).length) {
        throw new Error('Thiếu thông số cho mã xe ' + id);
      }

      for (const [key, n] of Object.entries(spec)) {
        const valid = key === 'verified'
          ? (typeof n === 'boolean' || (typeof n === 'string' && /^(true|false)$/i.test(n)))
          : Number.isFinite(n) &&
            ((key === 'max_ev_slots'||key==='auxKg') ? n >= 0 : n > 0) &&
            (!key.endsWith('slots') || Number.isSafeInteger(n));

        if (!allowed.includes(key) || !valid) {
          throw new Error('Kiểm tra ' + id + '.' + key);
        }
      }
    }

    return JSON.stringify(obj);
  }

  return s;
}

function VA_CD_write_(table, key, value) {
  const {b, k, v, entries} = table;
  const entry = entries.get(key);

  if (entry) {
    b.sheet.getRange(entry.row, v + 1).setValue(value);
    SpreadsheetApp.flush();
    return;
  }

  const row = Array(b.headers.length).fill('');
  row[k] = key;
  row[v] = value;

  b.sheet.insertRowsAfter(b.dataEnd, 1);

  try {
    b.sheet.getRange(b.dataEnd + 1, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
  } catch (err) {
    b.sheet.deleteRow(b.dataEnd + 1);
    throw err;
  }
}


function VA_CD_luu(req) {
  VA_P_blockLegacy_();
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    throw new Error(
      'VA_CD_luu cần dữ liệu từ giao diện Cài đặt. ' +
      'Không chạy trực tiếp hàm này bằng nút Run.'
    );
  }

  VA_CD_admin_();

  const def = VA_CD_defs_().find(d => req && d[0] === req.key);
  if (!def) throw new Error('Khóa cấu hình không hợp lệ.');

  const [key, , , type, source] = def;
  const value = VA_CD_value_(type, req.value);

  const lock = LockService.getScriptLock();
  lock.waitLock(12000);

  try {
    const props = PropertiesService.getScriptProperties();
    const table = source === 'sheet' ? VA_CD_table_() : null;
    const entry = table && table.entries.get(key);

    const old = table
      ? (entry ? entry.value : '')
      : (props.getProperty(key) || '');

    if (VA_CD_field_(def, old).version !== req.version) {
      throw new Error('Giá trị đã đổi ở phiên khác. Bấm Tải lại trước khi lưu.');
    }

    if (value !== old) {
      if (table) VA_CD_write_(table, key, value);
      else if (value === '') props.deleteProperty(key);
      else props.setProperty(key, value);
    }

    return VA_CD_field_(def, value);
  } finally {
    lock.releaseLock();
  }
}

function VA_CD_kiemTraBang() {
  VA_P_blockLegacy_();
  VA_CD_admin_();

  return [
    'VA_CONFIG','orders','vehicles','m1_transfer_requests',
    'm2_plans','m3_plans','WORKFLOW_LINKS'
  ].map(id => {
    try {
      const b = VA_block_(id);
      return {id, ok: true, text: b.count + ' dòng · ' + b.sheet.getName()};
    } catch (err) {
      return {id, ok: false, text: err.message};
    }
  });
}    