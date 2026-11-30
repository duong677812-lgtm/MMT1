   /**
 * MMT1 — Kiểm tra nội bộ.
 *
 * Các hàm không có dấu "_" cuối tên:
 * chọn trực tiếp trong danh sách cạnh nút Chạy.
 *
 * Tất cả đều qua xác minh quản trị trong secu.gs.
 */

// ==================================================
// CÁC HÀM CHỌN ĐỂ CHẠY
// ==================================================

function VA_KT_Chay_(code) {
  var result = VA_P_INTERNAL_CHECKS_.run(code);

  if (result !== undefined) {
    Logger.log(JSON.stringify(result, null, 2));
  }

  return result;
}

function VA_01_kiemTraKetNoi() {
  return VA_KT_Chay_('CONNECTION');
}

function VA_01_kiemTraDocDuLieu() {
  return VA_KT_Chay_('DATA');
}

function M1_kiemTraAI() {
  return VA_KT_Chay_('AI');
}

function VA_KT_AppCore() {
  return VA_KT_Chay_('APP_CORE');
}

function VA_KT_KiemTraCore() {
  return VA_KT_Chay_('CORE');
}

function M1_kiemTraCotThang() {
  return VA_KT_Chay_('DATES');
}

function VA_KT_M1_ChuanBiCanBang() {
  return VA_KT_Chay_('PREPARE_M1');
}

function VA_KT_QuyenCaiDat() {
  return VA_KT_Chay_('SETTINGS');
}

function VA_KT_MauNgayM1() {
  return VA_KT_Chay_('MONTH_SAMPLE');
}

function VA_KT_KhoiPhucThangM1() {
  return VA_KT_Chay_('MONTH_REPAIR');
}

/**
 * Giữ tên cũ để tương thích.
 * Chỉ khôi phục cột month của demand_monthly.
 * Không sửa bảng demand_daily_dc.
 */
function M1_suaNgayLechMotDong() {
  return VA_KT_Chay_('MONTH_REPAIR');
}

// ==================================================
// KIỂM TRA KẾT NỐI / TABLE_MAP
// ==================================================

function VA_01_kiemTraKetNoi_() {
  VA_P_blockLegacy_();

  var db = VA_db_();

  var expectedTabs = [
    'HUONG_DAN', 'TABLE_MAP', 'Trang_chu', 'Danh_muc_He_thong',
    'M1_Du_bao_Ton_kho', 'M1_Ke_hoach', 'M2_Gom_don_Phan_xe',
    'M3_Toi_uu_Van_tai', 'M3_Da_phuong_thuc', 'M4_Theo_doi_ESG',
    'Cai_dat', 'Tai_khoan', 'Nguon_va_gia_dinh', 'Kiem_tra',
    '_VA_IMPORT_LOG'
  ];
  var missingTabs = expectedTabs.filter(function (name) {
    return !db.getSheetByName(name);
  });

  if (missingTabs.length) {
    throw new Error('Thiếu tab: ' + missingTabs.join(', '));
  }

  var mapSheet = db.getSheetByName('TABLE_MAP');
  var map = mapSheet.getDataRange().getValues();

  var header = map[0].map(function (value) {
    return String(value).trim();
  });

  var required = [
    'table_id',
    'tab_name',
    'column_count',
    'header_row'
  ];

  var missingColumns = required.filter(function (name) {
    return header.indexOf(name) < 0;
  });

  if (missingColumns.length) {
    throw new Error(
      'TABLE_MAP thiếu cột: ' + missingColumns.join(', ')
    );
  }

  var col = {};

  header.forEach(function (name, index) {
    col[name] = index;
  });

  var records = map.slice(1).filter(function (row) {
    return String(row[col.table_id] || '').trim();
  });

  var ids = records.map(function (row) {
    return String(row[col.table_id]).trim();
  });

  if (new Set(ids).size !== ids.length) {
    throw new Error('TABLE_MAP có table_id bị trùng.');
  }

  var errors = [];

  records.forEach(function (row) {
    var id = String(row[col.table_id]).trim();
    var tab = String(row[col.tab_name]).trim();

    if (!db.getSheetByName(tab)) {
      errors.push(id + ': thiếu tab ' + tab);
      return;
    }

    var count = Number(row[col.column_count]);
    var originalHeaderRow = Number(row[col.header_row]);

    if (
      !Number.isInteger(count) ||
      count < 1 ||
      !Number.isInteger(originalHeaderRow) ||
      originalHeaderRow < 3
    ) {
      errors.push(
        id + ': column_count hoặc header_row không hợp lệ'
      );
      return;
    }

    try {
      var block = VA_block_(id);

      if (block.headerRow !== originalHeaderRow) {
        Logger.log(
          id +
          ': vị trí ban đầu = ' + originalHeaderRow +
          ', vị trí hiện tại = ' + block.headerRow
        );
      }
    } catch (error) {
      errors.push(id + ': ' + error.message);
    }
  });

  var result = {
    status: errors.length ? 'CAN_SUA' : 'OK',
    spreadsheet: db.getName(),
    tabs: expectedTabs.length,
    mappedTables: records.length,
    checked: 'Chỉ kiểm tra cấu trúc; chưa kiểm tra thuật toán',
    errors: errors.slice(0, 20)
  };

  if (errors.length) {
    Logger.log(JSON.stringify(result, null, 2));

    throw new Error(
      'Có ' + errors.length + ' lỗi mapping; xem nhật ký.'
    );
  }

  return result;
}

