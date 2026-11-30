/**
 * VA Logistics — Trang chủ và điều hướng Web App.
 * Bản vá: dùng nền bản đồ cùng hệ với M3/M4 và gắn cảnh báo tồn kho DC.
 */

function VA_TrangChu_layDuLieu() {
  VA_P_blockLegacy_();
  var notices = [];

  function readRows(table) {
    try {
      var result = VA_readTable_(table, { limit: 20000 });
      if (result.total > result.rows.length) throw new Error('Bảng vượt giới hạn đọc 20.000 dòng.');
      return result.rows;
    } catch (err) {
      notices.push('Chưa đọc được ' + table + ': ' + err.message);
      return null;
    }
  }

  var orders = readRows('orders');
  var vehicles = readRows('vehicles');
  var history = readRows('demand_monthly');
  var plans = readRows('m3_plans');
  var nodes = readRows('nodes');
  var dealers = readRows('dealers');
  var m1Transfers = readRows('m1_transfer_requests');

  var placeNames = Object.create(null);
  (nodes || []).forEach(function (r) { placeNames[String(r.node_id)] = String(r.name || r.node_id); });
  (dealers || []).forEach(function (r) { placeNames[String(r.dealer_id)] = String(r.name || r.dealer_id); });

  var routesByPair = new Map();
  (orders || []).forEach(function (order) {
    var from = String(order.origin_id || '').trim();
    var to = String(order.destination_id || '').trim();
    if (!from || !to) return;
    var key = JSON.stringify([from, to]);
    var route = routesByPair.get(key);
    if (!route) {
      route = { from: placeNames[from] || from, to: placeNames[to] || to, orders: 0, cars: 0 };
      routesByPair.set(key, route);
    }
    route.orders += 1;
    var qty = Number(order.qty_cars);
    if (Number.isFinite(qty) && qty >= 0) route.cars += qty;
  });
  var routes = Array.from(routesByPair.values()).sort(function (a, b) {
    return b.orders - a.orders || b.cars - a.cars;
  });

  var demand = Object.create(null);
  var badHistory = 0;
  (history || []).forEach(function (r) {
    try {
      var month = M1_date_(r.month).slice(0, 7);
      var qty = Number(r.qty_cars);
      if (r.qty_cars == null || String(r.qty_cars).trim() === '' || !Number.isFinite(qty) || qty < 0) {
        throw new Error('Số lượng không hợp lệ.');
      }
      demand[month] = (demand[month] || 0) + qty;
    } catch (err) { badHistory += 1; }
  });
  if (badHistory) notices.push(badHistory + ' dòng lịch sử thiếu ngày hoặc số lượng hợp lệ.');

  var activePlans = (plans || []).filter(function (p) {
    return p.status === 'NEEDS_VERIFICATION' || p.status === 'APPROVED_SIMULATION_FOR_M4';
  });

  var cost = null;
  if (activePlans.length > 0) {
    var amounts = activePlans.map(function (p) {
      try {
        var summary = JSON.parse(String(p.summary_json || '{}'));
        var amount = summary.costVnd;
        return Number.isFinite(amount) && amount >= 0 ? amount : null;
      } catch (err) { return null; }
    });
    if (amounts.every(function (n) { return n !== null; })) cost = amounts.reduce(function (sum, n) { return sum + n; }, 0);
    else notices.push('Có phương án M3 thiếu chi phí hợp lệ.');
  }

  var ready = vehicles === null ? null : vehicles.filter(function (v) {
    return String(v.status).trim() === 'READY';
  }).length;

  var draftCount = (plans || []).filter(function (p) { return p.status === 'NEEDS_VERIFICATION'; }).length;
  if (draftCount > 0) notices.unshift(draftCount + ' phương án M3 đang chờ xác minh.');
  if (ready === 0) notices.push('Hiện chưa có xe ở trạng thái sẵn sàng.');

  var orderStats = Object.create(null);
  (orders || []).forEach(function (o) {
    var from = String(o.origin_id || '').trim();
    var to = String(o.destination_id || '').trim();
    var qty = Number(o.qty_cars);
    if (!Number.isFinite(qty) || qty < 0) qty = 0;
    if (from) {
      if (!orderStats[from]) orderStats[from] = { outOrders: 0, outCars: 0, inOrders: 0, inCars: 0 };
      orderStats[from].outOrders++; orderStats[from].outCars += qty;
    }
    if (to) {
      if (!orderStats[to]) orderStats[to] = { outOrders: 0, outCars: 0, inOrders: 0, inCars: 0 };
      orderStats[to].inOrders++; orderStats[to].inCars += qty;
    }
  });

  var dealersByDc = Object.create(null), dealersByCrossdock = Object.create(null);
  (dealers || []).forEach(function (d) {
    var dc = String(d.dc_id || '').trim(), x = String(d.crossdock_id || '').trim();
    if (dc) dealersByDc[dc] = (dealersByDc[dc] || 0) + 1;
    if (x) dealersByCrossdock[x] = (dealersByCrossdock[x] || 0) + 1;
  });

  function validCoordinates(r) {
    var lat = Number(r.latitude), lng = Number(r.longitude);
    return Number.isFinite(lat) && Number.isFinite(lng) && lat > 7 && lat < 24 && lng > 101 && lng < 111;
  }

  var inventoryAlerts = Object.create(null);
  (m1Transfers || []).forEach(function (r) {
    var toId = String(r.to_dc_id || r.destination_id || '').trim();
    if (!toId) return;
    var qty = Number(r.qty_cars);
    if (!Number.isFinite(qty) || qty <= 0) qty = 0;
    var status = String(r.status || '').trim().toUpperCase();
    if (['CANCELLED','REJECTED','CLOSED'].indexOf(status) >= 0) return;
    if (!inventoryAlerts[toId]) inventoryAlerts[toId] = { nodeId: toId, qtyCars: 0, requests: 0, urgent: 0, statusSet: {} };
    inventoryAlerts[toId].qtyCars += qty;
    inventoryAlerts[toId].requests += 1;
    if (String(r.priority || '').toUpperCase() === 'HIGH' || String(r.urgency || '').toUpperCase() === 'HIGH' || qty >= 15) inventoryAlerts[toId].urgent += 1;
    inventoryAlerts[toId].statusSet[status || 'REQUESTED'] = true;
  });
  Object.keys(inventoryAlerts).forEach(function (k) {
    var a = inventoryAlerts[k];
    a.level = a.qtyCars >= 20 || a.urgent > 0 ? 'HIGH' : (a.qtyCars >= 8 ? 'MEDIUM' : 'LOW');
    a.label = a.level === 'HIGH' ? 'Gấp' : (a.level === 'MEDIUM' ? 'Cần xử lý' : 'Theo dõi');
    a.statusSummary = Object.keys(a.statusSet).sort().join(', ');
  });

  var places = [];
  (nodes || []).forEach(function (r) {
    if (!validCoordinates(r)) return;
    var id = String(r.node_id || '').trim();
    var rawType = String(r.node_type || '').toLowerCase();
    var type = /cross|trung chuyển/i.test(rawType) ? 'CROSS_DOCK' : /nhà máy|factory|plant/i.test(rawType) ? 'FACTORY' : 'DC';
    places.push({
      id: id, name: String(r.name || id), type: type,
      lat: Number(r.latitude), lng: Number(r.longitude),
      capacityCars: Number.isFinite(Number(r.capacity_cars)) ? Number(r.capacity_cars) : null,
      relatedDealers: type === 'DC' ? (dealersByDc[id] || 0) : type === 'CROSS_DOCK' ? (dealersByCrossdock[id] || 0) : null,
      orderStats: orderStats[id] || null,
      inventoryAlert: inventoryAlerts[id] || null,
      coordinateBasis: String(r.coordinate_basis || '')
    });
  });
  (dealers || []).forEach(function (r) {
    if (!validCoordinates(r)) return;
    var id = String(r.dealer_id || '').trim();
    places.push({
      id: id, name: String(r.name || id), type: 'DEALER',
      lat: Number(r.latitude), lng: Number(r.longitude),
      dcId: String(r.dc_id || ''), crossdockId: String(r.crossdock_id || ''),
      plannedMonthCars: Number.isFinite(Number(r.plan_month_cars)) ? Number(r.plan_month_cars) : null,
      plannedYearCars: Number.isFinite(Number(r.plan_year_cars)) ? Number(r.plan_year_cars) : null,
      orderStats: orderStats[id] || null,
      coordinateBasis: String(r.coordinate_basis || '')
    });
  });

  if (nodes === null || dealers === null) notices.push('Bản đồ mạng lưới chưa tải đủ danh mục nút vận hành hoặc đại lý.');
  var mapped = { FACTORY: 0, DC: 0, CROSS_DOCK: 0, DEALER: 0 };
  places.forEach(function (p) { mapped[p.type]++; });
  if (nodes !== null && dealers !== null && places.length !== nodes.length + dealers.length) {
    notices.push('Có ' + (nodes.length + dealers.length - places.length) + ' điểm thiếu tọa độ hợp lệ nên chưa xuất hiện trên bản đồ.');
  }

  var alertList = Object.keys(inventoryAlerts).map(function (k) { return inventoryAlerts[k]; }).sort(function (a, b) {
    var rank = { HIGH: 3, MEDIUM: 2, LOW: 1 };
    return (rank[b.level] || 0) - (rank[a.level] || 0) || b.qtyCars - a.qtyCars || a.nodeId.localeCompare(b.nodeId);
  });
  alertList.slice(0, 5).forEach(function (a) {
    notices.unshift('DC ' + a.nodeId + ' ' + a.label.toLowerCase() + ': ' + a.requests + ' yêu cầu M1, ' + a.qtyCars + ' ô tô cần xử lý.');
  });

  var trips = 0, covered = 0;
  activePlans.forEach(function (p) {
    try {
      var sm = JSON.parse(String(p.summary_json || '{}'));
      trips += Number(sm.tripCount) || 0;
      covered += Number(sm.coveredTrips) || 0;
    } catch (err) {}
  });

  var tracking = [];
  try { tracking = VA_M4.overview_(); } catch (e) { notices.push('Chưa đọc được mốc tiến độ M4: ' + e.message); }

  return {
    tracking: tracking,
    places: places,
    inventoryAlerts: alertList,
    placeTypeCounts: mapped,
    activePlans: activePlans.length,
    draftPlans: draftCount,
    tripCount: trips,
    coveredTrips: covered,
    orders: orders === null ? null : orders.length,
    ready: ready,
    cost: cost,
    routeCount: orders === null ? null : routes.length,
    centerCount: dealers === null ? null : new Set(dealers.map(function (d) { return d.dc_id; }).filter(Boolean)).size,
    demand: demand,
    routes: routes.slice(0, 5),
    notices: notices,
    updatedAt: new Date().toISOString()
  };
}
