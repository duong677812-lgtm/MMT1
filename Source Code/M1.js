/**
 * VA LOGISTICS | M1.gs — Dự báo & Tồn kho (v1.0)
 */

var M1_RULES = Object.freeze({
  MAX_ROWS_PER_TABLE: 20000,
  MIN_SCENARIO_FACTOR: 0.5,
  MAX_SCENARIO_FACTOR: 1.5,
  MIN_YEAR_GROWTH: 0.8,
  MAX_YEAR_GROWTH: 1.2,
  MAX_STOCK_AGE_DAYS: 7,
  MAX_HORIZON_DAYS: 31,
  TIMEZONE: 'Asia/Ho_Chi_Minh'
});

function M1_readAll_(name) {
  var r = VA_readTable_(name, {offset: 0, limit: M1_RULES.MAX_ROWS_PER_TABLE});
  if (r.total !== r.rows.length) throw new Error('M1: bảng ' + name + ' vượt giới hạn đọc');
  return r.rows;
}

function M1_num_(value, label) {
  if (value === null || value === '' || value === undefined || typeof value === 'boolean') {
    throw new Error('M1: thiếu số ' + label);
  }
  var v = Number(value);
  if (!Number.isFinite(v) || v < 0) throw new Error('M1: số không hợp lệ ' + label);
  return v;
}

function M1_date_(value) {
  // Ngày nghiệp vụ yyyy-MM-dd được giữ nguyên. Timestamp có múi giờ
  // phải quy đổi về giờ Việt Nam trước, tránh lùi ngày khi đọc từ Sheets.
  if (value instanceof Date) {
    if (isNaN(value.getTime())) throw new Error('M1: ngày không hợp lệ');
    return Utilities.formatDate(value, M1_RULES.TIMEZONE, 'yyyy-MM-dd');
  }
  var s = String(value == null ? '' : value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    var d = new Date(s + 'T00:00:00Z');
    if (isNaN(d.getTime()) || d.toISOString().slice(0,10) !== s)
      throw new Error('M1: ngày lịch không tồn tại: ' + s);
    return s;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(s)) {
    var instant = new Date(s);
    if (isNaN(instant.getTime())) throw new Error('M1: timestamp không hợp lệ');
    return Utilities.formatDate(instant, M1_RULES.TIMEZONE, 'yyyy-MM-dd');
  }
  throw new Error('M1: cần ngày yyyy-MM-dd hoặc timestamp có múi giờ: ' + s);
}

function M1_addDays_(dateStr, count) {
  return new Date(Date.parse(M1_date_(dateStr) + 'T00:00:00Z') + count * 86400000)
    .toISOString().slice(0, 10);
}

function M1_daysBetween_(a, b) {
  return Math.round((Date.parse(M1_date_(b) + 'T00:00:00Z') -
    Date.parse(M1_date_(a) + 'T00:00:00Z')) / 86400000);
}

