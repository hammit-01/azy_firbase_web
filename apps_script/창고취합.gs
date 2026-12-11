/**
 * 홀딩분 + 이고분 취합 스크립트 (a + b 병합)
 * - 홀딩분: 창고이동 스프레드시트 → 홀딩 취합용 출력 시트
 * - 이고분: 창고이동 스프레드시트 → 이고 취합용 출력 시트 (오늘자 + 내일자)
 *   (2026-12-07 변경) 이고 체크 여부와 상관없이, 전 행을 가져오되(2026-12-08부터 새벽/1616도 포함, 배차자 열로 넘김)
 *   "출고분" / "이체분" / "물건" 이 들어간 행은 버림.
 * - 원본 스프레드시트가 수정되면 onEdit 트리거로 관련 취합이 자동 재실행됨 (+10분마다 안전망 재실행)
 */

// ===== 공통 유틸 =====

var TZ = 'Asia/Seoul';
var WEEKDAYS_KO = ['월', '화', '수', '목', '금', '토', '일']; // ISO 1(월)~7(일)

function weekdayKo(date) {
    var iso = Number(Utilities.formatDate(date, TZ, 'u'));
    return WEEKDAYS_KO[iso - 1];
}

function tabNameB(date) {
    var m = Utilities.formatDate(date, TZ, 'M');
    var d = Utilities.formatDate(date, TZ, 'd');
    return m + '월' + d + '일-' + weekdayKo(date);
}

function tabNameOutput(prefix, date) {
    return prefix + '_' + Utilities.formatDate(date, TZ, 'yyyy-MM-dd');
}

// 홀딩분/이고분을 한 스프레드시트에 같이 쓰므로 탭 이름 충돌 방지용 공통 출력 대상
var COMBINED_OUTPUT_SPREADSHEET_ID = '1z7nYU9lfQT7d5boRwiU-zttwx90uVlUw2Y77Ydok6LY';

function normalize(s) {
    return (s === null || s === undefined) ? '' : s.toString().replace(/\s+/g, '').trim();
}

function isTrue(v) {
    if (typeof v === 'boolean') return v === true;
    return normalize(v).toUpperCase() === 'TRUE';
}

// 배너 행이 있을 수 있어 헤더 행을 고정하지 않고, "취소" 컬럼이 있는 행을 헤더로 자동 탐지
function findHeaderRowIndex(values) {
    var limit = Math.min(5, values.length);
    for (var r = 0; r < limit; r++) {
        var row = values[r].map(normalize);
        if (row.indexOf('취소') !== -1) return r;
    }
    return -1;
}

// ===== 홀딩분 취합 (구 a.gs) =====

var A_UNIFIED_HEADERS = ['거래처', '품목', '브랜드', '등급', 'EST', '수량', 'BL', '출고창고', '완료'];

var A_SOURCES = [
    {
        id: '1OcEoXllrRfrxSqfJTzQWB_WPLzp3xfUKMXgwhYemRyU',
        name: '창고이동',
        tabName: tabNameB,
        fields: {
            party: '매출처', item: '품목', brand: '브랜드', grade: '등급', est: 'EST',
            qty: '수량', bl: 'BL/매입처', warehouse: '출고창고', remark: '비고', cancel: '취소', holding: '홀딩', done: '처리'
        }
    }
];