// ==================================================
// KIỂM TRA ĐỌC DỮ LIỆU
// ==================================================

function VA_01_kiemTraDocDuLieu_() {
  VA_P_blockLegacy_();

  // Số dòng tham chiếu của bộ dữ liệu.
  // Khác số dòng tham chiếu không đồng nghĩa bảng bị lỗi.
  var tables = [
    ['nodes', 5],
    ['dealers', 42],
    ['demand_monthly', 18144],
    ['inventory', 60],
    ['orders', 9],
    ['vehicles', 46],
    ['road_arcs', 2162]
  ];

  return tables.map(function (pair) {
    var name = pair[0];
    var expected = pair[1];

    var result = VA_readTable_(name, {
      offset: 0,
      limit: 1
    });

    return {
      table: name,
      status: result.total === expected
        ? 'OK'
        : 'KHAC_SO_DONG_THAM_CHIEU',
      rows: result.total,
      referenceRows: expected,
      currentRange: result.rangeNow,
      sample: result.rows.length ? result.rows[0] : null
    };
  });
}

// ==================================================
// KIỂM TRA TOÀN BỘ CỘT THÁNG
// ==================================================

function VA_KT_CotThangNoiBo_() {
  VA_P_blockLegacy_();

  var b = VA_block_('demand_monthly');
  var col = b.headers.indexOf('month');

  if (col < 0) {
    throw new Error('Bảng demand_monthly thiếu cột month');
  }

  var values = b.count
    ? b.sheet.getRange(
        b.dataStart,
        col + 1,
        b.count,
        1
      ).getValues()
    : [];

  var invalidCount = 0;
  var errors = [];

  values.forEach(function (row, index) {
    try {
      M1_date_(row[0]);
    } catch (error) {
      invalidCount++;

      if (errors.length < 20) {
        errors.push({
          sheetRow: b.dataStart + index,
          cell: b.sheet.getRange(
            b.dataStart + index,
            col + 1
          ).getA1Notation(),
          value: String(row[0]),
          error: error.message
        });
      }
    }
  });

  return {
    table: 'demand_monthly',
    totalRows: b.count,
    validRows: b.count - invalidCount,
    invalidRows: invalidCount,
    firstErrors: errors
  };
}

// ==================================================
// THỬ CHUẨN BỊ CÂN BẰNG — CHƯA XÁC NHẬN YÊU CẦU
// ==================================================

