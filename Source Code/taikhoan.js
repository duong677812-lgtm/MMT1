/**
 * VA AI Logistics - BƯỚC 3: TÀI KHOẢN DEMO DÙNG CHUNG (v1.0)
 */

function VA_TaiKhoan_current_() {
  var email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  var effective = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  if (!email || email !== effective) {
    throw new Error('Không xác định được người đăng nhập. Triển khai Web app với lựa chọn "Execute as: User accessing the web app", đăng nhập Google và cấp quyền truy cập.');
  }
  var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email)
    .map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); })
    .join('');
  return {userId: 'VAU-' + hash.slice(0, 24), email: email};
}
function VA_TaiKhoan_headers_() {
  var users=VA_block_('users');
  var prof=VA_block_('USER_PROFILES');
  var u=['user_id','department','role','display_name','is_active'];
  var p=['user_id','login_email','avatar_file_id','avatar_mime','updated_at','version'];
  if (JSON.stringify(users.headers)!==JSON.stringify(u)) throw new Error('Cấu trúc bảng users không đúng 5 cột đã kiểm tra');
  if (JSON.stringify(prof.headers)!==JSON.stringify(p)) throw new Error('Cấu trúc USER_PROFILES đã thay đổi');
  return {users:users,profiles:prof};
}

function VA_TaiKhoan_rowById_(block,id) {
  if (!block.count) return null;
  var rows=block.sheet.getRange(block.dataStart,1,block.count,block.meta.columnCount).getValues();
  var found=-1;
  rows.forEach(function(row,i){if(String(row[0]).trim()===id){if(found!==-1)throw new Error('ID tài khoản bị trùng: '+id);found=i;}});
  return found<0?null:{row:rows[found],number:block.dataStart+found};
}

function VA_TaiKhoan_cleanName_(name) {
  if(typeof name!=='string') throw new Error('Họ và tên phải là chuỗi');
  var v=name.replace(/\s+/g,' ').trim();
  if(v.length<2||v.length>80||/[\x00-\x1F<>]/.test(v)||/^[=+@]/.test(v))
    throw new Error('Tên phải có 2–80 ký tự; không chứa ký tự điều khiển hoặc công thức');
  return v;
}

function VA_TaiKhoan_avatarBlob_(dataUrl, userId) {
  if(typeof dataUrl!=='string'||dataUrl.length>550000) throw new Error('Ảnh đại diện quá lớn');
  var match=/^data:(image\/jpeg|image\/png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if(!match) throw new Error('Avatar phải là ảnh JPEG hoặc PNG hợp lệ');
  var bytes=Utilities.base64Decode(match[2]);
  if(bytes.length<40 || bytes.length>350000) throw new Error('Ảnh đại diện tối đa 350 KB sau khi xử lý');
  var b=function(i){return bytes[i]&255;};
  var jpeg=b(0)===255&&b(1)===216&&b(2)===255;
  var png=b(0)===137&&b(1)===80&&b(2)===78&&b(3)===71&&b(4)===13&&b(5)===10;
  if((match[1]==='image/jpeg'&&!jpeg)||(match[1]==='image/png'&&!png))throw new Error('Nội dung ảnh không khớp định dạng khai báo');
  return {blob:Utilities.newBlob(bytes,match[1],'VA-avatar-'+userId+'.'+(jpeg?'jpg':'png')),mime:match[1]};
}

function VA_TaiKhoan_getProfile() {
  return {
    status: 'OK',
    accountMode: 'DEMO',
    userId: 'VA-DEMO',
    loginEmail: '',
    displayName: 'Khách trải nghiệm VA Logistics',
    department: 'LOGISTICS',
    role: 'DEMO',
    avatarDataUrl: '',
    avatarWarning: '',
    profileVersion: 0,
    expectedVersion: 0
  };
} 

/** Lưu hồ sơ riêng*/
function VA_TaiKhoan_saveProfile(input) {
  input = input || {};

  var profile = VA_TaiKhoan_getProfile();

  if (input.displayName) {
    profile.displayName =
      VA_TaiKhoan_cleanName_(input.displayName);
  }

  if (input.avatarAction === 'replace') {
    VA_TaiKhoan_avatarBlob_(
      input.avatarDataUrl,
      profile.userId
    );

    profile.avatarDataUrl = input.avatarDataUrl;
  }

  if (input.avatarAction === 'remove') {
    profile.avatarDataUrl = '';
  }

  return {
    status: 'OK',
    profile: profile
  };
} 

/** Hàm chạy trong Apps Script để kiểm tra đọc hồ sơ, KHÔNG ghi dữ liệu. */
function VA_TaiKhoan_kiemTra() {
  var p = VA_TaiKhoan_getProfile();

  var out = {
    status: p.status,
    accountMode: p.accountMode,
    userId: p.userId,
    displayName: p.displayName,
    role: p.role,
    expectedVersion: p.expectedVersion,
    avatarPresent: !!p.avatarDataUrl,
    avatarWarning: p.avatarWarning
  };

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}