function A_extractTodayRows(source, date) {
    var ss = SpreadsheetApp.openById(source.id);
    var tabName = source.tabName(date);
    var sheet = ss.getSheetByName(tabName);
    if (!sheet) {
        Logger.log('[' + source.name + '] 탭을 찾을 수 없음: ' + tabName);
        return [];
    }

    var values = sheet.getDataRange().getValues();
    var headerRowIdx = findHeaderRowIndex(values);
    if (headerRowIdx === -1) {
        Logger.log('[' + source.name + '] 헤더 행을 찾을 수 없음 (탭: ' + tabName + ')');
        return [];
    }

    var headerRow = values[headerRowIdx];
    var headerIdx = {};
    headerRow.forEach(function (h, i) {
        var n = normalize(h);
        if (n) headerIdx[n] = i;
    });

    function col(fieldKey) {
        var headerName = source.fields[fieldKey];
        if (!headerName) return -1;
        var idx = headerIdx[normalize(headerName)];
        return (idx === undefined) ? -1 : idx;
    }

    var c = {
        party: col('party'), item: col('item'), brand: col('brand'), grade: col('grade'),
        est: col('est'), qty: col('qty'), bl: col('bl'), warehouse: col('warehouse'),
        remark: col('remark'), cancel: col('cancel'), holding: col('holding'), done: col('done')
    };

    var results = [];
    for (var r = headerRowIdx + 1; r < values.length; r++) {
        var row = values[r];
        if (row.every(function (v) { return v === '' || v === null; })) continue;

        if (c.cancel >= 0 && isTrue(row[c.cancel])) continue;
        if (c.done >= 0 && isTrue(row[c.done])) continue;

        var isHolding = c.holding >= 0 && isTrue(row[c.holding]);
        if (!isHolding) continue;

        results.push([
            c.party >= 0 ? row[c.party] : '',
            c.item >= 0 ? row[c.item] : '',
            c.brand >= 0 ? row[c.brand] : '',
            c.grade >= 0 ? row[c.grade] : '',
            c.est >= 0 ? row[c.est] : '',
            c.qty >= 0 ? row[c.qty] : '',
            c.bl >= 0 ? row[c.bl] : '',
            c.warehouse >= 0 ? row[c.warehouse] : '',
            c.done >= 0 ? row[c.done] : ''
        ]);
    }
    return results;
}

function A_aggregateForDate(date) {
    var allRows = [];
    A_SOURCES.forEach(function (source) {
        allRows = allRows.concat(A_extractTodayRows(source, date));
    });

    var outSs = SpreadsheetApp.openById(COMBINED_OUTPUT_SPREADSHEET_ID);
    var tabName = tabNameOutput('홀딩', date);
    var outSheet = outSs.getSheetByName(tabName);
    if (!outSheet) {
        outSheet = outSs.insertSheet(tabName);
    }
    outSheet.clearContents();
    outSheet.getRange(1, 1, 1, A_UNIFIED_HEADERS.length).setValues([A_UNIFIED_HEADERS]);
    if (allRows.length > 0) {
        outSheet.getRange(2, 1, allRows.length, A_UNIFIED_HEADERS.length).setValues(allRows);
    }
    return allRows.length;
}

function A_aggregateToday() {
    return A_aggregateForDate(new Date());
}

function A_debugToday() {
    var date = new Date();
    A_SOURCES.forEach(function (source) {
        var ss = SpreadsheetApp.openById(source.id);
        var tabName = source.tabName(date);
        Logger.log('--- ' + source.name + ' / 탭: ' + tabName + ' ---');
        var sheet = ss.getSheetByName(tabName);
        if (!sheet) { Logger.log('탭 없음'); return; }

        var values = sheet.getDataRange().getValues();
        var headerRowIdx = findHeaderRowIndex(values);
        Logger.log('헤더 행 인덱스: ' + headerRowIdx + ', 전체 행 수: ' + values.length);
        if (headerRowIdx === -1) return;

        var headerRow = values[headerRowIdx];
        var headerIdx = {};
        headerRow.forEach(function (h, i) { var n = normalize(h); if (n) headerIdx[n] = i; });

        function col(fieldKey) {
            var headerName = source.fields[fieldKey];
            if (!headerName) return -1;
            var idx = headerIdx[normalize(headerName)];
            return (idx === undefined) ? -1 : idx;
        }
        var c = {
            party: col('party'), warehouse: col('warehouse'), remark: col('remark'),
            cancel: col('cancel'), holding: col('holding')
        };
        Logger.log('컬럼 인덱스: ' + JSON.stringify(c));

        var dataRowCount = 0;
        for (var r = headerRowIdx + 1; r < values.length; r++) {
            var row = values[r];
            if (row.every(function (v) { return v === '' || v === null; })) continue;
            dataRowCount++;
            var cancelVal = c.cancel >= 0 ? row[c.cancel] : '(no col)';
            var whVal = c.warehouse >= 0 ? row[c.warehouse] : '(no col)';
            var remarkVal = c.remark >= 0 ? row[c.remark] : '(no col)';
            var holdVal = c.holding >= 0 ? row[c.holding] : '(no col)';
            Logger.log('row ' + r + ': 취소=' + cancelVal + ', 창고=' + whVal + ', 비고=' + remarkVal + ', 홀딩=' + holdVal);
        }
        Logger.log('데이터 행 수(빈 행 제외): ' + dataRowCount);
    });
}