function VA_KT_ChuanBiCanBangNoiBo_() {
  VA_P_blockLegacy_();

  var plan = M1_CB_layLuaChon({
    planningDate: Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd'),
    horizonDays: 7,
    scenarioFactor: 1
  });

  if (!plan.stockFresh) {
    throw new Error('Tồn kho đã cũ hoặc không hợp lệ. Ngày kế hoạch: ' + plan.planningDate +
      '; ngày snapshot: ' + (plan.stockSnapshotDate || 'không xác định') +
      '. Kiểm tra SPREADSHEET_ID và ngày tồn kho as_of; không sửa ngày tồn kho thực chỉ để vượt kiểm tra.');
  }

  var row = plan.rows.find(function (item) {
    return item.remainingCars > 0 &&
      item.sources &&
      item.sources.some(function (source) {
        return source.maxCars >= 1;
      });
  });

  if (!row) {
    throw new Error('Không có nguồn hàng phù hợp để chuẩn bị.');
  }

  var source = row.sources.find(function (item) {
    return item.maxCars >= 1;
  });

  // Hàm nghiệp vụ vẫn kiểm tra quyền người duyệt M1.
  // Chỉ chuẩn bị, không gọi M1_CB_xacNhan.
  return M1_CB_chuanBi({
    fromNodeId: source.fromNodeId,
    toDcId: row.toDcId,
    skuId: row.skuId,
    qtyCars: 1,
    basisHash: plan.basisHash,
    ordersVersion: plan.ordersVersion,
    options: {
      planningDate: plan.planningDate,
      horizonDays: plan.horizonDays,
      scenarioFactor: plan.scenarioFactor
    }
  });
}

// ==================================================
// XEM MẪU NGÀY — CHỈ ĐỌC
// ==================================================

function VA_KT_MauNgayM1_() {
  VA_P_blockLegacy_();

  var b = VA_block_('demand_monthly');

  var fields = [
    'demand_id',
    'month',
    'dealer_id',
    'sku_id',
    'observed_at'
  ];

  fields.forEach(function (key) {
    if (b.headers.indexOf(key) < 0) {
      throw new Error('Thiếu cột ' + key);
    }
  });

  var count = Math.min(8, b.count);
  var samples = [];

  if (count > 0) {
    var range = b.sheet.getRange(
      b.dataStart,
      1,
      count,
      b.meta.columnCount
    );

    var values = range.getDisplayValues();
    var formulas = range.getFormulas();

    samples = values.map(function (row, index) {
      var item = {
        sheetRow: b.dataStart + index
      };

      fields.forEach(function (key) {
        item[key] = row[b.headers.indexOf(key)];
      });

      item.monthFormula =
        formulas[index][b.headers.indexOf('month')];

      return item;
    });
  }

  return {
    table: 'demand_monthly',
    tab: b.sheet.getName(),
    headerRow: b.headerRow,
    dataStart: b.dataStart,
    totalRows: b.count,
    samples: samples
  };
}

// ==================================================
// KHÔI PHỤC MONTH — KIỂM TRA + SAO LƯU + GHI Ô TRỐNG
// ==================================================