function M1_daysOfMonth_(yyyyMM) {
  var y = Number(yyyyMM.slice(0, 4));
  var m = Number(yyyyMM.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function M1_round1_(n) { return Math.round(n * 10) / 10; }
function M1_pairKey_(a, b) { return String(a) + '|' + String(b); }

function M1_load_() {
  return {
    config: M1_readAll_('VA_CONFIG'),
    nodes: M1_readAll_('nodes'),
    dealers: M1_readAll_('dealers'),
    history: M1_readAll_('demand_monthly'),
    inventory: M1_readAll_('inventory'),
    reservations: M1_readAll_('reservations'),
    inbound: M1_readAll_('inbound'),
    policies: M1_readAll_('safety_policy')
  };
}

function M1_configValue_(data, key, fallback) {
  var row = data.config.find(function(r){return String(r.key) === key;});
  return row ? row.value : fallback;
}

function M1_normalizeOptions_(data, params) {
  var o = params || {};
  if (typeof o !== 'object' || Array.isArray(o)) throw new Error('M1: options phải là object');
  if (String(M1_configValue_(data, 'mode', 'SIMULATION')) !== 'SIMULATION') {
    throw new Error('M1: bản thử nghiệm chỉ chạy với mode SIMULATION');
  }
  var planningDate = M1_date_(o.planningDate || Utilities.formatDate(new Date(), M1_RULES.TIMEZONE, 'yyyy-MM-dd'));
  var horizonDays = Number(o.horizonDays === undefined ?
    M1_configValue_(data, 'horizon_days', 7) : o.horizonDays);
  var scenarioFactor = Number(o.scenarioFactor === undefined ? 1 : o.scenarioFactor);
  var forecastMonths = Number(o.forecastMonths === undefined ?
    M1_configValue_(data, 'forecast_months', 12) : o.forecastMonths);
  if (!Number.isInteger(forecastMonths) || forecastMonths < 1 || forecastMonths > 12) {
    throw new Error('M1: forecastMonths phải là số nguyên từ 1 đến 12');
  }
  if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > M1_RULES.MAX_HORIZON_DAYS) {
    throw new Error('M1: horizonDays phải là số nguyên từ 1 đến 31');
  }
  if (!Number.isFinite(scenarioFactor) || scenarioFactor < M1_RULES.MIN_SCENARIO_FACTOR ||
      scenarioFactor > M1_RULES.MAX_SCENARIO_FACTOR) {
    throw new Error('M1: scenarioFactor phải nằm trong [0.5, 1.5]');
  }
  return {planningDate: planningDate, horizonDays: horizonDays, scenarioFactor: scenarioFactor, forecastMonths: forecastMonths};
}

/**
 * Core tính toán thuần JS. Có thể kiểm thử độc lập với Apps Script, không đọc/ghi Sheet.
 */
function M1_calculate_(data, params) {
  var opt = M1_normalizeOptions_(data, params);
  var warnings = [
    'Nguồn dữ liệu Vestro Auto là giả lập; dự báo là baseline thống kê, không phải kết quả AI được huấn luyện.',
    'KPI mô phỏng không phải số liệu hoạt động thực tế của doanh nghiệp.'
  ];
  var nodesById = Object.create(null);
  data.nodes.forEach(function(n) {nodesById[String(n.node_id)] = n;});
  var dealersById = Object.create(null);
  data.dealers.forEach(function(d) {
    if (!nodesById[String(d.dc_id)]) throw new Error('M1: dealer ' + d.dealer_id + ' có DC không tồn tại');
    dealersById[String(d.dealer_id)] = d;
  });

  // DC được xác định từ chính sách tồn kho, không gán cứng D01/D02/D03.
  var dcIds = Array.from(new Set(data.policies.map(function(p){return String(p.dc_id);})));
  if (dcIds.some(function(id){return !nodesById[id];})) throw new Error('M1: thiếu DC trong danh mục nodes');

  var hist = Object.create(null), yearTotals = Object.create(null), periods = [];

data.history.forEach(function(r, i) {
  var d = dealersById[String(r.dealer_id)];

  if (!d) {
    throw new Error(
      'M1: mã đại lý không có trong danh mục: ' + r.dealer_id
    );
  }

  var month;
  try {
    month = M1_date_(r.month).slice(0, 7);
  } catch (e) {
    throw new Error(
      'M1: lỗi ngày tại bảng demand_monthly, bản ghi thứ ' +
      (i + 1) +
      ', dealer_id=' + String(r.dealer_id) +
      ', sku_id=' + String(r.sku_id) +
      ', month=' + JSON.stringify(r.month) +
      '. Các cột hiện có: ' + Object.keys(r).join(', ') +
      '. Chi tiết: ' + e.message
    );
  }
    periods.push(month);
    var qty = M1_num_(r.qty_cars, 'history qty_cars');
    var id = M1_pairKey_(d.dc_id, r.sku_id);
    var mk = id + '|' + month;
    hist[mk] = (hist[mk] || 0) + qty;
    var yk = id + '|' + month.slice(0, 4);
    yearTotals[yk] = (yearTotals[yk] || 0) + qty;
  });
  if (!periods.length) throw new Error('M1: chưa có lịch sử nhu cầu');
  periods.sort();
  var latestMonth = periods[periods.length - 1];
  var targetYear = Number(opt.planningDate.slice(0, 4));
  var keys = data.policies.map(function(p){return M1_pairKey_(p.dc_id,p.sku_id);});
  if (new Set(keys).size !== keys.length) throw new Error('M1: trùng chính sách DC × SKU');
  // Find most recent COMPLETE reference year before plan year. Never fabricate missing actuals.
  var sourceEndYear = Number(latestMonth.slice(0, 4)), referenceYear = Math.min(targetYear-1,sourceEndYear);
  function completeYear_(y){return keys.every(function(k){for(var m=1;m<=12;m++)if(!Object.prototype.hasOwnProperty.call(hist,k+'|'+y+'-'+('0'+m).slice(-2)))return false;return true;});}
  var earliestYear=Number(periods[0].slice(0,4));
  while(referenceYear>=earliestYear&&!completeYear_(referenceYear))referenceYear--;
  if(referenceYear<earliestYear)throw new Error('M1: thiếu một năm tham chiếu đủ 12 tháng cho mọi DC × SKU');
  var previousYear=referenceYear-1;
  if(referenceYear!==targetYear-1)warnings.push('Lịch sử gần nhất đủ năm '+referenceYear+'; năm '+targetYear+' là ngoại suy mô phỏng từ mùa vụ đã biết, không phải dữ liệu bán thực tế. Cần bổ sung lịch sử trước khi sử dụng nghiệp vụ.');
  var currentMonth = opt.planningDate.slice(0,7);
  // Chỉ dùng tháng ACTUAL đã chốt TRƯỚC kỳ đang lập kế hoạch, tránh nhìn trước tương lai.
  var actualKeys = Object.create(null);
  data.history.forEach(function(r) {
    if (String(r.source_type) !== 'USER_UPLOAD_ACTUAL' || String(r.split) !== 'ACTUAL') return;
    var month = M1_date_(r.month).slice(0,7);
    if (month >= currentMonth || Number(month.slice(0,4)) !== targetYear) return;
    var d = dealersById[String(r.dealer_id)];
    if (!d) return;
    actualKeys[M1_pairKey_(d.dc_id, r.sku_id) + '|' + month] = true;
  });
  var growthByKey = Object.create(null), growthClipped = 0, ytdAdjusted = 0;
  var missingGrowthHistory = 0;
  keys.forEach(function(k) {
    var prev = yearTotals[k + '|' + previousYear] || 0;
    var curr = yearTotals[k + '|' + referenceYear] || 0;
    var completePreviousYear = true;
    for (var oldMonth=1;oldMonth<=12;oldMonth++) {
      if (!Object.prototype.hasOwnProperty.call(hist,k+'|'+previousYear+'-'+('0'+oldMonth).slice(-2))) {
        completePreviousYear=false; break;
      }
    }
    if (!completePreviousYear) missingGrowthHistory++;
    // Thiếu năm đối chiếu: lấy hệ số 1 và công khai phương án dự phòng.
    var rawGrowth = completePreviousYear && prev > 0 ? curr / prev : 1;
    var baseGrowth = Math.min(M1_RULES.MAX_YEAR_GROWTH, Math.max(M1_RULES.MIN_YEAR_GROWTH, rawGrowth));
    if (baseGrowth !== rawGrowth) growthClipped++;
    var ytdCurrent = 0, ytdReference = 0, ytdPeriods = 0;
    for (var mm = 1; mm < Number(currentMonth.slice(5,7)); mm++) {
      var m = String(targetYear) + '-' + ('0' + mm).slice(-2);
      if (!actualKeys[k + '|' + m]) continue;
      ytdPeriods++;
      ytdCurrent += hist[k + '|' + m] || 0;
      ytdReference += hist[k + '|' + (referenceYear + m.slice(4))] || 0;
    }
    var weighted = baseGrowth;
    if (ytdPeriods > 0 && ytdReference > 0) {
      var ytdGrowth = ytdCurrent / ytdReference;
      // 60/40 là giả định cho prototype, cần kiểm định trên dữ liệu thật.
      weighted = 0.6 * baseGrowth + 0.4 * ytdGrowth;
      ytdAdjusted++;
    }
    growthByKey[k] = Math.min(M1_RULES.MAX_YEAR_GROWTH, Math.max(M1_RULES.MIN_YEAR_GROWTH, weighted));
  });
  if (missingGrowthHistory) warnings.push('Thiếu dữ liệu năm '+previousYear+' ở '+missingGrowthHistory+' nhóm DC × SKU; đã dùng hệ số tăng trưởng 1 làm dự phòng, cần bổ sung dữ liệu để kiểm chứng.');
  if (growthClipped || ytdAdjusted) warnings.push(
    'Baseline có chặn tăng trưởng 0,8–1,2 (' + growthClipped + ' nhóm) và ' +
    ytdAdjusted + ' nhóm có điều chỉnh theo tháng thực tế đã chốt (trọng số giả định 60/40).');
  var monthlyByKey = Object.create(null), months = [];
  for (var monthIndex = 0; monthIndex < opt.forecastMonths; monthIndex++) {
    var targetMonth = String(targetYear) + '-' + ('0' + (monthIndex + 1)).slice(-2);
    var referenceMonth = String(referenceYear) + targetMonth.slice(4);
    var sum = 0, actualCount = 0;
    keys.forEach(function(key) {
      var isPastActual = targetMonth < currentMonth && !!actualKeys[key + '|' + targetMonth];
      var v = isPastActual ? (hist[key + '|' + targetMonth] || 0) :
        (hist[key + '|' + referenceMonth] || 0) * growthByKey[key] * opt.scenarioFactor;
      if (isPastActual) actualCount++;
      monthlyByKey[key + '|' + targetMonth] = v;
      sum += v;
    });
    months.push({month: targetMonth, forecastCars: Math.round(sum),
      type: actualCount === keys.length ? 'ACTUAL' : 'BASELINE_FORECAST'});
  }

  var windowEndMonth = M1_addDays_(opt.planningDate, opt.horizonDays - 1).slice(0, 7);
  // Planning window may extend outside the displayed chart or into next year. Reuse
  // the same historical seasonal baseline, with NO repeated growth or invented actuals.
  var cursorMonth=opt.planningDate.slice(0,7)+'-01';
  if(windowEndMonth.slice(0,4)!==String(targetYear))warnings.push('Kỳ bảo vệ qua năm mới: dùng ngoại suy mùa vụ đã biết cho phần sang năm, không tạo doanh số thực giả.');
  while(cursorMonth.slice(0,7)<=windowEndMonth){
    var mm=cursorMonth.slice(0,7), ref=String(referenceYear)+mm.slice(4);
    keys.forEach(function(k){if(!Object.prototype.hasOwnProperty.call(monthlyByKey,k+'|'+mm))monthlyByKey[k+'|'+mm]=hist[k+'|'+ref]*growthByKey[k]*opt.scenarioFactor;});
    var t=new Date(cursorMonth+'T00:00:00Z');t.setUTCMonth(t.getUTCMonth()+1);cursorMonth=t.toISOString().slice(0,10);
  }

  var reservationsByStock = Object.create(null);
  data.reservations.forEach(function(r) {
    if (String(r.status).toUpperCase() === 'ACTIVE') {
      var q = M1_num_(r.qty_cars, 'reservation qty_cars');
      reservationsByStock[String(r.stock_id)] = (reservationsByStock[String(r.stock_id)] || 0) + q;
    }
  });

  var stockByPair = Object.create(null), snapshotDates = [], totalFactoryAvailable = 0;
  data.inventory.forEach(function(r) {
    var stockId = M1_pairKey_(r.node_id, r.sku_id);
    if (!nodesById[String(r.node_id)]) throw new Error('M1: tồn kho ở node không tồn tại: ' + r.node_id);
    if (stockByPair[stockId]) throw new Error('M1: trùng tồn kho ' + stockId);
    var onHand = M1_num_(r.on_hand, 'on_hand');
    var held = reservationsByStock[String(r.stock_id)] || 0;
    if (held > onHand) throw new Error('M1: giữ chỗ vượt tồn kho ở ' + stockId);
    var snap = M1_date_(r.as_of);
    snapshotDates.push(snap);
    stockByPair[stockId] = {
      stockId: String(r.stock_id), nodeId: String(r.node_id), skuId: String(r.sku_id),
      onHand: onHand, reserved: held, available: onHand - held, asOf: snap
    };
  });
  if (!snapshotDates.length) throw new Error('M1: bảng tồn kho trống');
  snapshotDates.sort();
  var latestStockDate = snapshotDates[snapshotDates.length - 1];
  var earliestStockDate = snapshotDates[0];
  var stockAgeDays = M1_daysBetween_(latestStockDate, opt.planningDate);
  var stockFresh = stockAgeDays >= 0 && stockAgeDays <= M1_RULES.MAX_STOCK_AGE_DAYS &&
    earliestStockDate === latestStockDate;
  if (!stockFresh) {
    warnings.push('Tồn kho có thời điểm ghi nhận ' + earliestStockDate + '–' + latestStockDate +
      '; ngày kế hoạch ' + opt.planningDate + '. Chỉ xem KPI tham khảo; KHÔNG tạo đề xuất điều chuyển.');
  }

  // Đếm hàng đang về chỉ khi ETA thuộc kỳ dự kiến và status phù hợp.
  var inboundByPair = Object.create(null);
  var windowEnd = M1_addDays_(opt.planningDate, opt.horizonDays - 1);
  data.inbound.forEach(function(r) {
    var status = String(r.status).toUpperCase();
    if (['IN_TRANSIT', 'CONFIRMED', 'SCHEDULED'].indexOf(status) < 0) return;
    // Chỉ cộng hàng đang về khi nguồn đã ghi nhận xuất kho, tránh đếm hai lần.
    if (Number(r.source_stock_debited) !== 1) {
      warnings.push('Hàng đang về '+r.inbound_id+' chưa xác nhận trừ kho nguồn; không cộng vào tồn dự kiến.');
      return;
    }
    var eta = M1_date_(r.eta);
    if (eta < opt.planningDate || eta > windowEnd) return;
    var key = M1_pairKey_(r.to_node_id, r.sku_id);
    inboundByPair[key] = (inboundByPair[key] || 0) + M1_num_(r.qty_cars, 'inbound qty_cars');
  });

  // Tính nhu cầu trong cửa sổ ngày bằng tỷ lệ tháng, không giả vờ đã học mẫu phân bổ theo ngày.
  function horizonDemand(key) {
    var cursor = opt.planningDate, sum = 0;
    while (cursor <= windowEnd) {
      var month = cursor.slice(0, 7);
      sum += (monthlyByKey[key + '|' + month] || 0) / M1_daysOfMonth_(month);
      cursor = M1_addDays_(cursor, 1);
    }
    return Math.ceil(sum - 1e-9);
  }

  var plans = [], totalOnHand = 0, totalAvailable = 0,
      totalShortage = 0, totalSurplus = 0, totalIncoming = 0,
      requiredTotal = 0, suppliedTotal = 0;
  data.policies.forEach(function(p) {
    var dc = String(p.dc_id), sku = String(p.sku_id), key = M1_pairKey_(dc,sku);
    var stock = stockByPair[key];
    if (!stock) throw new Error('M1: thiếu dòng tồn kho cho ' + key);
    var safety = M1_num_(p.safety_cars, 'safety_cars');
    var multiplier = M1_num_(p.scenario_factor, 'policy scenario_factor');
    var forecast = Math.ceil(horizonDemand(key) * multiplier);
    var incoming = inboundByPair[key] || 0;
    var required = forecast + safety;
    var supply = stock.available + incoming;
    var shortage = Math.max(0, required - supply);
    var surplus = Math.max(0, supply - required);
    var line = {
      planId: 'M1|' + opt.planningDate + '|' + key,
      dcId: dc, skuId: sku, forecastHorizonCars: forecast,
      safetyCars: safety, onHandCars: stock.onHand,
      reservedCars: stock.reserved, availableCars: stock.available,
      inboundCars: incoming, shortageCars: shortage, surplusCars: surplus,
      leadDays: M1_num_(p.lead_days, 'lead_days'), needBy: windowEnd,
      status: shortage > 0 ? 'SHORTAGE' : 'SUFFICIENT'
    };
    plans.push(line);
    totalOnHand += stock.onHand;
    totalAvailable += stock.available;
    totalIncoming += incoming;
    totalShortage += shortage;
    totalSurplus += surplus;
    requiredTotal += required;
    suppliedTotal += Math.min(supply, required);
  });

  // Nguồn F01 (nhà máy) hoặc các DC còn dư được nêu như ỨNG VIÊN,
  // chưa được xem là phương án vận chuyển hợp lệ vì M2/M3 chưa kiểm tra lịch, chi phí.
  var suggestions = [];
  if (stockFresh) {
    var factorySources = data.nodes.filter(function(n) {
      return String(n.node_type).toLowerCase().indexOf('nhà máy') >= 0;
    }).map(function(n){return String(n.node_id);});
    plans.filter(function(p){return p.shortageCars > 0;}).forEach(function(dest) {
      var candidates = [];
      factorySources.forEach(function(fromId){
        var src = stockByPair[M1_pairKey_(fromId, dest.skuId)];
        if (src && src.available > 0) candidates.push({fromId:fromId, qty:Math.min(dest.shortageCars,src.available)});
      });
      plans.filter(function(p){return p.dcId !== dest.dcId && p.skuId === dest.skuId && p.surplusCars > 0;})
        .forEach(function(src) {candidates.push({fromId:src.dcId, qty:Math.min(dest.shortageCars,src.surplusCars)});});
      if (!candidates.length) {
        suggestions.push({toDcId:dest.dcId, skuId:dest.skuId, shortageCars:dest.shortageCars,
          fromNodeId:null, suggestedCars:0, status:'NO_CONFIRMED_SOURCE',
          note:'Chưa có nguồn dự kiến phù hợp; không tự tạo nguồn hàng.'});
      } else {
        candidates.forEach(function(c) {
          suggestions.push({toDcId:dest.dcId, skuId:dest.skuId,
            shortageCars:dest.shortageCars, fromNodeId:c.fromId, suggestedCars:c.qty,
            status:'CANDIDATE_REVIEW',
            note:'Các nguồn là phương án THAY THẾ, không được cộng dồn; M2/M3 phải kiểm tra vận chuyển và chi phí.'});
        });
      }
    });
  }
  var dcSummary = dcIds.map(function(dc) {
    var chosen = plans.filter(function(r){return r.dcId === dc;});
    return {
      dcId:dc, dcName:nodesById[dc] && nodesById[dc].name,
      onHandCars:chosen.reduce(function(s,r){return s+r.onHandCars;},0),
      availableCars:chosen.reduce(function(s,r){return s+r.availableCars;},0),
      shortageCars:stockFresh ? chosen.reduce(function(s,r){return s+r.shortageCars;},0) : null,
      forecastHorizonCars:chosen.reduce(function(s,r){return s+r.forecastHorizonCars;},0)
    };
  });
  data.inventory.forEach(function(r){
    if (factorySourcesIndex_(r.node_id, nodesById)) {
      totalFactoryAvailable += stockByPair[M1_pairKey_(r.node_id, r.sku_id)].available;
    }
  });
  function factorySourcesIndex_(nodeId, index){
    return index[String(nodeId)] && String(index[String(nodeId)].node_type).toLowerCase().indexOf('nhà máy') >= 0;
  }
  // ===== BACKTEST (không nhìn trước tương lai): dự báo lại năm tham chiếu chỉ bằng các năm TRƯỚC nó
  // rồi so với số thực. Phương pháp giống hệt dự báo chính (cùng tháng năm trước × hệ số YoY bị chặn).
  var backtest = (function(){
    var y = referenceYear, y1 = y - 1, y2 = y - 2, err = 0, act = 0, bias = 0, naiveErr = 0, n = 0;
    var dcErr = Object.create(null), dcAct = Object.create(null);
    var dcOf = {}; data.policies.forEach(function(p){dcOf[M1_pairKey_(p.dc_id,p.sku_id)] = String(p.dc_id);});
    keys.forEach(function(k){
      var p1 = yearTotals[k+'|'+y2] || 0, c1 = yearTotals[k+'|'+y1] || 0;
      var g = Math.min(M1_RULES.MAX_YEAR_GROWTH, Math.max(M1_RULES.MIN_YEAR_GROWTH, p1 > 0 ? c1 / p1 : 1));
      for (var m = 1; m <= 12; m++) {
        var mm = ('0'+m).slice(-2), a = hist[k+'|'+y+'-'+mm], b = hist[k+'|'+y1+'-'+mm];
        if (a === undefined || b === undefined) continue;
        var f = b * g; err += Math.abs(a - f); naiveErr += Math.abs(a - b); act += a; bias += f - a; n++;
        var dk = dcOf[k]+'|'+m; dcErr[dk] = (dcErr[dk]||0) + (f - a); dcAct[dk] = (dcAct[dk]||0) + a;
      }
    });
    if (!n || act <= 0) return null;
    var dcAbs = 0, dcSum = 0; Object.keys(dcErr).forEach(function(k){dcAbs += Math.abs(dcErr[k]); dcSum += dcAct[k];});
    return {year:y, observations:n, wapePercent:M1_round1_(100*err/act), biasPercent:M1_round1_(100*bias/act),
      naiveWapePercent:M1_round1_(100*naiveErr/act), dcMonthWapePercent:dcSum>0?M1_round1_(100*dcAbs/dcSum):null,
      note:'WAPE = Σ|dự báo−thực| / Σ thực, tính trên DC×SKU×tháng của năm '+y+'. Bias âm = dự báo thấp hơn thực tế.'};
  })();
  // Tết âm lịch di chuyển 3–4 tuần giữa các năm → "cùng tháng năm trước" lệch ở tháng 1–3.
  var TET = {2022:'2022-02-01',2023:'2023-01-22',2024:'2024-02-10',2025:'2025-01-29',2026:'2026-02-17',2027:'2027-02-06',2028:'2028-01-26',2029:'2029-02-13',2030:'2030-02-03'};
  if (TET[targetYear] && TET[referenceYear] && Number(opt.planningDate.slice(5,7)) <= 3) {
    var dayOfYear = function(s){return Math.round((Date.parse(s+'T00:00:00Z')-Date.parse(s.slice(0,4)+'-01-01T00:00:00Z'))/86400000);};
    var shiftDays = dayOfYear(TET[targetYear]) - dayOfYear(TET[referenceYear]);
    if (Math.abs(shiftDays) >= 10) warnings.push('Tết âm lịch '+targetYear+' ('+TET[targetYear]+') lệch '+Math.abs(shiftDays)+' ngày so với '+referenceYear+' ('+TET[referenceYear]+'): dự báo tháng 1–3 theo “cùng tháng năm trước” có thể sai lệch; hãy đối chiếu thêm với kế hoạch bán hàng quanh Tết.');
  }
  return {
    status:'OK', mode:'SIMULATION', module:'M1', planningDate:opt.planningDate,
    horizonDays:opt.horizonDays, scenarioFactor:opt.scenarioFactor, forecastMonths:opt.forecastMonths,
    forecastMethod:referenceYear===targetYear-1?'SEASONAL_SAME_MONTH_LAST_YEAR_WITH_DC_SKU_YOY_CAPPED':'SEASONAL_LAST_COMPLETE_YEAR_SCENARIO_EXTRAPOLATION',
    referenceYear:referenceYear,
    assumptions:{growthBounds:[M1_RULES.MIN_YEAR_GROWTH,M1_RULES.MAX_YEAR_GROWTH],
      dailyProration:'EQUAL_DAYS_IN_MONTH', stockStaleLimitDays:M1_RULES.MAX_STOCK_AGE_DAYS},
    stockSnapshotDate:latestStockDate, stockAgeDays:stockAgeDays, stockFresh:stockFresh,
    kpis:{
      forecastYearCars:months.reduce(function(s,r){return s+r.forecastCars;},0),
      forecastHorizonCars:plans.reduce(function(s,r){return s+r.forecastHorizonCars;},0),
      dcStockOnHandCars:totalOnHand, dcReservedCars:totalOnHand-totalAvailable,
      dcStockAvailableCars:totalAvailable, factoryStockAvailableCars:totalFactoryAvailable,
      incomingWithinHorizonCars:totalIncoming,
      shortageCars:stockFresh?totalShortage:null,
      surplusCars:stockFresh?totalSurplus:null,
      horizonCoveragePercent:stockFresh && requiredTotal > 0 ? M1_round1_(100*suppliedTotal/requiredTotal):null
    },
    monthlyForecast:months, byDc:dcSummary, stockPlans:plans.map(function(p){
      if (stockFresh) return p;
      return Object.assign({},p,{status:'STALE_SNAPSHOT',shortageCars:null,surplusCars:null});
    }),
    replenishmentCandidates:suggestions, warnings:warnings, backtest:backtest
  };
}

/** Public: dùng cho M1.html về sau. Chỉ đọc và tính; KHÔNG ghi. */
function M1_xemTruoc(options) {
  VA_P_blockLegacy_();
  return M1_calculate_(M1_load_(), options);
}

/** Chạy một lần sau khi Common.gs đã kết nối, để xác nhận các bảng nguồn có dữ liệu. */
function M1_kiemTraNguon() {
  VA_P_blockLegacy_();
  var names=['VA_CONFIG','nodes','dealers','demand_monthly','inventory',
    'reservations','inbound','safety_policy'];
  var result = names.map(function(name){
    var info = VA_block_(name);
    return {table:name, rows:info.count, rangeNow:info.currentRange};
  });
  Logger.log(JSON.stringify(result,null,2));
  return result;
}

/** HÀM CẦN CHẠY: in kết quả gọn; mọi dữ liệu bảng giữ nguyên. */
function M1_kiemTraTinhToan() {
  VA_P_blockLegacy_();
  var config = M1_readAll_('VA_CONFIG');
  var fixtureDate = M1_configValue_({config:config}, 'planning_date', '2026-01-05');
  var result = M1_xemTruoc({planningDate:M1_date_(fixtureDate)});
  if (!result.stockPlans.length) throw new Error('M1: không có chính sách DC × SKU');
  if (result.monthlyForecast.length !== result.forecastMonths) throw new Error('M1: số tháng dự báo không khớp cấu hình');
  if (result.stockPlans.some(function(p) {
    return !Number.isFinite(p.availableCars) || p.shortageCars < 0 || p.forecastHorizonCars < 0;
  })) throw new Error('M1: sai số học trong bảng kế hoạch tồn kho');
  var report = {
    status:result.status, mode:result.mode, planningDate:result.planningDate,
    stockFresh:result.stockFresh, method:result.forecastMethod,
    forecastMonths:result.monthlyForecast.length,
    plans:result.stockPlans.length, kpis:result.kpis,
    dc:result.byDc, candidateCount:result.replenishmentCandidates.length,
    samplePlan:result.stockPlans[0], warnings:result.warnings
  };
  Logger.log(JSON.stringify(report,null,2));
  return report;
}

/**
 * Tùy chọn: Gemini API chỉ DIỄN GIẢI các số đã được bộ tính kiểm chứng.
 * Không tự đề xuất lệnh WMS; không thay số liệu; không phụ thuộc để test M1.
 * Script Properties: GEMINI_API_KEY, GEMINI_MODEL (tên model bạn có quyền sử dụng).
 */
function M1_AI_dienGiai(options) {
  VA_P_blockLegacy_();
  var props=PropertiesService.getScriptProperties();
  var apiKey=props.getProperty('GEMINI_API_KEY');
  var model=props.getProperty('GEMINI_MODEL');
  if (!apiKey || !model) return {status:'NOT_CONFIGURED', text:'Chưa thiết lập Gemini; M1 vẫn tính toán được không cần AI.'};
  if (!/^[a-zA-Z0-9_.-]+$/.test(model)) throw new Error('M1: tên model Gemini không hợp lệ');
  var p=M1_xemTruoc(options);

  // Dữ liệu để AI xác định điểm nghẽn và cơ hội cân bằng hàng
  var totalShort = Number(p.kpis.shortageCars) || 0;

  var topDc = (p.byDc || [])
    .filter(x => Number(x.shortageCars) > 0)
    .sort((a, b) => b.shortageCars - a.shortageCars)
    .slice(0, 3)
    .map(x => ({
      dc: x.dcId,
      name: x.dcName,
      shortage: x.shortageCars,
      share: totalShort
        ? +(100 * x.shortageCars / totalShort).toFixed(1) : 0
    }));

  var topSku = (p.stockPlans || [])
    .filter(x => Number(x.shortageCars) > 0)
    .sort((a, b) => b.shortageCars - a.shortageCars)
    .slice(0, 5)
    .map(x => {
      var sources = (p.replenishmentCandidates || [])
        .filter(c =>
          c.toDcId === x.dcId &&
          c.skuId === x.skuId &&
          c.status === 'CANDIDATE_REVIEW' &&
          Number(c.suggestedCars) > 0
        )
        .sort((a, b) => b.suggestedCars - a.suggestedCars)
        .slice(0, 3)
        .map(c => ({
          from: c.fromNodeId,
          cars: c.suggestedCars
        }));

      return {
        dc: x.dcId,
        sku: x.skuId,
        shortage: x.shortageCars,
        share: totalShort
          ? +(100 * x.shortageCars / totalShort).toFixed(1) : 0,
        demand: x.forecastHorizonCars,
        available: x.availableCars,
        reserved: x.reservedCars,
        inbound: x.inboundCars,
        safety: x.safetyCars,
        sources: sources
      };
    });

  var mini = {
    horizonDays: p.horizonDays,
    stockFresh: p.stockFresh,
    totalDemand: p.kpis.forecastHorizonCars,
    availableStock: p.kpis.dcStockAvailableCars,
    coveragePercent: p.kpis.horizonCoveragePercent,
    totalShortage: totalShort,
    topDc: topDc,
    topSku: topSku
  };



  var prompt = [
    'Vai trò: Chuyên gia dự báo và cân bằng tồn kho ô tô đa DC.',
    'Phân tích JSON, tự tìm bất thường, điểm nghẽn hoặc cơ hội điều phối có tác động lớn nhất.',
    'Xếp hạng phát hiện theo tác động, bằng chứng và khả năng hỗ trợ quyết định. Chọn tối đa 3 insight khác nhau.',
    'Trả lời tiếng Việt tối đa 75 từ:',
    '1. Tổng quan: Nhu cầu, tồn khả dụng, thiếu hụt.',
    '2–3. Insight tự chọn: Nêu DC/SKU, số xe, nguyên nhân có căn cứ và hành động ưu tiên.',
    'Không lặp KPI, nói chung chung hoặc nêu điều hiển nhiên.',
    'Không bịa nguồn, nguyên nhân, chi phí, thời gian giao.',
    'Nguồn ứng viên là lựa chọn thay thế, không cộng dồn.',
    'Nếu tồn kho cũ, không đề xuất điều chuyển. Nếu không có phát hiện hữu ích, viết ít hơn.',
    'Chỉ xuất kết quả phân tích.',
    'JSON: ' + JSON.stringify(mini)
  ].join('\n');

  var url='https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) + ':generateContent';
  var http=UrlFetchApp.fetch(url,{
    method:'post', contentType:'application/json',
    headers:{'x-goog-api-key':apiKey},
    payload:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],
      generationConfig:{temperature:0.2,maxOutputTokens:1200}}),
    muteHttpExceptions:true
  });
  var status=http.getResponseCode();
  if (status < 200 || status >= 300) {
    var errorBody={};
    try {errorBody=JSON.parse(http.getContentText());}catch(ignore){}
    var apiError=errorBody.error||{};
    return {status:'API_ERROR',httpStatus:status,apiStatus:apiError.status||'UNKNOWN',
      text:apiError.message||'Gemini chưa phản hồi thành công; kiểm tra model, quota và API key.'};
  }
  var response=JSON.parse(http.getContentText());
  var candidates=response.candidates||[];
  var parts=(candidates[0] && candidates[0].content && candidates[0].content.parts)||[];
  var text=parts.map(function(x){return x.text||'';}).join('').trim();
  return {status:text?'OK':'EMPTY_RESPONSE', text:text,
    basis:{planningDate:p.planningDate,horizonDays:p.horizonDays,scenarioFactor:p.scenarioFactor,forecastHorizonCars:p.kpis.forecastHorizonCars,shortageCars:p.kpis.shortageCars},
    note:'Nội dung AI chỉ để diễn giải kết quả; không phải quyết định điều chuyển.'};
}