function A_debugCounts() {
    var date = new Date();
    A_SOURCES.forEach(function (source) {
        var ss = SpreadsheetApp.openById(source.id);
        var tabName = source.tabName(date);
        var sheet = ss.getSheetByName(tabName);
        if (!sheet) { Logger.log(source.name + ': 탭 없음(' + tabName + ')'); return; }
        var values = sheet.getDataRange().getValues();
        var headerRowIdx = findHeaderRowIndex(values);
        if (headerRowIdx === -1) { Logger.log(source.name + ': 헤더 못찾음'); return; }
        var headerRow = values[headerRowIdx];
        var headerIdx = {};
        headerRow.forEach(function (h, i) { var n = normalize(h); if (n) headerIdx[n] = i; });
        function col(fieldKey) {
            var headerName = source.fields[fieldKey];
            if (!headerName) return -1;
            var idx = headerIdx[normalize(headerName)];
            return (idx === undefined) ? -1 : idx;
        }
        var c = { warehouse: col('warehouse'), remark: col('remark'), cancel: col('cancel'), holding: col('holding') };

        var total = 0, afterCancel = 0, afterHolding = 0;
        for (var r = headerRowIdx + 1; r < values.length; r++) {
            var row = values[r];
            if (row.every(function (v) { return v === '' || v === null; })) continue;
            total++;
            if (c.cancel >= 0 && isTrue(row[c.cancel])) continue;
            afterCancel++;

            var isHolding = c.holding >= 0 && isTrue(row[c.holding]);
            if (!isHolding) continue;
            afterHolding++;
        }
        Logger.log(source.name + ' (' + tabName + ') 전체:' + total +
            ' 취소제외후:' + afterCancel +
            ' 홀딩까지:' + afterHolding);
    });
}

// ===== 이고분 취합 (구 b.gs) =====

var B_UNIFIED_HEADERS = [
    '품목',
    '브랜드',
    '등급',
    'EST',
    '수량',
    'BL',
    '출고창고',
    '이고창고',
    '수정사항',
    '처리',
    '매출처',
    '출고증',
    '취소',    // (2026-12-08) 취소 행도 넘김 — 사이트가 재고장·예약에선 빼고 발주장에만 취소 표시
    '배차자',  // (2026-12-08) 새벽/1616도 넘김 — 사이트가 곤지암→마장을 새벽마장/오후마장으로 구분
    '예약거래처', // (2026-12-09) 예약을 잡은 거래처 — 매출처와 다르거나 매출처가 비었을 때 사이트가 이 이름으로 예약을 찾음
    '실중량'     // (2026-12-11) "계근X"면 사이트가 출고증 대신 처리 체크로 출고 판정
];

// (2026-12-07) 이고분 선별 기준 — 이고 체크 대신 배차자/키워드로 거름
// (2026-12-08) 새벽/1616 제외 해제 — 배차자 열로 넘기고 사이트에서 구분. BL에 한글(수탁분 등)인 행은 사이트에서 제외
var B_EXCLUDE_DISPATCHERS = [];                       // 이 배차자 행은 제외(현재 없음)
var B_EXCLUDE_KEYWORDS = /출고분|이체분|물건/;        // 행 어느 칸에든 들어 있으면 제외

var B_SOURCES = [
    {
        id: '1OcEoXllrRfrxSqfJTzQWB_WPLzp3xfUKMXgwhYemRyU',
        name: '창고이동',
        tabName: tabNameB,
        fields: {
            item: '품목',
            brand: '브랜드',
            grade: '등급',
            est: 'EST',
            qty: '수량',
            bl: 'BL/매입처',
            warehouse: '출고창고',
            to_warehouse: '이동창고',
            remark: '수정사항',
            cancel: '취소',
            done: '처리',
            dispatcher: '배차자',
            party: '매출처',
            slip: '출고증',
            resv_party: '예약 거래처',
            weight: '실중량'
        }
    }
];