function VA_KT_KhoiPhucThangM1_() {
  VA_P_blockLegacy_();

  var lock = LockService.getScriptLock();

  if (!lock.tryLock(20000)) {
    throw new Error(
      'Đang có thao tác ghi dữ liệu khác. Thử lại sau.'
    );
  }

  try {
    var b = VA_block_('demand_monthly');

    var required = [
      'demand_id',
      'month',
      'dealer_id',
      'sku_id',
      'observed_at'
    ];

    required.forEach(function (key) {
      if (b.headers.indexOf(key) < 0) {
        throw new Error('Thiếu cột ' + key);
      }
    });

    if (!b.count || b.count > 45000) {
      throw new Error(
        'Số dòng demand_monthly không phù hợp để khôi phục.'
      );
    }

    var col = {};

    required.forEach(function (key) {
      col[key] = b.headers.indexOf(key);
    });

    var rows = b.sheet.getRange(
      b.dataStart,
      1,
      b.count,
      b.meta.columnCount
    ).getValues();

    var monthRange = b.sheet.getRange(
      b.dataStart,
      col.month + 1,
      b.count,
      1
    );

    var formulas = monthRange.getFormulas();
    var patches = [];
    var seen = Object.create(null);
    var unchanged = 0;

    function text(value) {
      return String(value == null ? '' : value).trim();
    }

    // Kiểm tra toàn bộ trước khi ghi bất kỳ ô nào.
    rows.forEach(function (row, index) {
      var sheetRow = b.dataStart + index;

      var id = text(row[col.demand_id]);
      var dealer = text(row[col.dealer_id]);
      var sku = text(row[col.sku_id]);

      var match = /^DM-(\d{4})(\d{2})-(.+)$/.exec(id);

      if (
        !match ||
        !dealer ||
        !sku ||
        match[3] !== dealer + '-' + sku
      ) {
        throw new Error(
          'Mã demand_id không khớp đại lý/SKU tại dòng ' +
          sheetRow + ': ' + id
        );
      }

      if (seen[id]) {
        throw new Error(
          'Trùng demand_id tại dòng ' + sheetRow + ': ' + id
        );
      }

      seen[id] = true;

      var expected = M1_date_(
        match[1] + '-' + match[2] + '-01'
      );

      var observed = row[col.observed_at];

      if (
        !text(observed) ||
        M1_date_(observed).slice(0, 7) !== expected.slice(0, 7)
      ) {
        throw new Error(
          'observed_at không khớp tháng trong demand_id tại dòng ' +
          sheetRow
        );
      }

      var current = row[col.month];

      if (text(current)) {
        if (
          M1_date_(current).slice(0, 7) !== expected.slice(0, 7)
        ) {
          throw new Error(
            'month hiện có mâu thuẫn demand_id tại dòng ' +
            sheetRow
          );
        }

        unchanged++;
        return;
      }

      patches.push({
        index: index,
        value: expected
      });
    });

    if (!patches.length) {
      return {
        status: 'OK',
        updated: 0,
        unchanged: unchanged
      };
    }

    // Không xóa hay ghi đè công thức.
    if (formulas.some(function (row) {
      return Boolean(row[0]);
    })) {
      throw new Error(
        'Cột month đang chứa công thức. Chưa ghi dữ liệu; ' +
        'cần kiểm tra công thức trước khi khôi phục.'
      );
    }

    var props = PropertiesService.getScriptProperties();

    var revision = Number(
      props.getProperty('VA_DATA_REVISION') || '0'
    );

    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error('VA_DATA_REVISION không hợp lệ.');
    }

    // Sao lưu toàn bộ Google Sheets trước khi ghi.
    var db = VA_db_();

    var backup = DriveApp
      .getFileById(db.getId())
      .makeCopy(
        'MMT1_BACKUP_MONTH_' +
        Utilities.formatDate(
          new Date(),
          'Asia/Ho_Chi_Minh',
          'yyyyMMdd_HHmmss'
        )
      );

    var backupId = backup.getId();

    Logger.log(
      'Đã tạo bản sao lưu trước khi sửa. ID: ' + backupId
    );

    try {
      // Chỉ ghi các ô trống, tối đa 500 ô liên tiếp/lần.
      for (var start = 0; start < patches.length;) {
        var end = start + 1;

        while (
          end < patches.length &&
          end - start < 500 &&
          patches[end].index === patches[end - 1].index + 1
        ) {
          end++;
        }

        b.sheet.getRange(
          b.dataStart + patches[start].index,
          col.month + 1,
          end - start,
          1
        ).setValues(
          patches.slice(start, end).map(function (patch) {
            return [patch.value];
          })
        );

        start = end;
      }

      SpreadsheetApp.flush();

      // Đọc lại để xác minh.
      var after = monthRange.getValues();

      patches.forEach(function (patch) {
        if (
          M1_date_(after[patch.index][0]) !== patch.value
        ) {
          throw new Error(
            'Không xác minh được ngày tại dòng ' +
            (b.dataStart + patch.index)
          );
        }
      });

      props.setProperties({
        VA_DATA_REVISION: String(revision + 1),
        VA_M1_NEEDS_RECALC: '1',
        VA_HOME_NEEDS_RECALC: '1'
      }, false);

      return {
        status: 'OK',
        table: 'demand_monthly',
        dataStart: b.dataStart,
        checked: rows.length,
        updated: patches.length,
        unchanged: unchanged,
        backupId: backupId
      };

    } catch (error) {
      throw new Error(
        'Khôi phục chưa hoàn tất: ' + error.message +
        '. Bản sao lưu trước khi sửa: ' + backupId
      );
    }

  } finally {
    lock.releaseLock();
  }
}  