/**
 * M1 — Cân bằng tồn kho, xem lại → xác nhận → M2.
 * Lưu một nguồn duy nhất: TABLE_MAP/m1_transfer_requests.
 * Chỉ tạo YÊU CẦU, KHÔNG tự giảm tồn kho, tăng tồn DC hoặc tạo chuyến.
 * Chỉ hai hàm chuẩn bị/xác nhận/hủy có thao tác ghi; các hàm khác chỉ đọc.
 * Script Property M1_APPROVER_EMAILS: Gmail được phép xác nhận/hủy, cách nhau bởi dấu phẩy.
 */
var M1_CB = (function () {
  'use strict';
  var TABLE='m1_transfer_requests', TAB='Kiem_tra';
  var HEADERS=['request_id','planning_date','horizon_days','scenario_factor',
    'from_node_id','to_dc_id','sku_id','qty_cars','need_by','status',
    'stock_snapshot_date','created_by','created_at','input_hash',
    'cancelled_by','cancelled_at','cancel_reason','cancel_action_id'];
  var OLD_HEADERS=HEADERS.slice(0,14);
  var PENDING=['REQUESTED','M2_PLANNING','M3_PLANNING','ROUTE_APPROVED'];
  var MAX_REQUESTS=5000, PREPARE_TTL=600;
  function fail(s){throw new Error('[Cân bằng tồn kho] '+s);}
  function text(v){return String(v==null?'':v).trim();}
  function pair(a,b){return text(a)+'|'+text(b);}
  function int(v){
    if(v===null||v===undefined||v===''||typeof v==='boolean')fail('Chưa nhập số xe');
    var n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>10000)fail('Số xe phải là số nguyên từ 1 đến 10.000');
    return n;
  }
  function hash(value){
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      JSON.stringify(value),Utilities.Charset.UTF_8)
      .map(function(b){return ('0'+(b&255).toString(16)).slice(-2);}).join('');
  }
  function actor(mustApprove){
    var a=VA_TaiKhoan_current_(); // Không tin userId/email từ trình duyệt.
    var allowed=text(PropertiesService.getScriptProperties().getProperty('M1_APPROVER_EMAILS'))
      .toLowerCase().split(',').map(function(s){return s.trim();}).filter(Boolean);
    a.canApprove=allowed.indexOf(text(a.email).toLowerCase())!==-1;
    if(mustApprove&&!a.canApprove)
      fail('Chưa có quyền xác nhận. Thiết lập email được phép trong M1_APPROVER_EMAILS.');
    return a;
  }
  function read(){
    var r=VA_readTable_(TABLE,{offset:0,limit:MAX_REQUESTS});
    if(r.total!==r.rows.length)fail('Yêu cầu quá '+MAX_REQUESTS+' dòng; cần lưu trữ lịch sử');
    var seen=Object.create(null);
    r.rows.forEach(function(x){
      if(!text(x.request_id)||seen[text(x.request_id)])fail('ID yêu cầu thiếu hoặc trùng');
      seen[text(x.request_id)]=true;
    });
    return r.rows;
  }
  function block(){
    var b=VA_block_(TABLE);
    if(JSON.stringify(b.headers)!==JSON.stringify(HEADERS))
      fail('Sai header bảng '+TABLE+'. Chạy M1_CB_khoiTao để kiểm tra cấu trúc.');
    if(b.meta.policy!=='EDITABLE_TRANSACTION')fail('Bảng '+TABLE+' chưa có chính sách ghi');
    return b;
  }
  function init(){
    var lk=LockService.getScriptLock();
    if(!lk.tryLock(20000))fail('Hệ thống đang ghi, thử lại');
    try{
      var ss=VA_db_(),map=ss.getSheetByName('TABLE_MAP'),sh=ss.getSheetByName(TAB);
      if(!map||!sh)fail('Thiếu TABLE_MAP hoặc tab '+TAB);
      // Một số file Excel khi chuyển sang Sheets chỉ có 9-14 cột.
      // Bảng yêu cầu M1 có 18 cột; mở rộng số cột, không đụng dữ liệu cũ.
      if(sh.getMaxColumns()<18)
        sh.insertColumnsAfter(sh.getMaxColumns(),18-sh.getMaxColumns());
      var records=map.getDataRange().getValues();
      if(records[0].length!==19)fail('TABLE_MAP phải có 19 cột');
      var found=[];
      for(var i=1;i<records.length;i++)if(text(records[i][0])===TABLE)found.push(i+1);
      if(found.length>1)fail('TABLE_MAP có bảng trùng '+TABLE);
      if(found.length){
        var b=VA_block_(TABLE);
        if(JSON.stringify(b.headers)===JSON.stringify(HEADERS)){
          if(b.meta.policy!=='EDITABLE_TRANSACTION')fail('Bảng chưa được phép ghi');
          return {status:'OK',created:false,upgraded:false,rows:b.count};
        }
        // Tương thích bộ M1 cũ: mở rộng đúng 4 cột hủy, không sửa dữ liệu 14 cột cũ.
        if(JSON.stringify(b.headers)!==JSON.stringify(OLD_HEADERS))
          fail('Cấu trúc bảng M1 không đúng 14 hoặc 18 cột; dừng để tránh ghi sai');
        var extra=HEADERS.slice(14);
        var existing=sh.getRange(b.headerRow,15,1,4).getDisplayValues()[0];
        if(existing.some(function(v){return text(v);})){fail('Các cột O:R đang có dữ liệu, không thể nâng cấp tự động');}
        sh.getRange(b.headerRow,15,1,4).setValues([extra]);
        map.getRange(found[0],10).setValue(18);
        map.getRange(found[0],3,1,3).setValues([
          ['A'+b.headerRow+':R'+Math.max(b.headerRow,b.dataEnd),
           'A'+b.headerRow+':R'+b.headerRow,
           'A'+(b.headerRow+1)+':R'+Math.max(b.headerRow,b.dataEnd)]]);
        SpreadsheetApp.flush();
        block();
        return {status:'OK',created:false,upgraded:true,rows:b.count};
      }
      var orphan=sh.getRange(1,1,Math.max(1,sh.getLastRow()),1)
        .createTextFinder(TABLE.toUpperCase()).matchCase(true).matchEntireCell(true).findAll();
      if(orphan.length)fail('Có nhãn bảng nhưng chưa được đăng ký TABLE_MAP');
      var labelRow=sh.getLastRow()+3, headerRow=labelRow+2;
      if(sh.getMaxRows()<headerRow+2)sh.insertRowsAfter(sh.getMaxRows(),headerRow+2-sh.getMaxRows());
      sh.getRange(labelRow,1).setValue(TABLE.toUpperCase());
      sh.getRange(headerRow,1,1,18).setValues([HEADERS]);
      sh.getRange(headerRow,1,1,18).setBackground('#e3f6ee').setFontColor('#075a4d').setFontWeight('bold');
      var h=headerRow;
      map.appendRow([TABLE,TAB,'A'+h+':R'+h,'A'+h+':R'+h,'A'+(h+1)+':R'+h,
        h,h+1,h,'A',18,0,'INPUT','M1','Yêu cầu cân bằng tồn kho đã xác nhận',
        'EDITABLE_TRANSACTION','M1_CB_xacNhan','Mô phỏng; lưu yêu cầu, không chuyển tồn kho',
        'Tìm nhãn '+TABLE.toUpperCase()+' theo dòng hiện tại','M2 chỉ nhận trạng thái REQUESTED']);
      SpreadsheetApp.flush();block();
      return {status:'OK',created:true,upgraded:false,rows:0};
    }finally{lk.releaseLock();}
  }
  function pending(requests){
    var outgoing=Object.create(null),incoming=Object.create(null),active=0;
    requests.forEach(function(r){
      if(PENDING.indexOf(text(r.status).toUpperCase())<0)return;
      var q=int(r.qty_cars),a=pair(r.from_node_id,r.sku_id),b=pair(r.to_dc_id,r.sku_id);
      outgoing[a]=(outgoing[a]||0)+q;
      // Yêu cầu đang chờ không phải hàng đã về, chỉ dùng để tránh hứa 2 lần.
      incoming[b]=(incoming[b]||0)+q;active++;
    });
    return {outgoing:outgoing,incoming:incoming,active:active};
  }
  function basis(data,plan){
    return hash([plan.planningDate,plan.horizonDays,plan.scenarioFactor,
      data.config,data.nodes,data.dealers,data.history,data.inventory,
      data.reservations,data.inbound,data.policies]);
  }
  // Xếp hạng NGUỒN HÀNG, không phải phương án vận tải. M2/M3 mới kiểm tra
  // xe lồng, khung giờ, điều kiện đường và chi phí thực tế.
  function roadReferences(planningDate){
    var index=Object.create(null),rows=[];
    try { rows=M1_readAll_('road_arcs'); }
    catch(e) { Logger.log('M1_CB: thiếu dữ liệu khoảng cách tham chiếu: '+e.message);return index; }
    rows.forEach(function(r){
      var from=text(r.from_id),to=text(r.to_id),km=Number(r.km);
      if(!from||!to||from===to||!Number.isFinite(km)||km<=0)return;
      // Bỏ các bản ghi ngoài khoảng hiệu lực, không suy ra quãng đường từ tọa độ.
      try {
        if(r.valid_from&&M1_date_(r.valid_from)>planningDate)return;
        if(r.valid_to&&M1_date_(r.valid_to)<planningDate)return;
      }catch(e){return;}
      var key=pair(from,to);
      if(!index[key]||km<index[key].km){
        index[key]={km:km,verified:Number(r.verified)===1,
          sourceType:text(r.source_type)||'UNKNOWN'};
      }
    });
    return index;
  }
  function prioritizeSources(sources,need,roads,destId){
    sources.forEach(function(s){
      var arc=roads[pair(s.fromNodeId,destId)];
      // 'verified' không biến một ma trận mô phỏng thành đường GPS thực.
      s.roadKm=arc?Math.round(arc.km*10)/10:null;
      s.distanceBasis=arc?arc.sourceType:'NO_ROAD_REFERENCE';
      s.coversNeed=s.maxCars>=need;
      s.coveragePercent=need>0?Math.round(100*s.maxCars/need):0;
    });
    sources.sort(function(a,b){
      // Ưu tiên một nguồn cấp đủ, giảm việc phải chia nhỏ yêu cầu.
      if(a.coversNeed!==b.coversNeed)return a.coversNeed?-1:1;
      if(!a.coversNeed&&a.maxCars!==b.maxCars)return b.maxCars-a.maxCars;
      // Nếu khả năng bù thiếu tương đương, tham khảo OD đường bộ MÔ PHỎNG.
      if((a.roadKm===null)!==(b.roadKm===null))return a.roadKm===null?1:-1;
      if(a.roadKm!==null&&b.roadKm!==null&&a.roadKm!==b.roadKm)
        return a.roadKm-b.roadKm;
      if(a.maxCars!==b.maxCars)return b.maxCars-a.maxCars;
      return a.fromNodeId.localeCompare(b.fromNodeId);
    });
    sources.forEach(function(s,i){
      s.rank=i+1;s.recommended=i===0;s.recommendedCars=s.maxCars;
      s.reason=s.coversNeed
        ? 'Có thể cấp đủ '+need+'/'+need+' xe'
        : 'Có thể cấp '+s.maxCars+'/'+need+' xe, còn thiếu '+(need-s.maxCars)+' xe';
      if(Number.isFinite(Number(s.sourceRemainingCars)))s.reason+=' · nguồn có '+s.sourceRemainingCars+' xe khả dụng';
      if(s.roadKm!==null)s.reason+=' · khoảng cách tham chiếu '+s.roadKm+' km (mô phỏng)';
      else s.reason+=' · chưa có khoảng cách đường bộ tham chiếu';
    });
    return sources;
  }
  function build(data,plan,requests){
    var pend=pending(requests), plans=Object.create(null), inventory=Object.create(null);
    (plan.stockPlans||[]).forEach(function(p){plans[pair(p.dcId,p.skuId)]=p;});
    var held=Object.create(null);
    data.reservations.forEach(function(r){
      if(text(r.status).toUpperCase()==='ACTIVE'){
        held[text(r.stock_id)]=(held[text(r.stock_id)]||0)+M1_num_(r.qty_cars,'giữ chỗ');
      }
    });
    data.inventory.forEach(function(r){
      inventory[pair(r.node_id,r.sku_id)]=M1_num_(r.on_hand,'on_hand')-(held[text(r.stock_id)]||0);
    });
    var roads=roadReferences(plan.planningDate);
    var names=Object.create(null);
    data.nodes.forEach(function(n){names[text(n.node_id)]=text(n.name)||text(n.node_id);});
    var offers=Object.create(null);
    (plan.replenishmentCandidates||[]).forEach(function(c){
      if(text(c.status)!=='CANDIDATE_REVIEW'||!c.fromNodeId)return;
      var sourceKey=pair(c.fromNodeId,c.skuId),destKey=pair(c.toDcId,c.skuId);
      var donor=plans[sourceKey],physical=inventory[sourceKey];
      if(!Number.isFinite(physical))fail('Thiếu tồn kho nguồn '+sourceKey);
      // DC xuất hàng chỉ được dùng PHẦN DƯ trong tồn hiện hữu, không ứng trước inbound.
      var capacity=donor?Math.max(0,physical-donor.forecastHorizonCars-donor.safetyCars):physical;
      var available=Math.max(0,Math.floor(capacity-(pend.outgoing[sourceKey]||0)));
      var shortage=plans[destKey]&&Number(plans[destKey].shortageCars)||0;
      var needed=Math.max(0,Math.floor(shortage-(pend.incoming[destKey]||0)));
      if(available<1||needed<1)return;
      var a=offers[destKey]||(offers[destKey]=[]);
      a.push({fromNodeId:text(c.fromNodeId),fromName:names[text(c.fromNodeId)]||text(c.fromNodeId),
        sourceRemainingCars:available,maxCars:Math.min(available,needed)});
    });
    var rows=(plan.stockPlans||[]).filter(function(p){return p.shortageCars>0;})
      .map(function(p){
        var k=pair(p.dcId,p.skuId),remaining=Math.max(0,Math.floor(p.shortageCars-(pend.incoming[k]||0)));
        return {toDcId:p.dcId,dcName:names[p.dcId]||p.dcId,skuId:p.skuId,
          shortageCars:p.shortageCars,pendingCars:pend.incoming[k]||0,remainingCars:remaining,
          needBy:p.needBy,sources:prioritizeSources((offers[k]||[]).map(function(s){
            return Object.assign({},s,{maxCars:Math.min(s.maxCars,remaining)});
          }).filter(function(s){return s.maxCars>0;}),remaining,roads,p.dcId)};
      });
    var version=VA_CORE.versionRows_();
    return {status:plan.stockFresh?'OK':'STALE_STOCK',planningDate:plan.planningDate,
      horizonDays:plan.horizonDays,scenarioFactor:plan.scenarioFactor,
      stockSnapshotDate:plan.stockSnapshotDate,stockFresh:plan.stockFresh,
      basisHash:basis(data,plan),ordersVersion:version.M2_ORDERS,
      pendingRequests:pend.active,rows:plan.stockFresh?rows:[],
      requests:requests.slice(-20).reverse().map(function(r){
        return {requestId:text(r.request_id),fromNodeId:text(r.from_node_id),
          toDcId:text(r.to_dc_id),skuId:text(r.sku_id),qtyCars:Number(r.qty_cars),
          status:text(r.status),needBy:M1_date_(r.need_by),
          createdBy:text(r.created_by),cancelReason:text(r.cancel_reason)};
      })};
  }
  function context(options){
    block();var data=M1_load_(),plan=M1_calculate_(data,options||{}),requests=read();
    return build(data,plan,requests);
  }
  function getCurrentRequest(id){
    var b=block();if(!b.count)return null;
    var ids=b.sheet.getRange(b.dataStart,1,b.count,1).getValues();
    var index=-1;
    ids.forEach(function(row,i){if(text(row[0])===id){if(index!==-1)fail('Trùng ID yêu cầu');index=i;}});
    if(index<0)return null;
    var cells=b.sheet.getRange(b.dataStart+index,1,1,18).getValues()[0];
    return {number:b.dataStart+index,row:Object.fromEntries(HEADERS.map(function(h,i){return [h,cells[i]];})),block:b};
  }
  function validateSelection(s,item){
    if(!s.stockFresh)fail('Tồn kho đã cũ; cần tải bản chốt mới');
    var line=s.rows.find(function(r){return r.toDcId===item.toDcId&&r.skuId===item.skuId;});
    var source=line&&line.sources.find(function(r){return r.fromNodeId===item.fromNodeId;});
    if(!source||int(item.qtyCars)>source.maxCars)fail('Nguồn hoặc số xe không còn phù hợp; bấm Tính lại dự báo');
    return {line:line,source:source};
  }
  function checkLinks(requestId){
    var links=VA_readTable_('WORKFLOW_LINKS',{limit:5000});
    if(links.total!==links.rows.length)fail('Danh sách liên kết M2 quá dài; chưa cho hủy');
    return links.rows.some(function(r){return text(r.source_id)===requestId||text(r.target_id)===requestId;});
  }
  function verifyId(id,prefix){
    if(!new RegExp('^'+prefix+'-[A-Za-z0-9-]{16,100}$').test(id))fail('Mã thao tác không hợp lệ');
    return id;
  }
  function prepare(input){
    var a=actor(true);
    if(!input||typeof input!=='object')fail('Thiếu dữ liệu');
    var item={fromNodeId:text(input.fromNodeId),toDcId:text(input.toDcId),
      skuId:text(input.skuId),qtyCars:int(input.qtyCars)};
    if([item.fromNodeId,item.toDcId,item.skuId].some(function(v){return !/^[A-Za-z0-9_-]{1,60}$/.test(v);}))
      fail('Mã điểm kho hoặc dòng xe không hợp lệ');
    var current=context(input.options);
    if(text(input.basisHash)!==current.basisHash||Number(input.ordersVersion)!==current.ordersVersion)
      fail('Dữ liệu đã thay đổi; hãy tải lại đề xuất cân bằng');
    var eligible=validateSelection(current,item);
    var requestId='M1BAL-'+Utilities.getUuid(),token=Utilities.getUuid();
    var payload={requestId:requestId,actorId:a.userId,item:item,options:{
      planningDate:current.planningDate,horizonDays:current.horizonDays,scenarioFactor:current.scenarioFactor},
      basisHash:current.basisHash,ordersVersion:current.ordersVersion,
      needBy:eligible.line.needBy,stockSnapshotDate:current.stockSnapshotDate};
    CacheService.getScriptCache().put('M1CB:'+token,JSON.stringify(payload),PREPARE_TTL);
    return {status:'READY',token:token,requestId:requestId,
      fromName:eligible.source.fromName,dcName:eligible.line.dcName,
      fromNodeId:item.fromNodeId,toDcId:item.toDcId,skuId:item.skuId,
      qtyCars:item.qtyCars,needBy:payload.needBy};
  }
  function confirm(token){
    var a=actor(true),t=text(token);
    if(!/^[a-f0-9-]{36}$/i.test(t))fail('Mã xác nhận không hợp lệ');
    var raw=CacheService.getScriptCache().get('M1CB:'+t);
    if(!raw)fail('Phiên xem lại hết hạn. Hãy chọn và xem lại yêu cầu lần nữa.');
    var p=JSON.parse(raw);
    if(p.actorId!==a.userId)fail('Yêu cầu không thuộc tài khoản này');
    var result=VA_CORE.withMutation_({eventType:'M1_REPLENISHMENT_APPROVED',
      sourceModule:'M1',entityType:TABLE,entityId:p.requestId,actorId:a.userId,
      requestId:p.requestId,expectedVersions:{M2_ORDERS:p.ordersVersion}},function(){
      var existing=getCurrentRequest(p.requestId);
      if(existing){
        var old=existing.row;
        if(text(old.created_by)!==a.userId||text(old.from_node_id)!==p.item.fromNodeId||
           text(old.to_dc_id)!==p.item.toDcId||text(old.sku_id)!==p.item.skuId||
           Number(old.qty_cars)!==p.item.qtyCars)fail('Mã xác nhận đã thuộc nội dung khác');
        return {recovered:true}; // trường hợp dòng đã ghi nhưng sự kiện thất bại.
      }
      var s=context(p.options);
      if(s.basisHash!==p.basisHash)fail('Nguồn dữ liệu đã đổi; phải tính lại trước khi xác nhận');
      validateSelection(s,p.item);
      var b=block();
      var vals=VA_toRow_(b.headers,{request_id:p.requestId,planning_date:s.planningDate,
        horizon_days:s.horizonDays,scenario_factor:s.scenarioFactor,
        from_node_id:p.item.fromNodeId,to_dc_id:p.item.toDcId,sku_id:p.item.skuId,
        qty_cars:p.item.qtyCars,need_by:p.needBy,status:'REQUESTED',
        stock_snapshot_date:s.stockSnapshotDate,created_by:a.userId,
        created_at:new Date().toISOString(),input_hash:p.basisHash});
      b.sheet.insertRowsAfter(b.dataEnd,1);
      b.sheet.getRange(b.dataEnd+1,1,1,18).setValues([vals]);
      return {recovered:false};
    });
    if(result.status==='ALREADY_APPLIED'){
      var saved=getCurrentRequest(p.requestId);
      if(!saved||text(saved.row.created_by)!==a.userId||
         text(saved.row.from_node_id)!==p.item.fromNodeId||
         text(saved.row.to_dc_id)!==p.item.toDcId||
         text(saved.row.sku_id)!==p.item.skuId||Number(saved.row.qty_cars)!==p.item.qtyCars)
        fail('Mã xác nhận đã tồn tại nhưng không khớp nội dung yêu cầu');
    }
    return {status:result.status,requestId:p.requestId,
      message:'Đã gửi yêu cầu sang M2. Chưa xuất hoặc nhập kho.'};
  }
  function cancel(input){
    var a=actor(true);
    if(!input||typeof input!=='object')fail('Thiếu nội dung hủy');
    var id=verifyId(text(input.requestId),'M1BAL'),action=verifyId(text(input.actionId),'M1CANCEL');
    var reason=text(input.reason).replace(/\s+/g,' ');
    if(reason.length<5||reason.length>180||/^[=+@]/.test(reason))
      fail('Lý do hủy cần 5–180 ký tự và không bắt đầu bằng ký tự công thức');
    var expected=Number(input.ordersVersion);
    if(!Number.isInteger(expected)||expected<0)fail('Dữ liệu đã cũ; tải lại danh sách yêu cầu');
    var res=VA_CORE.withMutation_({eventType:'M1_REPLENISHMENT_CANCELLED',sourceModule:'M1',
      entityType:TABLE,entityId:id,actorId:a.userId,requestId:action,
      expectedVersions:{M2_ORDERS:expected}},function(){
      var rec=getCurrentRequest(id);
      if(!rec)fail('Không tìm thấy yêu cầu');
      var r=rec.row;
      if(text(r.created_by)!==a.userId)fail('Chỉ tài khoản tạo yêu cầu được hủy');
      if(text(r.status)==='CANCELLED' && text(r.cancel_action_id)===action) {
        return {recovered:true};
      }
      if(text(r.status)!=='REQUESTED')fail('M2 đã tiếp nhận hoặc yêu cầu không còn chờ; không thể tự hủy');
      if(checkLinks(id))fail('Yêu cầu đã có liên kết nghiệp vụ; phải xử lý tại module tiếp theo');
      // Một lần ghi đủ 18 cột, không tạo trạng thái CANCELLED thiếu lý do.
      var updated=HEADERS.map(function(h){return r[h]==null?'':r[h];});
      updated[9]='CANCELLED';updated[14]=a.userId;
      updated[15]=new Date().toISOString();updated[16]=reason;updated[17]=action;
      rec.block.sheet.getRange(rec.number,1,1,18).setValues([updated]);
      return {recovered:false};
    });
    if(res.status==='ALREADY_APPLIED'){
      var saved=getCurrentRequest(id);
      if(!saved||text(saved.row.status)!=='CANCELLED'||
         text(saved.row.cancel_action_id)!==action||text(saved.row.cancelled_by)!==a.userId)
        fail('Mã hủy đã dùng nhưng trạng thái yêu cầu chưa khớp');
    }
    return {status:res.status,requestId:id,message:'Đã hủy yêu cầu. Tồn kho không thay đổi.'};
  }
  function preview(options){
    var s=context(options);
    try { var a=actor(false);s.actorId=a.userId;s.canApprove=a.canApprove; }
    catch(e){s.actorId='';s.canApprove=false;}
    return s;
  }
  function forM2(){return read().filter(function(r){return text(r.status)==='REQUESTED';})
    .map(function(r){return {requestId:text(r.request_id),fromNodeId:text(r.from_node_id),
      toDcId:text(r.to_dc_id),skuId:text(r.sku_id),qtyCars:int(r.qty_cars),
      needBy:M1_date_(r.need_by),status:text(r.status)};});}
  return {init:init,preview:preview,prepare:prepare,confirm:confirm,cancel:cancel,forM2:forM2};
})();

function M1_CB_khoiTao(){
  VA_P_blockLegacy_();var r=M1_CB.init();Logger.log(JSON.stringify(r,null,2));return r;}
function M1_CB_kiemTra(){
  VA_P_blockLegacy_();var s=M1_CB.preview();var r={status:s.status,stockFresh:s.stockFresh,
  missingGroups:s.rows.filter(function(x){return x.remainingCars>0;}).length,
  pendingRequests:s.pendingRequests,requests:s.requests.length,table:'m1_transfer_requests'};
  Logger.log(JSON.stringify(r,null,2));return r;}
function M1_CB_layLuaChon(options){
  VA_P_blockLegacy_();return M1_CB.preview(options);}
function M1_CB_chuanBi(input){
  VA_P_blockLegacy_();return M1_CB.prepare(input);}
function M1_CB_xacNhan(token){
  VA_P_blockLegacy_();return M1_CB.confirm(token);}
function M1_CB_huy(input){
  VA_P_blockLegacy_();return M1_CB.cancel(input);}
function M1_CB_layYeuCauM2(){
  VA_P_blockLegacy_();return M1_CB.forM2();}