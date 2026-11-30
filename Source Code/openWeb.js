/**
 * VA Logistics — điểm vào Web App (DUY NHẤT).
 * Toàn project chỉ được có MỘT doGet() và MỘT VA_include_().
 * Trước đây openWeb.js và trangchu.js cùng định nghĩa 2 hàm này nên Apps Script
 * chọn bản nào tải sau (không xác định) -> lúc hiện Trang chủ, lúc hiện trang
 * "Quay về trang chủ" không có menu. Nay mọi màn hình nằm trong MỘT khung UIchung.
 */
var VA_PAGES_ = ['home','m1','m2','m3','m4','settings','account'];

function doGet(e) {
  var p = String((e && e.parameter && (e.parameter.page || e.parameter.tab)) || 'home').toLowerCase();
  if (p === 'modules') p = String((e.parameter && e.parameter.tab) || 'm1').toLowerCase();
  if (VA_PAGES_.indexOf(p) < 0) p = 'home';
  // VA DEMO 2026: đây chỉ là màn hình trải nghiệm, KHÔNG xác thực danh tính.
  // Không dùng để bảo vệ dữ liệu thật; URL ?demo=1 có thể truy cập trực tiếp.
  var isDemo = String(e && e.parameter && e.parameter.demo || '') === '1';
  var t = HtmlService.createTemplateFromFile(isDemo ? 'UIchung' : 'loginweb');
  t.webAppUrl = ScriptApp.getService().getUrl() || '';
  t.initialPage = p;
  return t.evaluate()
    .setTitle('VA Logistics' + (isDemo ? '' : ' | Đăng nhập demo'))
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Chỉ nhúng các mảnh HTML đã được duyệt. Dùng template để file có <?= ?> vẫn chạy. */

function VA_include_(file) {
  var requested = String(file == null ? '' : file).trim();

  // Tương thích tên trang chủ cũ.
  var name = requested.toLowerCase() === 'trangchu'
    ? 'TrangChu'
    : requested;

  var allowed = [
    'TrangChu',
    'M1web',
    'M2web',
    'M3web',
    'M4web',
    'caidatweb',
    'taikhoanweb'
  ];

  if (allowed.indexOf(name) === -1) {
    throw new Error(
      'VA_INCLUDE_V2: Không cho phép nhúng HTML: ' +
      JSON.stringify(requested) +
      ' → ' + JSON.stringify(name)
    );
  }

  var t = HtmlService.createTemplateFromFile(name);
  t.webAppUrl = ScriptApp.getService().getUrl() || '';
  return t.evaluate().getContent();
}