function B_buildColumnIndex(source, headerRow) {
    var headerIdx = {};

    headerRow.forEach(function (h, i) {
        var n = normalize(h);
        if (n) headerIdx[n] = i;
    });

    function col(fieldKey) {
        var headerName = source.fields[fieldKey];
        if (!headerName) return -1;
        var idx = headerIdx[normalize(headerName)];
        if (idx === undefined && fieldKey === 'resv_party') {
            // 열 제목이 "예약거래처"·"예약 매출처"·"예약처" 등으로 달라도 "예약"이 들어간 첫 열을 쓴다(2026-12-10)
            for (var h in headerIdx) {
                if (h.indexOf('예약') !== -1) return headerIdx[h];
            }
        }
        return idx === undefined ? -1 : idx;
    }

    return {
        item: col('item'),
        brand: col('brand'),
        grade: col('grade'),
        est: col('est'),
        qty: col('qty'),
        bl: col('bl'),
        warehouse: col('warehouse'),
        to_warehouse: col('to_warehouse'),
        remark: col('remark'),
        cancel: col('cancel'),
        done: col('done'),
        dispatcher: col('dispatcher'),
        party: col('party'),
        slip: col('slip'),
        resv_party: col('resv_party'),
        weight: col('weight')
    };
}

function B_extractTodayRows(source, date) {
    var ss = SpreadsheetApp.openById(source.id);
    var tabName = source.tabName(date);
    var sheet = ss.getSheetByName(tabName);

    if (!sheet) {
        Logger.log('[' + source.name + '] 탭을 찾을 수 없음: ' + tabName);
        return [];
    }

    var values = sheet.getDataRange().getValues();

    var headerRowIdx = findHeaderRowIndex(values);
    if (headerRowIdx === -1) {
        Logger.log('[' + source.name + '] 헤더 행을 찾을 수 없음');
        return [];
    }

    var c = B_buildColumnIndex(source, values[headerRowIdx]);

    // 배차자 칸을 못 찾으면 전 행이 이고로 잡혀 재고가 잘못 차감되므로 아무것도 안 가져옴
    if (c.dispatcher < 0) {
        Logger.log('[' + source.name + '] 배차자 컬럼을 찾을 수 없음 — 이고분 취합 건너뜀');
        return [];
    }

    var results = [];

    for (var r = headerRowIdx + 1; r < values.length; r++) {

        var row = values[r];

        if (row.every(function (v) {
            return v === '' || v === null;
        })) continue;

        // (2026-12-08) 처리(입고 완료) 행도 넘김 — '처리' 열로 표시돼 사이트가 재고장·예약에선 빼고 발주장 출고증만 맞춤

        // 품목 없는 행(체크박스만 있는 빈 줄 등)은 제외
        if (c.item >= 0 && !normalize(row[c.item])) continue;

        // 배차자 새벽/1616 제외
        if (B_EXCLUDE_DISPATCHERS.indexOf(normalize(row[c.dispatcher])) !== -1) continue;

        // 출고분/이체분/물건 포함 행 제외
        if (B_EXCLUDE_KEYWORDS.test(row.map(normalize).join('|'))) continue;

        results.push([
            c.item >= 0 ? row[c.item] : '',
            c.brand >= 0 ? row[c.brand] : '',
            c.grade >= 0 ? row[c.grade] : '',
            c.est >= 0 ? row[c.est] : '',
            c.qty >= 0 ? row[c.qty] : '',
            c.bl >= 0 ? row[c.bl] : '',
            c.warehouse >= 0 ? row[c.warehouse] : '',
            c.to_warehouse >= 0 ? row[c.to_warehouse] : '',
            c.remark >= 0 ? row[c.remark] : '',
            c.done >= 0 ? row[c.done] : '',
            c.party >= 0 ? row[c.party] : '',
            c.slip >= 0 ? row[c.slip] : '',
            c.cancel >= 0 && isTrue(row[c.cancel]) ? true : '',
            normalize(row[c.dispatcher]),
            c.resv_party >= 0 ? row[c.resv_party] : '',
            c.weight >= 0 ? row[c.weight] : ''
        ]);
    }

    return results;
}

function B_aggregateForDate(date) {

    var allRows = [];

    B_SOURCES.forEach(function (source) {
        allRows = allRows.concat(B_extractTodayRows(source, date));
    });

    var outSs = SpreadsheetApp.openById(COMBINED_OUTPUT_SPREADSHEET_ID);

    var tabName = tabNameOutput('이고', date);

    var outSheet = outSs.getSheetByName(tabName);

    if (!outSheet) {
        outSheet = outSs.insertSheet(tabName);
    }

    outSheet.clearContents();

    outSheet.getRange(1, 1, 1, B_UNIFIED_HEADERS.length)
        .setValues([B_UNIFIED_HEADERS]);

    if (allRows.length > 0) {
        outSheet.getRange(2, 1, allRows.length, B_UNIFIED_HEADERS.length)
            .setValues(allRows);
    }

    return allRows.length;
}

function B_aggregateToday() {
    // (2026-12-11) 금·토에는 다음 월요일 탭까지 취합(일요일은 건너뜀)
    var today = new Date();
    var count = B_aggregateForDate(today);
    var span = { 5: 3, 6: 2 }[Utilities.formatDate(today, TZ, 'u')] || 1; // u: 1=월 … 7=일
    for (var d = 1; d <= span; d++) {
        var day = new Date(today.getTime() + d * 24 * 60 * 60 * 1000);
        if (Utilities.formatDate(day, TZ, 'u') !== '7') count += B_aggregateForDate(day);
    }
    return count;
}

// ===== 공통 진입점: 트리거 / 메뉴 =====

function aggregateAllToday() {
    B_aggregateToday();
}

// 원본 시트가 수정될 때마다 자동 실행됨 (홀딩_ 탭은 자동 생성하지 않고 이고_ 탭만 재취합)
function onSourceEdit(e) {
    aggregateAllToday();
}

// 이번 주 월요일 이전 날짜의 홀딩_/이고_ 탭을 모두 삭제
function cleanupOldWeekTabs() {
    var ss = SpreadsheetApp.openById(COMBINED_OUTPUT_SPREADSHEET_ID);
    var now = new Date();
    var todayIso = Number(Utilities.formatDate(now, TZ, 'u')); // 1=월 ... 7=일
    var mondayThisWeek = new Date(now.getTime() - (todayIso - 1) * 24 * 60 * 60 * 1000);
    var mondayStr = Utilities.formatDate(mondayThisWeek, TZ, 'yyyy-MM-dd');

    var re = /^(홀딩|이고)_(\d{4}-\d{2}-\d{2})$/;
    ss.getSheets().forEach(function (sheet) {
        var m = sheet.getName().match(re);
        if (m && m[2] < mondayStr) {
            ss.deleteSheet(sheet);
        }
    });
}

// 최초 1회, 또는 트리거를 다시 걸고 싶을 때 실행
function setupTriggers() {
    ScriptApp.getProjectTriggers().forEach(function (t) {
        var fn = t.getHandlerFunction();
        if (fn === 'onSourceEdit' || fn === 'aggregateToday' || fn === 'aggregateAllToday' || fn === 'cleanupOldWeekTabs') {
            ScriptApp.deleteTrigger(t);
        }
    });

    A_SOURCES.concat(B_SOURCES).forEach(function (source) {
        ScriptApp.newTrigger('onSourceEdit')
            .forSpreadsheet(source.id)
            .onEdit()
            .create();
    });

    // 안전망: onEdit이 놓치는 경우(예: 앱시트/폼/API로 값이 들어오는 경우) 대비 10분마다 재실행
    ScriptApp.newTrigger('aggregateAllToday')
        .timeBased()
        .everyMinutes(10)
        .create();

    // 매주 월요일 새벽에 지난 주 탭 삭제
    ScriptApp.newTrigger('cleanupOldWeekTabs')
        .timeBased()
        .onWeekDay(ScriptApp.WeekDay.MONDAY)
        .atHour(1)
        .create();
}

function onOpen() {
    SpreadsheetApp.getUi().createMenu('취합')
        .addItem('홀딩분 다시 취합', 'A_aggregateToday')
        .addItem('이고분 다시 취합', 'B_aggregateToday')
        .addToUi();
}
