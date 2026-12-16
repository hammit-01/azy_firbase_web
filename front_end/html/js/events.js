import { state } from "./state.js";
import { renderTable, updateSortHeaders, renderBulkActionBar, renderChangesTab, getChangesTabRows, renderReservationsTab, renderSalesTab, renderMovesTab, renderPriceTab, renderOrderSheetTab, renderCrawlingTab, priceInsertRowHtml, PRICE_FIELDS, priceFieldClass, clientPrefix, parseUnitPrice, parseWeight, buildClientWithDetails, todayISOStr, createUpdateCard, createHoldingCard, createMoveCard, WH_DISPLAY_NAME } from "./table.js";
import { renderSelectData, dispatcherSelect, moveWarehouseSelect, employeeAutocomplete, driverAutocomplete, clientAutocomplete } from "./panel.js";
import { addSelectedItem } from "./data_eda.js";
import { holdingData, insertData, updateData, deleteItem, updateMemo } from "./crud.js";
import { getReservationsByPk, cancelReservation, useReservation, updateReservation, toggleReservationRegister, updateOutbound, cancelOutbound, reactivateOutbound, createOutbound, createOutboundManual, registerOutboundFromReservation, toggleOutboundComplete, toggleOutboundRegister, createOrderSheetRow, updateOrderSheetRow, deleteOrderSheetRow, reorderOrderSheet, createPrice, updatePrice, deletePrice, createWarehouseMove, createWarehouseMoveManual, updateWarehouseMove, createWarehouseMoveFromReservation } from "./firestoreService.js";
import { dom } from "./dom.js";
import { calculateTotal } from "./input_calculater.js";
import { undoLastAction, pushUndo } from "./crud_history.js";
import { fetchAllData } from "./firebase.js";
import { showToast, showError, showConfirm, showEditReservationModal, showRegisterOutboundModal, showNoteModal, showCancelOutboundModal, showAlertModal, showPriceExportModal, showEditPriceModal, showReservationDetailModal, showBulkEditModal, showMoveToWarehouseModal, showOutboundManualInsertModal, showMoveManualInsertModal, showInventoryInsertModal, showOrderSheetInsertModal } from "./ui.js";
import { getStoredUser, applyRoleVisibility, hasPriceEditAccess, hasWarehouseMovesAccess } from "./login.js";
import { apiLogActivity, deleteGhostInventoryRow } from "./api.js";
import { renderNotifyTab, setNotifyNavigator, openShortageForm } from "./notify.js";

// 예약현황/타창고매출현황 액션(취소/완료/변경/토글 등) 이후 공용 새로고침(2026-08-19) —
// renderSalesTab()이 renderReservationsTab()에서 분리되며(2026-08-18) 각 액션
// 핸들러가 여전히 renderReservationsTab()만 불러서, 타창고매출현황 탭에서 액션을
// 눌러도 그 탭(.sales-container)은 안 보이던 renderReservationsTab()이 자기 컨테이너
// 안 보인다고 조용히 스킵해 화면이 그대로였던 버그 수정. 두 render 함수 다 자기
// 탭 컨테이너가 안 보이면 알아서 스킵하니 항상 같이 불러도 안전하다.
async function refreshReservationViews() {
    await renderReservationsTab();
    await renderSalesTab();
}

// activity_log(2026-08-18, 예약현황/타창고매출현황 연결) — crud.js의 _logActivity와
// 같은 목적, 재고장 쪽 테이블(inventory/azy_inventory) 구분과 달리 여기는 근원 창고가
// main/azy 어느 쪽이든 예약/출고 자체는 한 테이블(holding_records류/outbound)이라
// table_name을 "reservation"/"outbound"로만 단순화한다. 로그인 안 돼 있으면(user_id
// 없음) 서버가 거절하니 호출 자체를 스킵.
function _logActivity(tableName, recordId, action, before, after, summary = "") {
    const user = getStoredUser();
    if (!user?.id) return;
    apiLogActivity({
        user_id: user.id, user_name: user.이름 || "",
        action, table_name: tableName, record_id: String(recordId),
        before: before ?? null, after: after ?? null, summary,
    });
}

// 재고장 표와 배타적으로 토글되는 탭들(업데이트/예약현황/타창고매출현황/전략단가,
// 2026-08-18) — 하나 열면 나머지는 다 닫힌다. 열릴 때만 render를 부르므로(이미
// 열려있으면 콘텐츠 그대로 두고 숨기기만 함) 매번 다시 불러오지 않는다.
const TAB_CONTAINERS = [".changes-container", ".reservations-container", ".sales-container", ".moves-container", ".price-container", ".order-sheet-container", ".crawling-container", ".manual-container", ".notify-container"];
const TAB_BUTTONS = [".changes-tab-btn", ".reservations-tab-btn", ".sales-tab-btn", ".moves-tab-btn", ".price-tab-btn", ".order-sheet-tab-btn", ".crawling-tab-btn", ".manual-tab-btn", ".notify-bell-btn"];


// 매뉴얼 탭(2026-11-27) — iframe은 처음 열 때만 src를 채워 재고장 첫 로딩을 늦추지 않음.
function renderManualTab() {
    const frame = document.querySelector(".manual-frame");
    if (frame && !frame.src) frame.src = frame.dataset.src;
}

// 팝업 방향키 이동(2026-11-27) — 예약·재고 추가·수정·이동 팝업(.popup-grid).
// ←→ 같은 상품(행)의 앞뒤 칸, ↑↓ 위아래 상품(행)의 같은 칸.
// 글자 칸은 글자 사이 커서 이동을 살리려고 커서가 맨 앞/뒤일 때만 넘어간다.
// 숫자·날짜 칸은 방향키가 값을 바꾸는 대신 칸 이동. 선택 목록(담당자·상태 등)과
// 자동완성 칸(담당자 이름 입력 등)은 ↑↓를 원래대로(목록 고르기) 둔다.
document.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const el = e.target;
    const grid = el.closest?.(".popup-grid");
    if (!grid || !el.matches("input:not([type=hidden]), select")) return;
    const fieldsOf = g => [...g.querySelectorAll("input:not([type=hidden]), select")].filter(f => f.offsetParent !== null);
    const focusField = f => { f.focus(); try { f.select?.(); } catch {} };
    const idx = fieldsOf(grid).indexOf(el);

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (el.type === "text") {
            const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
            const atEnd = el.selectionStart === el.value.length;
            if ((e.key === "ArrowLeft" && !atStart) || (e.key === "ArrowRight" && !atEnd)) return;
        }
        const next = fieldsOf(grid)[idx + (e.key === "ArrowRight" ? 1 : -1)];
        e.preventDefault();
        if (next) focusField(next);
        return;
    }
    if (el.tagName === "SELECT" || el.hasAttribute("list")) return;
    e.preventDefault();
    const scope = el.closest(".confirm-overlay") || document;
    const grids = [...scope.querySelectorAll(".popup-grid")];
    const other = grids[grids.indexOf(grid) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!other) return;
    const fields = fieldsOf(other);
    const target = fields[Math.min(idx, fields.length - 1)];
    if (target) focusField(target);
});

// 받은 알림 행 클릭(2026-11-27) → 알림 화면을 닫고 재고장에서 그 상품만 걸러 보여준 뒤,
// 해당 재고 행을 선택하고 예약 창을 바로 연다. 행을 못 찾으면(이미 빠졌거나 예전 알림)
// 조건으로 걸러 보여주기만 하고 고르는 건 사용자에게 맡긴다.
setNotifyNavigator((n) => {
    if (document.querySelector(".notify-container")?.style.display === "") {
        switchTab("notify-bell-btn", ".notify-container", renderNotifyTab);  // 열려 있으면 닫힘(토글)
    }
    const wh = document.querySelector(".show-warehouse");
    if (wh && [...wh.options].some(o => o.value === n.창고)) wh.value = n.창고;
    if (dom.searchInput) dom.searchInput.value = [n.상품명, n.브랜드, n.ESTNO].filter(Boolean).join(" ");
    state.selectedItems.clear();
    state.crudData = null;
    const item = n.itemId && state.allData.find(d => d.id === n.itemId);
    if (!item) {
        renderAll();
        showToast("재고장에서 이 상품을 걸러 보여줍니다 — 예약할 행을 골라 주세요");
        return;
    }
    addSelectedItem(state, item.id, item);
    renderAll();
    document.querySelector(".holding-btn")?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
});

// 탭별 컨테이너/렌더 함수 매핑(2026-08-25) — 새로고침해도 열려있던 탭을 그대로
// 유지하기 위해 클릭 핸들러와 restoreLastTab() 둘 다 이 표를 같이 쓴다.
const TAB_SWITCH_MAP = {
    "changes-tab-btn": [".changes-container", () => renderChangesTab()],
    "reservations-tab-btn": [".reservations-container", () => renderReservationsTab()],
    "sales-tab-btn": [".sales-container", () => renderSalesTab()],
    "moves-tab-btn": [".moves-container", () => renderMovesTab()],
    "price-tab-btn": [".price-container", () => renderPriceTab()],
    "order-sheet-tab-btn": [".order-sheet-container", () => renderOrderSheetTab()],
    "crawling-tab-btn": [".crawling-container", () => renderCrawlingTab()],
    "manual-tab-btn": [".manual-container", () => renderManualTab()],
    "notify-bell-btn": [".notify-container", () => renderNotifyTab()],
};
const ACTIVE_TAB_KEY = "azy_active_tab";

// 새로고침하면 항상 재고장으로 돌아가던 문제(2026-08-25) — 탭 전환 때마다 현재
// 탭을 localStorage에 저장해두고, 앱 시작 시 restoreLastTab()으로 되살린다.
// 데이터(subscribeData)가 아직 안 왔어도 각 render 함수가 자체적으로 API를
// 불러오므로 순서 문제 없음.
export function restoreLastTab() {
    if (URL_ROUTING) { restoreFromUrl(); return; }
    const btnClass = localStorage.getItem(ACTIVE_TAB_KEY);
    const entry = btnClass && TAB_SWITCH_MAP[btnClass];
    if (!entry) return;
    switchTab(btnClass, entry[0], entry[1]);
}

// ── 탭별 주소(2026-11-27) ─────────────────────────────────────────────
// 탭을 바꿀 때마다 /reservations 같은 주소를 브라우저 방문 기록에 남겨서 뒤로가기·
// 앞으로가기·즐겨찾기·새로고침이 탭 단위로 되게 한다. 서버(api_server.py _TAB_PATHS)가
// 이 주소들에 재고장 페이지를 돌려준다.
const URL_ROUTING = true;
const MAIN_PATH = "/warehouse";
const TAB_PATHS = {
    "reservations-tab-btn": "/reservations", "sales-tab-btn": "/sales", "moves-tab-btn": "/moves",
    "price-tab-btn": "/price", "order-sheet-tab-btn": "/orders", "crawling-tab-btn": "/crawling",
    "changes-tab-btn": "/changes", "manual-tab-btn": "/manual", "notify-bell-btn": "/notify",
};
const PATH_TO_TAB = Object.fromEntries(Object.entries(TAB_PATHS).map(([btn, path]) => [path, btn]));
let _switchingFromHistory = false;  // 뒤로가기/주소로 연 경우엔 기록을 또 쌓지 않음

const openTabBtn = () => Object.keys(TAB_SWITCH_MAP).find(btn => document.querySelector(TAB_SWITCH_MAP[btn][0])?.style.display === "");
// 권한상 숨겨진 탭(크롤링·창고이동·알림 등)은 주소로 직접 와도 열지 않는다
const tabAllowed = btn => document.querySelector(`.${btn}`)?.style.display !== "none";

// 탭 상태를 주소에 맞춘다(btn=null이면 재고장). 기록은 쌓지 않음.
function showTabForPath(btn) {
    const cur = openTabBtn() || null;
    if (btn === cur) return;
    _switchingFromHistory = true;
    try {
        if (btn) switchTab(btn, ...TAB_SWITCH_MAP[btn]);   // 다른 탭은 switchTab이 알아서 닫음
        else if (cur) switchTab(cur, ...TAB_SWITCH_MAP[cur]); // 열린 탭을 닫으면 재고장
    } finally { _switchingFromHistory = false; }
}

function restoreFromUrl() {
    const logo = document.querySelector(".logo-link");
    if (logo) logo.href = MAIN_PATH;
    let btn = PATH_TO_TAB[location.pathname] || null;
    // 옛 주소(/warehouse_main.html, /)로 들어오면 예전처럼 마지막 탭을 복원
    if (!btn && location.pathname !== MAIN_PATH) btn = localStorage.getItem(ACTIVE_TAB_KEY);
    if (btn && (!TAB_SWITCH_MAP[btn] || !tabAllowed(btn))) btn = null;
    showTabForPath(btn);
    history.replaceState({ tab: btn }, "", (btn && TAB_PATHS[btn]) || MAIN_PATH);
}

if (URL_ROUTING) {
    window.addEventListener("popstate", () => {
        const btn = PATH_TO_TAB[location.pathname] || null;
        showTabForPath(btn && tabAllowed(btn) ? btn : null);
    });
}

function pushTabUrl(btnClass, opening) {
    if (!URL_ROUTING || _switchingFromHistory) return;
    const path = (opening && TAB_PATHS[btnClass]) || MAIN_PATH;
    if (location.pathname !== path) history.pushState({ tab: opening ? btnClass : null }, "", path);
}

// 탭 전환 시 재고장 검색/필터 초기화(2026-08-19) — 재고장에서 검색하다 예약현황/
// 타창고매출현황으로 넘어가도 그 값이 그대로 남아 다른 탭 목록까지 걸러버리던
// 문제. 검색 입력창과 4개 드롭다운을 전부 비운다.
function clearSearchAndFilters() {
    if (dom.searchInput) dom.searchInput.value = "";
    [".show-warehouse", ".show-product-name", ".show-brand", ".show-state"].forEach(sel => {
        const el = document.querySelector(sel);
        if (el) el.value = "";
    });
}

// 팝업 모달(수정/예약) 일괄 처리 결과 안내(2026-08-25 버그 수정) — 이전엔 실패한
// 행이 있어도(예: 가용재고 부족) holdingData/updateData가 개별로 띄운 에러 토스트를
// 루프 끝의 무조건 "완료" 토스트가 그대로 덮어써서 실제로는 실패했는데 성공한 것처럼
// 보였다. 성공/실패 건수를 세서 실패가 하나라도 있으면 성공 토스트를 띄우지 않는다.
function reportBulkResult(label, successCount, failCount) {
    if (failCount === 0) {
        showToast(`✓ ${label} 완료 (${successCount}건)`);
    } else if (successCount > 0) {
        showError(`${label} ${successCount}건 완료, ${failCount}건 실패`);
    } else {
        showError(`${label} 실패 (${failCount}건)`);
    }
}

function switchTab(btnClass, containerSelector, render) {
    const tableContainer = document.querySelector(".table-container");
    const targetContainer = document.querySelector(containerSelector);
    if (!tableContainer || !targetContainer) return;
    const opening = targetContainer.style.display === "none";

    TAB_CONTAINERS.forEach(sel => { const el = document.querySelector(sel); if (el) el.style.display = "none"; });
    TAB_BUTTONS.forEach(sel => document.querySelector(sel)?.classList.remove("active"));
    tableContainer.style.display = opening ? "none" : "";

    // 컨테이너 표시부터 먼저 뒤집어야 applyRoleVisibility의 _currentTabName()이
    // 새 탭을 제대로 감지한다(2026-08-19 버그: 이 순서가 뒤바뀌어 있어서 탭 전환
    // 직후엔 항상 "main"으로 오판되던 문제 — 전략단가 탭 검색/필터가 안 숨던 원인).
    if (opening) {
        targetContainer.style.display = "";
        document.querySelector(`.${btnClass}`)?.classList.add("active");
        localStorage.setItem(ACTIVE_TAB_KEY, btnClass);
    } else {
        localStorage.removeItem(ACTIVE_TAB_KEY);
    }
    pushTabUrl(btnClass, opening);

    clearSearchAndFilters();
    renderTable();
    applyRoleVisibility(getStoredUser()?.권한);

    if (opening) {
        render?.();
    }
}

// rows(배열의 배열, 헤더 포함)를 CSV(엑셀 호환)로 내려받기 — 업데이트 탭/메인 테이블
// 다운로드가 공유하는 헬퍼(2026-08-06).
function downloadCsv(filenamePrefix, headers, rows) {
    const esc = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.map(esc).join(","), ...rows.map(r => r.map(esc).join(","))];
    const csv = "﻿" + lines.join("\r\n"); // BOM — 엑셀에서 한글 깨짐 방지
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const today = new Date();
    const pad = n => String(n).padStart(2, "0");
    a.href = url;
    a.download = `${filenamePrefix}_${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}

// 모바일 다운로드 — 엑셀(CSV)은 스프레드시트 앱 없이는 열어보기 불편해서 이미지로
// 대신 내려받는다(2026-08-20). 카드를 그대로 캡처하면 항목 수만큼 세로로 한없이
// 길어져서(재고장 전체면 4~5만px) 대신 CSV랑 똑같은 표 형태(헤더+행)를 화면 밖에
// 그려서 그걸 캡처 — 데이터 형식은 엑셀과 동일하게, 파일 형식만 이미지로.
function dataTableHtml(headers, rows) {
    const esc = v => String(v ?? "");
    // color 명시 필수 — 페이지 전역 CSS의 "thead { color: #fff }"(재고장 표 헤더용)가
    // 상속돼서 배경(#f1f5f9)과 겹쳐 글자가 안 보였음(2026-08-20 버그 리포트).
    const th = headers.map(h => `<th style="border:1px solid #cbd5e1;padding:5px 10px;background:#f1f5f9;color:#1e293b;white-space:nowrap;">${esc(h)}</th>`).join("");
    const trs = rows.map(r => `<tr>${r.map(c => `<td style="border:1px solid #cbd5e1;padding:5px 10px;white-space:nowrap;">${esc(c)}</td>`).join("")}</tr>`).join("");
    // width:max-content — 안 그러면 nowrap 셀 합이 화면 폭보다 넓을 때 table이
    // 뷰포트 폭으로 눌려 잘린 채로 캡처된다(2026-08-20 실측: offsetWidth가
    // scrollWidth보다 작게 나옴). max-content로 내용에 맞는 실제 폭을 갖게 함.
    return `<table style="border-collapse:collapse;font-family:sans-serif;font-size:13px;background:#fff;color:#1e293b;width:max-content;"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
}

async function downloadTableAsImage(filenamePrefix, headers, rows) {
    if (typeof html2canvas !== "function") {
        showError("이미지 다운로드를 사용할 수 없습니다.");
        return;
    }
    // 행이 많으면(특히 필터 안 건 재고장 전체) 캡처에 몇 초 걸려서 아무 반응
    // 없어 보일 수 있어 안내(2026-08-20).
    showToast("이미지 생성 중...", "info");
    const wrap = document.createElement("div");
    // 화면 밖(예: left:-99999px)에 두면 html2canvas가 캡처 영역 크기를 잘못
    // 계산해 세로 몇백px짜리가 가로 10만px로 찍히는 버그가 있어서(2026-08-20
    // 실측), 대신 맨 위에 실제로 잠깐 덮어씌워서 캡처 — 클릭이라는 명시적
    // 동작 직후라 아주 잠깐 화면이 하얗게 덮이는 건 자연스럽다.
    wrap.style.cssText = "position:fixed; inset:0; z-index:99999; background:#fff; overflow:auto;";
    wrap.innerHTML = dataTableHtml(headers, rows);
    document.body.appendChild(wrap);
    try {
        const canvas = await html2canvas(wrap.firstElementChild, { backgroundColor: "#ffffff", scale: 2 });
        const today = new Date();
        const pad = n => String(n).padStart(2, "0");
        const filename = `${filenamePrefix}_${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.png`;
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        const file = new File([blob], filename, { type: "image/png" });

        // 아이폰 사파리는 <a download>가 사진첩 저장으로 안 이어지고 그냥 새 탭에서
        // 열리기만 해서(2026-08-20 버그 리포트) 파일 공유가 되면 네이티브 공유
        // 시트(사진에 저장 포함)를 띄우고, 안 되는 환경(대부분 데스크톱)에서만
        // 기존 다운로드 링크로 폴백한다.
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            try {
                await navigator.share({ files: [file], title: filenamePrefix });
                showToast("✓ 이미지 공유됨");
                return;
            } catch (err) {
                if (err.name === "AbortError") return; // 사용자가 공유 시트에서 취소
                // 그 외 실패면 아래 다운로드 링크로 폴백
            }
        }

        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        showToast("✓ 이미지 다운로드 완료");
    } finally {
        wrap.remove();
    }
}

// CSV/이미지 중 화면 폭에 맞게 골라 내려받기 — downloadCsv를 부르던 자리를 전부 이걸로 교체.
async function exportTable(filenamePrefix, headers, rows) {
    if (window.innerWidth <= 768) await downloadTableAsImage(filenamePrefix, headers, rows);
    else downloadCsv(filenamePrefix, headers, rows);
}

// =========================
// 발주장 탭 — 구글시트 스타일 편집(2026-09-09 사용자 요청).
// orderSheetRowHtml(table.js)의 편집 가능 칸 순서와 반드시 일치해야 함(Tab/
// 화살표 이동, 붙여넣기 열 계산 전부 이 배열 기준). 체크박스 칸(출고/계근/
// 상치/전표/배송취소)은 이 목록 대상이 아니다.
// =========================
const ORDER_SHEET_EDITABLE_FIELDS = ["순서", "비고", "상품명", "브랜드", "등급", "ESTNO", "수량", "BL", "창고", "거래처", "메모"];  // 배송·단가 열 제거, 구분↔거래처 위치 교환(2026-12-08)

// Tab으로 이동하는 동안은 서버에 저장하지 않고 이 버퍼에만 쌓아뒀다가, Enter나
// 다른 칸/행으로 완전히 벗어날 때(그 칸의 blur) 한 번에 저장한다(사용자 요청 —
// "tab으로 이동할때 저장하지 않고 엔터 눌러야 저장되게"). 버퍼는 항상 한 행
// 것만 들고 있음 — Tab이 행을 넘어가지 않기 때문에 안전.
let orderSheetPendingEdits = null; // { id, fields }
// 저장 중(flush)에는 새 편집을 시작하지 못하게 막아서, 리렌더로 옛 DOM이
// 통째로 바뀌는 동안 다른 칸을 건드리다 생기는 경쟁 상태를 피한다.
let orderSheetFlushing = false;
// 클릭으로 선택된(꼭 편집 중은 아닌) 칸 — 화살표 이동/Ctrl+D/Ctrl+C·V/채우기
// 핸들이 전부 이 값을 기준으로 동작한다.
let orderSheetSelectedCell = null; // { id, field }
// 채우기 핸들을 마우스로 끄는 중일 때만 값이 들어있다.
let orderSheetFillDrag = null; // { id, field, type, value }

function stageOrderSheetEdit(id, field, type, value) {
    if (!orderSheetPendingEdits || orderSheetPendingEdits.id !== id) {
        orderSheetPendingEdits = { id, fields: {} };
    }
    orderSheetPendingEdits.fields[field] = type === "number" ? (value === "" ? null : Number(value)) : value;
}

async function flushOrderSheetEdits() {
    if (!orderSheetPendingEdits || Object.keys(orderSheetPendingEdits.fields).length === 0) {
        orderSheetPendingEdits = null;
        return;
    }
    const { id, fields } = orderSheetPendingEdits;
    orderSheetPendingEdits = null;
    orderSheetFlushing = true;
    try {
        await updateOrderSheetRow(id, fields);
        showToast("✓ 저장됨");
    } catch (err) {
        showError(err.message || "저장에 실패했습니다.");
    } finally {
        orderSheetFlushing = false;
    }
    await renderOrderSheetTab();
    reapplyOrderSheetSelection();
}

function clearOrderSheetSelectionUI() {
    document.querySelectorAll(".order-sheet-cell-selected").forEach(el => {
        el.classList.remove("order-sheet-cell-selected");
        el.querySelector(".order-sheet-fill-handle")?.remove();
    });
}

function selectOrderSheetCell(cell) {
    if (!cell) return;
    clearOrderSheetSelectionUI();
    orderSheetSelectedCell = { id: cell.dataset.id, field: cell.dataset.field };
    cell.classList.add("order-sheet-cell-selected");
    const handle = document.createElement("span");
    handle.className = "order-sheet-fill-handle";
    cell.appendChild(handle);
    cell.focus();
}

// 리렌더(저장/채우기/붙여넣기 뒤)로 DOM이 통째로 바뀐 뒤에도 선택 표시가
// 남아있게 다시 찾아서 적용.
function reapplyOrderSheetSelection() {
    if (!orderSheetSelectedCell) return;
    const cell = document.querySelector(
        `.order-sheet-editable-cell[data-id="${orderSheetSelectedCell.id}"][data-field="${orderSheetSelectedCell.field}"]`
    );
    if (cell) selectOrderSheetCell(cell);
    else orderSheetSelectedCell = null;
}

function focusOrderSheetCell(id, field) {
    const cell = document.querySelector(`.order-sheet-editable-cell[data-id="${id}"][data-field="${field}"]`);
    if (cell) startOrderSheetCellEdit(cell);
}

// 발주장 탭 셀 편집 시작 — 더블클릭과 Tab 이동 둘 다에서 재사용. Tab은
// 로컬로만 값을 갱신하고 다음 칸으로 넘어가며(서버 호출 없음), Enter/Escape/
// 다른 곳으로 벗어남(blur)에서만 그 행의 보류 중인 수정사항을 한 번에 저장.
function startOrderSheetCellEdit(cell) {
    if (!cell || cell.querySelector("input") || orderSheetFlushing) return;
    clearOrderSheetSelectionUI();
    const id = cell.dataset.id;
    const field = cell.dataset.field;
    const type = cell.dataset.type || "text";
    const original = cell.dataset.value || "";
    let settled = false;

    const readValue = () => cell.querySelector("input")?.value.trim() ?? original;
    const exitToDisplay = (value) => { cell.dataset.value = value; cell.textContent = value; };

    const moveTab = (moveToField) => {
        if (settled) return;
        settled = true;
        const value = readValue();
        if (value !== original) stageOrderSheetEdit(id, field, type, value);
        exitToDisplay(value !== original ? value : original);
        if (moveToField) focusOrderSheetCell(id, moveToField);
    };

    const commit = async () => {
        if (settled) return;
        settled = true;
        const value = readValue();
        if (value !== original) stageOrderSheetEdit(id, field, type, value);
        exitToDisplay(value !== original ? value : original);
        await flushOrderSheetEdits();
    };

    const cancel = () => {
        if (settled) return;
        settled = true;
        exitToDisplay(original);
    };

    cell.innerHTML = type === "autocomplete-driver" ? driverAutocomplete("order-sheet-cell-input", "", original)
        : type === "autocomplete-client" ? clientAutocomplete("order-sheet-cell-input", "", original)
        : `<input type="${type}" ${type === "number" ? "step=\"0.01\"" : ""} class="order-sheet-cell-input" value="${original.replace(/"/g, "&quot;")}">`;
    const input = cell.querySelector("input");
    input.focus();
    input.select();
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (ke) => {
        if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
        if (ke.key === "Escape") { ke.preventDefault(); cancel(); }
        if (ke.key === "Tab") {
            ke.preventDefault();
            const idx = ORDER_SHEET_EDITABLE_FIELDS.indexOf(field);
            moveTab(ORDER_SHEET_EDITABLE_FIELDS[idx + (ke.shiftKey ? -1 : 1)]);
        }
    });
}

// 화살표 키로 선택 칸 이동(편집 중이 아닐 때만) — 체크박스 칸은 이 목록에
// 없어서 자연히 건너뛴다.
function moveOrderSheetSelection(cell, dCol, dRow) {
    const tr = cell.closest("tr");
    if (!tr) return;
    let target = null;
    if (dRow !== 0) {
        const targetTr = dRow > 0 ? tr.nextElementSibling : tr.previousElementSibling;
        target = targetTr?.querySelector(`.order-sheet-editable-cell[data-field="${cell.dataset.field}"]`);
    } else {
        const idx = ORDER_SHEET_EDITABLE_FIELDS.indexOf(cell.dataset.field);
        const nextField = ORDER_SHEET_EDITABLE_FIELDS[idx + dCol];
        if (nextField) target = tr.querySelector(`.order-sheet-editable-cell[data-field="${nextField}"]`);
    }
    if (target) selectOrderSheetCell(target);
}

// Ctrl+D — 선택된 칸에 바로 위 행의 같은 칸 값을 채운다.
async function applyOrderSheetFillDown(cell) {
    const prevTr = cell.closest("tr")?.previousElementSibling;
    if (!prevTr) { showError("위쪽에 채울 행이 없습니다."); return; }
    const field = cell.dataset.field;
    const prevCell = prevTr.querySelector(`.order-sheet-editable-cell[data-field="${field}"]`);
    if (!prevCell) return;
    const value = prevCell.dataset.value || "";
    try {
        await updateOrderSheetRow(cell.dataset.id, { [field]: cell.dataset.type === "number" ? (value === "" ? null : Number(value)) : value });
        showToast("✓ 채워짐");
    } catch (err) {
        showError(err.message || "채우기에 실패했습니다.");
        return;
    }
    await renderOrderSheetTab();
    reapplyOrderSheetSelection();
}

// 진짜 엑셀에서 여러 칸을 복사해 그대로 붙여넣으면 탭(열)/줄바꿈(행) 기준으로
// 파싱해서 채운다(2026-09-09 사용자 요청). 기존 행보다 아래로 넘치는 만큼은
// 새 행을 자동 추가(맨 뒤에 붙음 — 중간 삽입까지는 지원하지 않음).
async function applyOrderSheetPaste(startCell, text) {
    const lines = text.replace(/\r/g, "").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    const grid = lines.map(line => line.split("\t"));

    const tbody = document.querySelector(".order-sheet-tbody");
    if (!tbody) return;
    const rowEls = [...tbody.querySelectorAll("tr")];
    const startRowIdx = rowEls.findIndex(tr => tr.dataset.reservationId === startCell.dataset.id);
    const startFieldIdx = ORDER_SHEET_EDITABLE_FIELDS.indexOf(startCell.dataset.field);
    if (startRowIdx === -1 || startFieldIdx === -1) return;

    const existingUpdates = new Map();
    const newRowsFields = [];
    grid.forEach((cols, r) => {
        const targetRowIdx = startRowIdx + r;
        cols.forEach((val, c) => {
            const targetFieldIdx = startFieldIdx + c;
            if (targetFieldIdx >= ORDER_SHEET_EDITABLE_FIELDS.length) return;
            const field = ORDER_SHEET_EDITABLE_FIELDS[targetFieldIdx];
            if (targetRowIdx < rowEls.length) {
                const id = rowEls[targetRowIdx].dataset.reservationId;
                if (!existingUpdates.has(id)) existingUpdates.set(id, {});
                existingUpdates.get(id)[field] = val;
            } else {
                const newIdx = targetRowIdx - rowEls.length;
                if (!newRowsFields[newIdx]) newRowsFields[newIdx] = {};
                newRowsFields[newIdx][field] = val;
            }
        });
    });

    try {
        for (const [id, fields] of existingUpdates) await updateOrderSheetRow(id, fields);
        // 선택한 출고일 화면에서 추가한 행은 그 날짜로(2026-12-08)
        for (const fields of newRowsFields) if (fields) await createOrderSheetRow({ 출고일: state.orderSheetDateFilter, ...fields });
        showToast("✓ 붙여넣기 완료");
    } catch (err) {
        showError(err.message || "붙여넣기에 실패했습니다.");
    }
    await renderOrderSheetTab();
    reapplyOrderSheetSelection();
}

export function bindEvents() {
    // "중량 포함" 체크 상태를 새로고침 후에도 유지(2026-12-03). 저장 실패해도 기능엔 영향 없음.
    const copyWeightChk = document.getElementById("copyWeightChk");
    if (copyWeightChk) {
        try { copyWeightChk.checked = localStorage.getItem("copyWeight") === "1"; } catch {}
        copyWeightChk.addEventListener("change", () => {
            try { localStorage.setItem("copyWeight", copyWeightChk.checked ? "1" : "0"); } catch {}
        });
    }

    // 날짜 입력창(<input type="date">)은 기본적으로 달력 아이콘을 눌러야만 날짜
    // 선택기가 열려서 불편함 — 박스 어디를 클릭해도 열리게 함(2026-08-13).
    // showPicker() 미지원 브라우저에서는 그냥 원래대로 아이콘 클릭만 동작(자동 무시).
    document.addEventListener("click", (e) => {
        if (e.target.matches('input[type="date"]') && typeof e.target.showPicker === "function") {
            e.target.showPicker();
        }
    });

    // 상단 "재고장" 로고 클릭 시 탭 복원(azy_active_tab) 무시하고 항상 메인 탭으로
    // 이동 — 새로고침은 계속 마지막 탭을 복원해야 하므로 로고 클릭에서만 지움(2026-08-18).
    document.querySelector(".logo-link")?.addEventListener("click", () => {
        localStorage.removeItem("azy_active_tab");
    });


    // sales.html "추가" 입력행 — 재고장(메인 표) 행 하나를 통째로 복사해서
    // 붙여넣으면 탭으로 구분된 여러 값이 한 번에 들어오는데, 클릭한 칸 하나에만
    // 박히지 않고 재고장 열 순서에 맞춰 각 칸에 자동으로 나눠 들어가게 함
    // (2026-08-14). 재고장 열 순서(선택 제외): 상품명,브랜드,등급,ESTNO,BL,창고,
    // 재고,예약,가용,유통기한,평균,비고 — outbound엔 없는 열(예약/가용/유통기한/
    // 평균/비고)은 그냥 건너뛴다. 붙여넣은 칸이 이 열 목록 중 어디인지로 시작
    // 위치를 찾아서, 그 뒤로 순서대로 채운다.
    const INVENTORY_COL_ORDER = ["상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "재고", "예약", "가용", "유통기한", "평균", "비고"];
    const OUTBOUND_FIELD_BY_INVENTORY_COL = {
        "상품명": "ob-in-name", "브랜드": "ob-in-brand", "등급": "ob-in-grade",
        "ESTNO": "ob-in-estno", "BL": "ob-in-bl", "창고": "ob-in-wh", "재고": "ob-in-qty",
    };
    document.addEventListener("paste", (e) => {
        const target = e.target;
        const row = target.closest?.(".outbound-insert-row");
        if (!row || !target.matches("input")) return;
        const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
        const values = text.split(/\r\n|\n/)[0].split("\t");
        if (values.length < 2) return; // 값이 하나면 기본 붙여넣기 그대로 둠

        const startCol = INVENTORY_COL_ORDER.findIndex(
            col => OUTBOUND_FIELD_BY_INVENTORY_COL[col] && target.classList.contains(OUTBOUND_FIELD_BY_INVENTORY_COL[col])
        );
        if (startCol === -1) return; // 매핑 안 되는 칸(거래처명/단가/중량/담당자/출고일)은 기본 동작

        e.preventDefault();
        values.forEach((val, i) => {
            const col = INVENTORY_COL_ORDER[startCol + i];
            const fieldClass = col && OUTBOUND_FIELD_BY_INVENTORY_COL[col];
            if (!fieldClass) return; // 매핑 없는 열(예약/가용/유통기한/평균/비고)은 건너뜀
            const input = row.querySelector(`.${fieldClass}`);
            if (input) input.value = val.trim();
        });
    });

    // 화면 맨 위(고정 헤더) 빈 공간 클릭 시 테이블 스크롤 맨 위로 — 버튼/입력 등
    // 실제 컨트롤을 클릭한 경우는 그쪽 핸들러가 처리하니 헤더 배경 자체를 클릭했을 때만 동작
    const stickyHeader = document.querySelector(".sticky-header");
    const tableContainer = document.querySelector(".table-container");
    if (stickyHeader && tableContainer) {
        stickyHeader.addEventListener("click", (e) => {
            if (e.target !== stickyHeader) return;
            tableContainer.scrollTo({ top: 0, behavior: "smooth" });
        });
    }

    // 상단 고정 영역(툴바+패널) 숨기기/보이기 토글 — 화면이 좁을 때 표 영역을
    // 더 넓게 쓰고 싶을 때용. 선택 상태는 새로고침해도 유지되게 저장.
    const STICKY_HEADER_HIDDEN_KEY = "sticky_header_hidden";
    const toggleStickyHeaderBtn = document.getElementById("toggle-sticky-header-btn");
    if (stickyHeader && toggleStickyHeaderBtn) {
        const applyHidden = (hidden) => {
            stickyHeader.classList.toggle("is-hidden", hidden);
            toggleStickyHeaderBtn.classList.toggle("is-collapsed", hidden);
            toggleStickyHeaderBtn.title = hidden ? "상단 고정 영역 보이기" : "상단 고정 영역 숨기기";
        };
        applyHidden(localStorage.getItem(STICKY_HEADER_HIDDEN_KEY) === "1");
        toggleStickyHeaderBtn.addEventListener("click", () => {
            const hidden = !stickyHeader.classList.contains("is-hidden");
            applyHidden(hidden);
            localStorage.setItem(STICKY_HEADER_HIDDEN_KEY, hidden ? "1" : "0");
        });
    }

    // PC 툴바 개편(검색창/액션버튼을 table-container로 이동)이 모바일 grid CSS
    // (.toolbar 하나로 flatten하는 방식)와 구조가 안 맞아서, 모바일에서는 이 요소들을
    // JS로 예전처럼 sticky 툴바 안에 되돌려 넣는다 — PC는 새 레이아웃, 모바일은
    // 기존 그대로 유지(2026-09-10 요청). 뷰포트가 바뀔 때마다(리사이즈, PC 강제보기
    // 토글) 다시 계산해야 해서 함수로 분리.
    // table_size는 이미 sticky 툴바 안에 고정 배치돼 있어서(2026-09-14 개편) 더 이상
    // 이 함수가 손댈 필요 없음 — toolbar-right/toolbar-row-actions는 모바일에서
    // position:fixed(바텀시트/하단 액션바)라 실제 DOM 부모는 안 중요하지만, 데스크톱
    // 복귀 시 원래 자리로 되돌리기 위해 계속 옮겨둔다. 검색창(#searchInput)만 예외 —
    // 모바일에서는 시트 밖 sticky 헤더에 얇게 남겨두는 표준 패턴이라 별도로 옮긴다.
    // toolbar-left/toolbar-right가 .toolbar-top(사용자가 직접 추가한 래퍼)의
    // 자식으로 한 단계 더 들어가면서 예전 ".table-container > .toolbar-left"
    // 셀렉터가 아예 안 맞아 이 함수 전체가 조용히 아무것도 안 하고 있었음
    // (2026-09-14 실측 발견 — 모바일 하단 액션바/검색창/필터가 전부 사라진
    // 것처럼 보이던 원인). 컨테이너 구조에 덜 취약하게 각 요소의 "원래 자리"를
    // (부모 + 다음 형제) 쌍으로 직접 기억해뒀다가 그대로 복원하는 방식으로 교체.
    const responsiveMQ        = window.matchMedia("(max-width: 768px)");
    const toolbarTopEl        = document.querySelector(".toolbar-top");
    const toolbarLeftEl       = toolbarTopEl?.querySelector(".toolbar-left") || null;
    const toolbarRightEl      = toolbarTopEl?.querySelector(".toolbar-right") || null;
    const toolbarRowActionsEl = document.querySelector(".toolbar-row-actions");
    const rowActionsHomeEl    = toolbarRowActionsEl?.parentElement || null;
    const rowActionsNextEl    = toolbarRowActionsEl?.nextElementSibling || null;
    const searchInputEl       = document.getElementById("searchInput");
    const searchRowEl         = searchInputEl?.closest(".toolbar-row") || null; // 검색창의 원래(데스크톱) 자리
    const searchNextEl        = searchInputEl?.nextElementSibling || null;
    const stickyToolbarEl     = document.querySelector(".sticky-header .toolbar");
    const mainDownloadBtnEl   = document.querySelector(".main-download-btn"); // 모바일에서 하단 액션바로 합류(2026-09-14)
    const mainDownloadNextEl  = mainDownloadBtnEl?.nextElementSibling || null; // 데스크톱 원래 자리(순서 중요 — .toolbar가 flex-column)

    function applyResponsiveToolbarLayout() {
        if (!toolbarLeftEl || !toolbarRightEl || !toolbarRowActionsEl || !stickyToolbarEl) return;
        // PC 버전 강제 시엔 폭 판정과 무관하게 데스크톱 배치(2026-12-04) — 휴대폰에서 viewport를
        // 1280으로 바꾼 직후엔 아직 모바일 폭으로 판정돼 검색창이 메뉴 바로 끌려가 있었음.
        if (responsiveMQ.matches && !document.body.classList.contains("force-desktop-view")) {
            stickyToolbarEl.appendChild(toolbarRowActionsEl);
            stickyToolbarEl.appendChild(toolbarRightEl);
            if (searchInputEl) stickyToolbarEl.appendChild(searchInputEl);
            if (mainDownloadBtnEl) toolbarRowActionsEl.appendChild(mainDownloadBtnEl);
        } else {
            if (searchInputEl && searchRowEl) searchRowEl.insertBefore(searchInputEl, searchNextEl);
            if (rowActionsHomeEl) rowActionsHomeEl.insertBefore(toolbarRowActionsEl, rowActionsNextEl);
            toolbarLeftEl.parentElement.appendChild(toolbarRightEl); // .toolbar-top엔 이 둘뿐이라 append만 해도 순서 복원됨
            if (mainDownloadBtnEl) stickyToolbarEl.insertBefore(mainDownloadBtnEl, mainDownloadNextEl);
        }
    }
    applyResponsiveToolbarLayout();
    responsiveMQ.addEventListener("change", applyResponsiveToolbarLayout);

    // 모바일 필터 바텀시트 — 열기/닫기/배경 클릭 닫기 + 활성 필터 개수 배지(2026-09-14).
    const filterToggleBtn = document.getElementById("mobile-filter-toggle");
    const filterCloseBtn  = document.getElementById("mobile-filter-close");
    const filterBackdrop  = document.getElementById("mobile-filter-backdrop");
    const filterBadge     = document.querySelector(".mobile-filter-badge");
    const FILTER_SELECT_SELECTORS = [".show-product-name", ".show-brand", ".show-warehouse", ".show-state"];

    function openFilterSheet() {
        toolbarRightEl?.classList.add("open");
        filterBackdrop?.classList.add("open");
    }
    function closeFilterSheet() {
        toolbarRightEl?.classList.remove("open");
        filterBackdrop?.classList.remove("open");
    }
    function updateFilterBadge() {
        if (!filterBadge) return;
        const activeCount = FILTER_SELECT_SELECTORS.filter(sel => document.querySelector(sel)?.value).length;
        filterBadge.textContent = String(activeCount);
        filterBadge.style.display = activeCount ? "" : "none";
    }
    filterToggleBtn?.addEventListener("click", openFilterSheet);
    filterCloseBtn?.addEventListener("click", closeFilterSheet);
    filterBackdrop?.addEventListener("click", closeFilterSheet);
    updateFilterBadge();

    // 모바일에서 "PC" 버튼으로 데스크톱 화면 강제 보기 — 뷰포트 메타를 넓게 바꿔서
    // 모바일 미디어쿼리 자체가 안 걸리게 만드는 방식(실제 "데스크톱 사이트 요청"과 동일 원리).
    // 선택 상태는 새로고침해도 유지되게 저장.
    const FORCE_DESKTOP_KEY = "force_desktop_view";
    const DESKTOP_VIEWPORT = "width=1280";
    const MOBILE_VIEWPORT = "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no";
    const toggleDesktopViewBtn = document.getElementById("toggle-desktop-view-btn");
    const viewportMeta = document.querySelector('meta[name="viewport"]');

    // 다운로드 버튼 라벨 — 모바일(<=768px)에서는 실제로 이미지를 받으니(아래
    // main-download-btn 핸들러와 같은 기준) 라벨도 "이미지 다운로드"로(2026-08-20).
    const updateDownloadBtnLabel = () => {
        const btn = document.querySelector(".main-download-btn");
        if (btn) btn.textContent = window.innerWidth <= 768 ? "이미지 다운로드" : "엑셀 다운로드";
    };
    updateDownloadBtnLabel();
    window.addEventListener("resize", updateDownloadBtnLabel);

    if (toggleDesktopViewBtn && viewportMeta) {
        const applyForceDesktop = (forced) => {
            document.body.classList.toggle("force-desktop-view", forced);
            viewportMeta.setAttribute("content", forced ? DESKTOP_VIEWPORT : MOBILE_VIEWPORT);
            toggleDesktopViewBtn.textContent = forced ? "모바일" : "PC";
            toggleDesktopViewBtn.title = forced ? "모바일 화면으로 보기" : "PC 화면으로 보기";
            updateDownloadBtnLabel();
            applyResponsiveToolbarLayout();
        };
        applyForceDesktop(localStorage.getItem(FORCE_DESKTOP_KEY) === "1");
        toggleDesktopViewBtn.addEventListener("click", () => {
            const forced = !document.body.classList.contains("force-desktop-view");
            applyForceDesktop(forced);
            localStorage.setItem(FORCE_DESKTOP_KEY, forced ? "1" : "0");
        });
    }

    // 마우스오버 예약/출고 미리보기 카드는 제거(2026-08-20) — 예약 열 배지를
    // 눌러서 보는 팝업(showReservationDetailModal)으로 대체.
    const tableEl = document.querySelector(".table-wrap table");
    if (tableEl) {
        // 추가/수정/홀딩 입력행이 뜨거나 사라질 때마다 우하단 전체 처리 바 갱신
        new MutationObserver(renderBulkActionBar).observe(tableEl, { childList: true, subtree: true });
    }

    // 드래그 감지 (드래그 중 행 체크 방지)
    let _dragStartX = 0, _dragStartY = 0, _isDragging = false;
    document.addEventListener("mousedown", (e) => {
        _dragStartX = e.clientX;
        _dragStartY = e.clientY;
        _isDragging = false;
    });
    document.addEventListener("mousemove", (e) => {
        if (Math.abs(e.clientX - _dragStartX) > 5 || Math.abs(e.clientY - _dragStartY) > 5) {
            _isDragging = true;
        }
    });

    ["상품명", "브랜드", "등급", "ESTNO", "재고", "예약수량", "가용재고", "BL", "창고", "유통기한", "평중", "메모"].forEach(key => {
        document.querySelector(`th[data-key="${key}"]`)?.addEventListener("click", () => {
            const idx = state.sortColumns.findIndex(s => s.key === key);
            if (idx === -1) {
                state.sortColumns.push({ key, dir: 1 });       // 없으면 추가(오름차)
            } else if (state.sortColumns[idx].dir === 1) {
                state.sortColumns[idx].dir = 2;                 // 오름차 → 내림차
            } else {
                state.sortColumns.splice(idx, 1);               // 내림차 → 제거
            }
            renderTable();
        });
    });

    // 검색/필터 툴바는 재고장 표 + 예약현황 + 타창고매출현황 탭이 다 같이 쓴다
    // (2026-08-18, sales.html이 탭으로 통합되며 페이지 구분 불필요 — 각 render
    // 함수가 자기 탭 컨테이너가 안 보이면 알아서 스킵).
    const refreshFilteredViews = () => {
        renderTable();
        refreshReservationViews();
    };

    let searchTimer = null;
    dom.searchInput?.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(refreshFilteredViews, 200);
    });

    let filterTimer = null;
    ["show-warehouse", "show-product-name", "show-brand", "show-state"].forEach(cls => {
        document.querySelector(`.${cls}`)?.addEventListener("change", () => {
            clearTimeout(filterTimer);
            filterTimer = setTimeout(refreshFilteredViews, 100);
            updateFilterBadge();
        });
    });

    document.addEventListener("change", (e) => {
        if (e.target.classList.contains("row-check")) handleChange(e);
        // 창고이동 등록 팝업 — 배차자="새벽"은 무조건 다음날 이동이라 이동일자
        // 선택란을 숨기고, 그 외엔 보여준다(2026-09-04 사용자 지정, 기본값 내일).
        if (e.target.classList.contains("move-dispatcher")) {
            const dateField = e.target.closest(".bulk-edit-card")?.querySelector(".move-date-field");
            if (dateField) dateField.style.display = e.target.value === "새벽" ? "none" : "";
        }
        if (e.target.classList.contains("outbound-register-check")) {
            const id = e.target.dataset.id;
            const checkbox = e.target;
            const isPreview = checkbox.dataset.preview === "1";
            checkbox.disabled = true;
            // 체크한 사람 이름을 같이 보내서 서버가 수정자 컬럼에 기록(2026-08-25) —
            // 행 색을 "지금 보는 사람"이 아니라 "실제로 체크한 사람" 기준으로
            // 모두에게 동일하게 보여주기 위함. 익일 이후 출고 예정(미리보기) 행은
            // 아직 outbound가 아니라 원본 예약에 저장(2026-08-26).
            const toggleFn = isPreview ? toggleReservationRegister : toggleOutboundRegister;
            const undoType = isPreview ? "reservation-toggle-register" : "outbound-toggle-register";
            toggleFn(id, getStoredUser()?.이름 || "")
                .then(() => {
                    pushUndo({ type: undoType, id });
                    _logActivity(isPreview ? "reservation" : "outbound", id, "등록완료토글", null, null, "등록완료 체크 토글");
                    refreshReservationViews();
                })
                .catch((err) => {
                    checkbox.checked = !checkbox.checked;
                    checkbox.disabled = false;
                    showError(err.message || "처리에 실패했습니다.");
                });
        }
        // 발주장 체크박스 — 출고/계근/상치/전표/취소(2026-08-26, 2026-09-08
        // sales 테이블로 이전하며 담당자/부서 게이팅 제거, 항상 노출). 실제
        // 출고/재고 로직과 무관한 서류상 표시라 move-select-check 등과 동일하게
        // 체크된 그대로 값을 저장(토글 왕복 없이)하고 activity_log는 안 남긴다.
        if (e.target.classList.contains("order-sheet-checkbox")) {
            const id = e.target.dataset.id;
            const field = e.target.dataset.field;
            const checkbox = e.target;
            checkbox.disabled = true;
            updateOrderSheetRow(id, { [field]: checkbox.checked ? 1 : 0 })
                .then(() => { renderOrderSheetTab(); })
                .catch((err) => {
                    checkbox.checked = !checkbox.checked;
                    showError(err.message || "처리에 실패했습니다.");
                })
                .finally(() => { checkbox.disabled = false; });
        }
        // 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — 재고/처리/취소 체크박스는
        // outbound-register-check와 동일한 낙관적 토글 패턴(실패 시 체크 되돌림).
        // 재고 체크는 사용자 확인상 순수 표시용(2026-09-04)이라 재렌더 시 다른 행
        // 색깔에 영향 없음 — 그냥 체크 상태만 저장.
        if (e.target.classList.contains("move-select-check") || e.target.classList.contains("move-processed-check") || e.target.classList.contains("move-cancel-check")) {
            if (!hasWarehouseMovesAccess()) return;
            const id = e.target.dataset.id;
            const field = e.target.classList.contains("move-select-check") ? "재고"
                : e.target.classList.contains("move-processed-check") ? "처리" : "취소";
            const checkbox = e.target;
            checkbox.disabled = true;
            updateWarehouseMove(id, { [field]: checkbox.checked ? 1 : 0 })
                .then(() => { renderMovesTab(); })
                .catch((err) => {
                    checkbox.checked = !checkbox.checked;
                    showError(err.message || "처리에 실패했습니다.");
                })
                .finally(() => { checkbox.disabled = false; });
        }
        if (e.target.id === "reservations-filter") {
            state.reservationsFilter = e.target.value;
            renderReservationsTab();
        }
        if (e.target.id === "reservations-date-filter") {
            state.reservationsDateFilter = e.target.value;
            renderReservationsTab();
        }
        if (e.target.id === "order-sheet-date-filter") {
            state.orderSheetDateFilter = e.target.value === todayISOStr() ? "" : e.target.value;
            renderOrderSheetTab();
        }
        if (e.target.id === "sales-date-filter") {
            state.salesDateFilter = e.target.value;
            renderSalesTab();
        }
        if (e.target.id === "moves-date-filter") {
            state.movesDateFilter = e.target.value;
            renderMovesTab(true);
        }
        if (e.target.id === "price-category-filter") {
            state.priceCategoryFilter = e.target.value;
            renderPriceTab();
        }
        if (e.target.id === "price-brand-filter") {
            state.priceBrandFilter = e.target.value;
            renderPriceTab();
        }
        if (e.target.id === "reservations-warehouse-filter") {
            state.reservationsWarehouseFilter = e.target.value;
            renderReservationsTab();
        }
        if (e.target.id === "reservations-brand-filter") {
            state.reservationsBrandFilter = e.target.value;
            renderReservationsTab();
        }
        if (e.target.id === "sales-warehouse-filter") {
            state.salesWarehouseFilter = e.target.value;
            renderSalesTab();
        }
        if (e.target.id === "sales-brand-filter") {
            state.salesBrandFilter = e.target.value;
            renderSalesTab();
        }
        if (e.target.id === "sales-manager-filter") {
            state.salesManagerFilter = e.target.value;
            renderSalesTab();
        }
        if (e.target.id === "order-sheet-warehouse-filter") {
            state.orderSheetWarehouseFilter = e.target.value;
            renderOrderSheetTab();
        }
        if (e.target.id === "order-sheet-brand-filter") {
            state.orderSheetNoteFilter = e.target.value;  // 발주장은 이 자리가 구분 필터(2026-12-08)
            renderOrderSheetTab();
        }
        if (e.target.id === "order-sheet-driver-filter") {
            state.orderSheetDriverFilter = e.target.value;
            renderOrderSheetTab();
        }
        if (e.target.id === "order-sheet-client-filter") {
            state.orderSheetClientFilter = e.target.value;
            renderOrderSheetTab();
        }
        if (e.target.id === "changes-warehouse-filter") {
            state.changesWarehouseFilter = e.target.value;
            renderChangesTab();
        }
        if (e.target.id === "changes-brand-filter") {
            state.changesBrandFilter = e.target.value;
            renderChangesTab();
        }
    });

    // 한글 조합 중(IME composing) 렌더가 끼어들면 입력창 DOM이 통째로 새로 그려지며
    // 조합 상태가 끊겨 "곤"이 "ㄱ ㅗ ㄴ"처럼 낱자로 분리돼 보이는 문제(2026-09-03) —
    // 조합 중인 입력창 id는 여기 담아두고, 그 id로 예정된 렌더는 건너뛴다. 조합이
    // 끝나면(compositionend) 뒤이어 오는 일반 input 이벤트가 정상적으로 새 타이머를
    // 잡아 최종 값을 반영한다.
    const composingIds = new Set();
    document.addEventListener("compositionstart", (e) => { if (e.target.id) composingIds.add(e.target.id); });
    document.addEventListener("compositionend", (e) => { if (e.target.id) composingIds.delete(e.target.id); });

    let priceSearchTimer = null;
    let reservationsSearchTimer = null;
    let salesSearchTimer = null;
    let movesSearchTimer = null;
    let changesSearchTimer = null;
    let orderSheetSearchTimer = null;
    document.addEventListener("input", (e) => {
        if (e.target.id === "price-search") {
            clearTimeout(priceSearchTimer);
            priceSearchTimer = setTimeout(() => {
                if (composingIds.has("price-search")) return;
                state.priceSearch = e.target.value;
                renderPriceTab();
            }, 200);
        }
        if (e.target.id === "reservations-search") {
            clearTimeout(reservationsSearchTimer);
            reservationsSearchTimer = setTimeout(() => {
                if (composingIds.has("reservations-search")) return;
                state.reservationsSearch = e.target.value;
                renderReservationsTab(true);
            }, 200);
        }
        if (e.target.id === "sales-search") {
            clearTimeout(salesSearchTimer);
            salesSearchTimer = setTimeout(() => {
                if (composingIds.has("sales-search")) return;
                state.salesSearch = e.target.value;
                renderSalesTab(true);
            }, 200);
        }
        if (e.target.id === "moves-search") {
            clearTimeout(movesSearchTimer);
            movesSearchTimer = setTimeout(() => {
                if (composingIds.has("moves-search")) return;
                state.movesSearch = e.target.value;
                renderMovesTab(true);
            }, 200);
        }
        if (e.target.id === "changes-search") {
            clearTimeout(changesSearchTimer);
            changesSearchTimer = setTimeout(() => {
                if (composingIds.has("changes-search")) return;
                state.changesSearch = e.target.value;
                renderChangesTab();
            }, 200);
        }
        if (e.target.id === "order-sheet-search") {
            clearTimeout(orderSheetSearchTimer);
            orderSheetSearchTimer = setTimeout(() => {
                if (composingIds.has("order-sheet-search")) return;
                state.orderSheetSearch = e.target.value;
                renderOrderSheetTab();
            }, 200);
        }
    });

    document.addEventListener("input", (e) => {
        if (!e.target.classList.contains("hold-qty")) return;
        const total = calculateTotal();
        const totalBox = document.querySelector("#total-box");
        if (totalBox) totalBox.innerText = `총 ${total} 박스`;
    });

    document.addEventListener("click", handleClick);

    document.addEventListener("dblclick", (e) => {
        // 재고장 표 — 비고 칸 더블클릭하면 그 자리에서 바로 수정(2026-09-29, 전 직원
        // 허용). 나머지 필드(상품명/재고/등급 등)는 여전히 편집자 전용 "수정" 버튼을
        // 통해야 하므로, 이 칸만 별도로 sales-remark-cell과 동일한 더블클릭→input 패턴.
        const invMemoCell = e.target.closest(".inventory-memo-cell");
        if (invMemoCell) {
            if (invMemoCell.querySelector("input")) return;
            const id = invMemoCell.dataset.id;
            const original = invMemoCell.dataset.memo || "";
            const item = state.allData.find(d => d.id === id);
            if (!item) return;
            invMemoCell.innerHTML = `<input type="text" class="inventory-memo-input" value="${original.replace(/"/g, "&quot;")}">`;
            const input = invMemoCell.querySelector("input");
            input.focus();
            input.select();

            let done = false;
            const finish = async (save) => {
                if (done) return;
                done = true;
                const newValue = input.value.trim();
                if (save && newValue !== original) {
                    const ok = await updateMemo(item, newValue);
                    if (ok) showToast("✓ 비고 저장됨");
                    else { showError("저장에 실패했습니다."); renderTable(); return; }
                } else {
                    renderTable();
                }
            };
            // 엔터를 쳐야 저장(2026-09-29 사용자 지정) — 그냥 포커스만 벗어나면
            // (다른 곳 클릭 등) 저장하지 않고 원래 값으로 되돌린다.
            input.addEventListener("blur", () => finish(false));
            input.addEventListener("keydown", (ke) => {
                if (ke.key === "Enter") { ke.preventDefault(); finish(true); input.blur(); }
                if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
            });
            return;
        }

        // 타창고매출현황 — 비고 칸 더블클릭하면 그 자리에서 바로 수정(2026-08-19,
        // 매번 "출고변경" 모달을 열지 않아도 되게). 이미 입력창으로 바뀐 상태면
        // 다시 더블클릭해도 무시(inline input 안에서의 더블클릭은 텍스트 선택용).
        const remarkCell = e.target.closest(".sales-remark-cell");
        if (remarkCell) {
            if (remarkCell.querySelector("input")) return;
            const id = remarkCell.dataset.id;
            const original = remarkCell.dataset.remark || "";
            // 익일(이후) 출고 예정으로 아직 outbound로 안 넘어간 미리보기 행
            // (2026-08-26, "다음날 출고 건도 비고 입력되게" 요청) — outbound가
            // 아니라 원본 예약(holding_records/azy_holding_records)에 저장해야
            // 하므로 저장 대상 테이블/undo 종류만 갈라서 처리, 나머지 UI/로직은 동일.
            const isPreview = remarkCell.dataset.preview === "1";
            remarkCell.innerHTML = `<input type="text" class="sales-remark-input" value="${original.replace(/"/g, "&quot;")}">`;
            const input = remarkCell.querySelector("input");
            input.focus();
            input.select();

            let done = false;
            const finish = async (save) => {
                if (done) return;
                done = true;
                const newValue = input.value.trim();
                if (save && newValue !== original) {
                    try {
                        if (isPreview) {
                            await updateReservation(id, { 비고: newValue });
                            pushUndo({ type: "reservation-remark", id, prevRemark: original });
                            _logActivity("reservation", id, "수정", { 비고: original }, { 비고: newValue }, "비고 변경");
                        } else {
                            await updateOutbound(id, { 비고: newValue });
                            pushUndo({ type: "outbound-remark", id, prevRemark: original });
                            _logActivity("outbound", id, "수정", { 비고: original }, { 비고: newValue }, "비고 변경");
                        }
                        showToast("✓ 비고 저장됨");
                    } catch (err) {
                        showError(err.message || "저장에 실패했습니다.");
                    }
                }
                renderSalesTab();
            };
            input.addEventListener("blur", () => finish(true));
            input.addEventListener("keydown", (ke) => {
                if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
                if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
            });
            return;
        }

        // 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — 출고증/배차자/수량/
        // 이동창고/실중량/담당자/매출처/수정사항/비고는 이동 등록 팝업 없이 이
        // 표에서 바로 수정한다(사용자 지정). 텍스트/숫자 칸은 sales-remark-cell과
        // 동일한 더블클릭→input 패턴, 배차자/이동창고/담당자는 고정 목록·직원
        // 목록이라 더블클릭→select로 — data-field/data-type으로 구분해서 공용
        // 핸들러 하나로 처리.
        const moveCell = e.target.closest(".move-editable-cell");
        if (moveCell) {
            if (moveCell.querySelector("input, select")) return;
            const id = moveCell.dataset.id;
            const field = moveCell.dataset.field;
            const type = moveCell.dataset.type || "text";
            const original = moveCell.dataset.value || "";
            const isSelect = type.startsWith("select-");

            const finish = async (save, newValue) => {
                if (save && newValue !== original) {
                    try {
                        await updateWarehouseMove(id, { [field]: type === "number" ? (newValue === "" ? null : Number(newValue)) : newValue });
                        showToast("✓ 저장됨");
                    } catch (err) {
                        showError(err.message || "저장에 실패했습니다.");
                    }
                }
                renderMovesTab();
            };

            if (isSelect) {
                const selectHtml = type === "select-dispatcher" ? dispatcherSelect("move-cell-input", "", original)
                    : moveWarehouseSelect("move-cell-input", "", original);
                moveCell.innerHTML = selectHtml;
                const select = moveCell.querySelector("select");
                select.focus();
                let done = false;
                select.addEventListener("change", () => { if (!done) { done = true; finish(true, select.value); } });
                select.addEventListener("blur", () => { if (!done) { done = true; finish(false); } });
                return;
            }

            // 담당자 — 타이핑하면 맞는 이름이 뜨고 방향키로 고를 수 있게 datalist
            // 붙은 입력창으로(2026-09-04 사용자 요청). 저장 흐름은 아래 일반 텍스트
            // 칸과 동일(blur/Enter 저장, Escape 취소).
            const isAutocomplete = type === "autocomplete-employee";
            moveCell.innerHTML = isAutocomplete
                ? employeeAutocomplete("move-cell-input", "", original)
                : `<input type="${type}" ${type === "number" ? "step=\"0.01\"" : ""} class="move-cell-input" value="${original.replace(/"/g, "&quot;")}">`;
            const input = moveCell.querySelector("input");
            input.focus();
            input.select();
            let done = false;
            input.addEventListener("blur", () => { if (!done) { done = true; finish(true, input.value.trim()); } });
            input.addEventListener("keydown", (ke) => {
                if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
                if (ke.key === "Escape") { ke.preventDefault(); if (!done) { done = true; finish(false); } }
            });
            return;
        }

        // 발주장 탭(2026-09-08, outbound와 분리된 독립 sales 테이블) — 모든 칸을
        // move-editable-cell과 동일한 더블클릭→input 패턴으로 직접 수정.
        // Tab으로 옆 칸까지 이동 가능(startOrderSheetCellEdit, 사용자 요청).
        const orderSheetCell = e.target.closest(".order-sheet-editable-cell");
        if (orderSheetCell) {
            startOrderSheetCellEdit(orderSheetCell);
            return;
        }

        // 타창고매출현황 — 수량 칸 더블클릭 인라인 수정(2026-08-24, 비고 칸과 동일 패턴).
        const qtyCell = e.target.closest(".sales-qty-cell");
        if (qtyCell) {
            if (qtyCell.querySelector("input")) return;
            const id = qtyCell.dataset.id;
            const original = Number(qtyCell.dataset.value || 0);
            qtyCell.innerHTML = `<input type="number" min="1" class="sales-qty-input" value="${original}">`;
            const input = qtyCell.querySelector("input");
            input.focus();
            input.select();

            let done = false;
            const finish = async (save) => {
                if (done) return;
                done = true;
                const newValue = Number(input.value);
                if (save && Number.isInteger(newValue) && newValue > 0 && newValue !== original) {
                    try {
                        await updateOutbound(id, { 수량: newValue });
                        _logActivity("outbound", id, "수정", { 수량: original }, { 수량: newValue }, "수량 변경");
                        showToast("✓ 수량 저장됨");
                    } catch (err) {
                        showError(err.message || "저장에 실패했습니다.");
                    }
                }
                renderSalesTab();
            };
            input.addEventListener("blur", () => finish(true));
            input.addEventListener("keydown", (ke) => {
                if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
                if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
            });
            return;
        }

        // 타창고매출현황 — 거래처/단가/중량 칸 더블클릭 인라인 수정(2026-08-24).
        // 세 칸 다 outbound.거래처 문자열 하나("이름 가격원 중량kg")에 같이
        // 인코딩돼 있어서(table.js clientPrefix/parseUnitPrice/parseWeight 참고),
        // 어느 칸을 고치든 나머지 두 값은 원본에서 그대로 떼와 다시 조합해서 저장.
        const clientCell = e.target.closest(".sales-client-cell");
        const priceCell = e.target.closest(".sales-price-cell");
        const weightCell = e.target.closest(".sales-weight-cell");
        const clientLikeCell = clientCell || priceCell || weightCell;
        if (clientLikeCell) {
            if (clientLikeCell.querySelector("input")) return;
            const id = clientLikeCell.dataset.id;
            const rawClient = clientLikeCell.dataset.raw || "";
            const prefix = clientPrefix(rawClient);
            const price = parseUnitPrice(rawClient);
            const weight = parseWeight(rawClient);
            const field = clientCell ? "prefix" : priceCell ? "price" : "weight";
            const current = field === "prefix" ? prefix : field === "price" ? (price ?? "") : (weight ?? "");
            const isNumberField = field !== "prefix";
            clientLikeCell.innerHTML = `<input type="${isNumberField ? "number" : "text"}" ${isNumberField ? 'step="0.01" min="0"' : ""} class="sales-inline-input" value="${String(current).replace(/"/g, "&quot;")}">`;
            const input = clientLikeCell.querySelector("input");
            input.focus();
            input.select();

            let done = false;
            const finish = async (save) => {
                if (done) return;
                done = true;
                if (save) {
                    const raw = input.value.trim();
                    let newPrefix = prefix, newPrice = price, newWeight = weight;
                    if (field === "prefix") newPrefix = raw;
                    else if (field === "price") newPrice = raw === "" ? null : Number(raw);
                    else newWeight = raw === "" ? null : Number(raw);
                    const newClient = buildClientWithDetails(newPrefix, newPrice, newWeight);
                    if (newClient !== rawClient) {
                        try {
                            await updateOutbound(id, { 거래처: newClient });
                            _logActivity("outbound", id, "수정", { 거래처: rawClient }, { 거래처: newClient }, "거래처/단가/중량 변경");
                            showToast("✓ 저장됨");
                        } catch (err) {
                            showError(err.message || "저장에 실패했습니다.");
                        }
                    }
                }
                renderSalesTab();
            };
            input.addEventListener("blur", () => finish(true));
            input.addEventListener("keydown", (ke) => {
                if (ke.key === "Enter") { ke.preventDefault(); input.blur(); }
                if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
            });
            return;
        }

        // 전략단가 — 행 더블클릭하면 그 행 전체가 입력창으로 바뀜(2026-08-19).
        // 여러 칸을 한꺼번에 고치는 거라 비고 칸처럼 blur 하나로는 안 되고,
        // 포커스가 행 밖으로 완전히 나갔을 때만 저장한다(칸 사이 Tab 이동은 무시).
        const priceRow = e.target.closest("tr.price-row");
        if (priceRow) {
            if (!hasPriceEditAccess()) return;
            if (priceRow.querySelector("input")) return;
            const id = priceRow.dataset.id;
            const original = state.filteredPrices.find(r => String(r.id) === id);
            if (!original) return;
            const cells = priceRow.querySelectorAll("td");
            PRICE_FIELDS.forEach((f, i) => {
                const td = cells[i];
                const input = document.createElement("input");
                input.className = "price-edit-input";
                input.type = f.type;
                if (f.type === "number") input.step = "any";
                input.value = original[f.key] ?? "";
                td.innerHTML = "";
                td.appendChild(input);
            });
            const firstInput = priceRow.querySelector("input");
            firstInput?.focus();
            firstInput?.select();

            let done = false;

            // 수정 모드에서만 삭제 버튼 노출(2026-08-19) — 평소엔 액션 칸이 비어있음
            const actionsCell = cells[PRICE_FIELDS.length];
            if (actionsCell) {
                actionsCell.innerHTML = `<button type="button" class="price-delete-btn">삭제</button>`;
                actionsCell.querySelector(".price-delete-btn").addEventListener("click", async () => {
                    if (done) return;
                    done = true;
                    if (!await showConfirm(`"${original.품목 || "이 항목"}"을(를) 삭제합니다.\n계속하시겠습니까?`)) {
                        done = false;
                        return;
                    }
                    try {
                        await deletePrice(id);
                        _logActivity("price", id, "삭제", original, null, "단가표 삭제");
                        pushUndo({ type: "price-delete", restoreData: original });
                        showToast("✓ 삭제됨");
                    } catch (err) {
                        showError(err.message || "삭제에 실패했습니다.");
                    }
                    renderPriceTab();
                });
            }
            const finish = async (save) => {
                if (done) return;
                done = true;
                if (save) {
                    const fields = {};
                    PRICE_FIELDS.forEach((f, i) => {
                        const raw = cells[i].querySelector("input")?.value ?? "";
                        fields[f.key] = f.type === "number" ? (raw === "" ? null : Number(raw)) : (raw || null);
                    });
                    const changed = Object.keys(fields).some(k => String(fields[k] ?? "") !== String(original[k] ?? ""));
                    if (changed) {
                        try {
                            await updatePrice(id, fields);
                            _logActivity("price", id, "수정", original, fields, "단가표 수정");
                            pushUndo({ type: "price-update", id, prevData: original });
                            showToast("✓ 저장됨");
                        } catch (err) {
                            showError(err.message || "저장에 실패했습니다.");
                        }
                    }
                }
                renderPriceTab();
            };
            priceRow.querySelectorAll("input").forEach(input => {
                input.addEventListener("keydown", (ke) => {
                    if (ke.key === "Enter") { ke.preventDefault(); finish(true); }
                    if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
                });
                input.addEventListener("blur", () => {
                    setTimeout(() => { if (!priceRow.contains(document.activeElement)) finish(true); }, 0);
                });
            });
            return;
        }

        // 재고장 행 선택은 더블클릭이 아니라 한 번 클릭으로 처리(2026-09-18,
        // handleClick의 "재고장 행 선택" 블록 참고) — 여기서는 손대지 않는다.
    });

    // 발주장 탭(2026-09-08 사용자 요청: "행을 마우스 움직여서 행 순서 변경") —
    // 맨 앞 손잡이(⠿)를 드래그해서 순서를 바꾼다. "순서" 텍스트 칸은 자유
    // 입력이라 실제 순서와 무관, 화면에 안 보이는 정렬순서(서버)로 저장.
    // dragover에서 실시간으로 DOM 순서를 옮기고 dragend에서 최종 tbody
    // 순서를 그대로 서버에 반영.
    document.addEventListener("dragstart", (e) => {
        const handle = e.target.closest(".order-sheet-drag-handle");
        if (!handle) return;
        const row = handle.closest("tr");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", row.dataset.reservationId);
        row.classList.add("order-sheet-dragging");
    });

    document.addEventListener("dragover", (e) => {
        const dragging = document.querySelector(".order-sheet-dragging");
        if (!dragging) return;
        const row = e.target.closest(".order-sheet-tbody tr");
        if (!row || row === dragging) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const before = (e.clientY - rect.top) < rect.height / 2;
        row.parentNode.insertBefore(dragging, before ? row : row.nextSibling);
    });

    document.addEventListener("dragend", async (e) => {
        const row = e.target.closest(".order-sheet-dragging");
        if (!row) return;
        row.classList.remove("order-sheet-dragging");
        const tbody = row.closest(".order-sheet-tbody");
        if (!tbody) return;
        const ids = [...tbody.querySelectorAll("tr")].map(tr => tr.dataset.reservationId);
        try {
            await reorderOrderSheet(ids);
        } catch (err) {
            showError(err.message || "순서 저장에 실패했습니다.");
            renderOrderSheetTab();
        }
    });

    // 발주장 탭 — 칸 클릭으로 선택(구글시트처럼, 2026-09-09). 손잡이 클릭은
    // 드래그(위)와 별개로 다중 행 선택 토글 — HTML5 드래그가 실제로 일어나면
    // 브라우저가 click을 안 쏴줘서 둘이 서로 안 부딪힌다.
    document.addEventListener("click", (e) => {
        const handle = e.target.closest(".order-sheet-drag-handle");
        if (handle) {
            const id = handle.closest("tr")?.dataset.reservationId;
            if (!id) return;
            if (state.orderSheetSelectedRows.has(id)) state.orderSheetSelectedRows.delete(id);
            else state.orderSheetSelectedRows.add(id);
            renderOrderSheetTab();
            return;
        }
        const cell = e.target.closest(".order-sheet-editable-cell");
        if (cell) {
            if (!cell.querySelector("input")) selectOrderSheetCell(cell);
            return;
        }
        if (!e.target.closest(".order-sheet-table")) {
            clearOrderSheetSelectionUI();
            orderSheetSelectedCell = null;
        }
    });

    // 발주장 탭 — 선택된 칸에서 화살표 이동/Ctrl+D/Enter로 편집 시작
    // (2026-09-09). 실제로 편집 중(입력창이 떠 있음)이면 손대지 않고 입력창
    // 기본 동작(커서 이동 등)에 맡긴다.
    document.addEventListener("keydown", (e) => {
        if (!orderSheetSelectedCell) return;
        const cell = document.querySelector(
            `.order-sheet-editable-cell[data-id="${orderSheetSelectedCell.id}"][data-field="${orderSheetSelectedCell.field}"]`
        );
        if (!cell || cell.querySelector("input") || document.activeElement !== cell) return;

        if (e.ctrlKey && e.key.toLowerCase() === "d") {
            e.preventDefault();
            applyOrderSheetFillDown(cell);
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            startOrderSheetCellEdit(cell);
            return;
        }
        const dirs = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
        if (dirs[e.key]) {
            e.preventDefault();
            moveOrderSheetSelection(cell, ...dirs[e.key]);
        }
    });

    // 일반(구 사원) 전용 — Ctrl+숫자패드 '+'로 선택한 행 예약 팝업 바로 열기
    // (2026-09-14 요청). 실제 .holding-btn을 그대로 클릭시켜서 선택 없음 등
    // 기존 검증 로직을 그대로 재사용 — 버튼이 안 보이는 탭(재고장 아님)이면 무시.
    document.addEventListener("keydown", (e) => {
        if (!e.ctrlKey || e.code !== "NumpadAdd") return;
        if (getStoredUser()?.권한 !== "일반") return;
        const btn = document.querySelector(".holding-btn");
        if (!btn || btn.offsetParent === null) return;
        e.preventDefault();
        btn.click();
    });

    // 되돌리기 단축키 — Ctrl+Z, 모든 권한 공통(2026-09-14 요청). 입력칸(input/
    // textarea/select/contentEditable) 안에서는 브라우저 기본 되돌리기(텍스트
    // 입력 취소)를 그대로 두고 가로채지 않는다.
    document.addEventListener("keydown", (e) => {
        if (!e.ctrlKey || e.key.toLowerCase() !== "z") return;
        const tag = e.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable) return;
        const btn = document.querySelector(".rollback-btn");
        if (!btn || btn.offsetParent === null) return;
        e.preventDefault();
        btn.click();
    });

    // 발주장 탭 — Ctrl+C/Ctrl+V를 네이티브 copy/paste 이벤트로 가로채서 진짜
    // 시스템 클립보드와 주고받는다(2026-09-09) — 실제 엑셀과 복사/붙여넣기가
    // 통하게 하려는 목적. 편집 중(입력창 있음)이면 입력창의 기본 복사/붙여넣기
    // 동작을 그대로 둔다.
    document.addEventListener("copy", (e) => {
        if (!orderSheetSelectedCell) return;
        const cell = document.querySelector(
            `.order-sheet-editable-cell[data-id="${orderSheetSelectedCell.id}"][data-field="${orderSheetSelectedCell.field}"]`
        );
        if (!cell || cell.querySelector("input") || document.activeElement !== cell) return;
        e.clipboardData.setData("text/plain", cell.dataset.value || "");
        e.preventDefault();
    });

    document.addEventListener("paste", (e) => {
        if (!orderSheetSelectedCell) return;
        const cell = document.querySelector(
            `.order-sheet-editable-cell[data-id="${orderSheetSelectedCell.id}"][data-field="${orderSheetSelectedCell.field}"]`
        );
        if (!cell || cell.querySelector("input") || document.activeElement !== cell) return;
        e.preventDefault();
        applyOrderSheetPaste(cell, e.clipboardData.getData("text/plain"));
    });

    // 발주장 탭 — 채우기 핸들 드래그(2026-09-09). 선택된 칸의 오른쪽 아래
    // 작은 손잡이를 눌러 위/아래로 끌면 그 칸 값이 지나간 행들에 그대로
    // 복사된다(엑셀/구글시트와 동일).
    document.addEventListener("mousedown", (e) => {
        const handle = e.target.closest(".order-sheet-fill-handle");
        if (!handle) return;
        const cell = handle.closest(".order-sheet-editable-cell");
        if (!cell) return;
        e.preventDefault();
        orderSheetFillDrag = { id: cell.dataset.id, field: cell.dataset.field, type: cell.dataset.type, value: cell.dataset.value || "" };
    });

    document.addEventListener("mouseup", async (e) => {
        if (!orderSheetFillDrag) return;
        const drag = orderSheetFillDrag;
        orderSheetFillDrag = null;
        const targetRow = e.target.closest(".order-sheet-tbody tr");
        if (!targetRow) return;
        const rowEls = [...document.querySelectorAll(".order-sheet-tbody tr")];
        const sourceIdx = rowEls.findIndex(tr => tr.dataset.reservationId === drag.id);
        const targetIdx = rowEls.indexOf(targetRow);
        if (sourceIdx === -1 || targetIdx === -1 || sourceIdx === targetIdx) return;
        const [from, to] = sourceIdx < targetIdx ? [sourceIdx + 1, targetIdx] : [targetIdx, sourceIdx - 1];
        const targetIds = rowEls.slice(from, to + 1).map(tr => tr.dataset.reservationId);
        if (targetIds.length === 0) return;
        const value = drag.type === "number" ? (drag.value === "" ? null : Number(drag.value)) : drag.value;
        try {
            for (const id of targetIds) await updateOrderSheetRow(id, { [drag.field]: value });
            showToast(`✓ ${targetIds.length}개 행에 채워짐`);
        } catch (err) {
            showError(err.message || "채우기에 실패했습니다.");
        }
        await renderOrderSheetTab();
        reapplyOrderSheetSelection();
    });

}

function renderAll() {
    renderTable();
    renderSelectData();
}

// 저장된 유통기한은 "2028.01.04" 형식(점 구분) — <input type="date">가 내놓는 "YYYY-MM-DD"를 다시 점 형식으로
function toDotDate(v) {
    return v ? v.replace(/-/g, ".") : "";
}

function handleChange(e) {
    const id = e.target.dataset.id;
    const item = state.allData.find(d => d.id === id);
    if (!item) return;

    const checked = e.target.checked;
    if (checked) {
        addSelectedItem(state, id, item);
    } else {
        state.selectedItems.delete(id);
    }

    // ① 해당 행/카드 클래스만 토글 (전체 테이블 재렌더 안 함)
    e.target.closest("tr")?.classList.toggle("selected-row", checked);
    document.querySelector(`.mobile-card[data-id="${id}"]`)?.classList.toggle("mobile-selected", checked);

    if (state.selectedItems.size === 0) {
        state.crudData = null;
        dom.container?.classList.remove("active");
        if (dom.sideBox) dom.sideBox.innerHTML = "";
        renderSelectData(); // "총 N행, M박스 선택" 배지도 같이 지워야 함(안 그러면 마지막 선택 해제해도 남아있음)
        return;
    }

    // ② 패널 업데이트 (중복 renderSelectData 제거)
    switch (state.crudData) {
        case "update":
        case "holding":
            renderTable();
            break;
        default:
            renderSelectData();
    }
}

async function handleClick(e) {
    // 예약현황/타창고매출현황 열 클릭 정렬(2026-08-25) — 재고장 표의 th[data-key]
    // 클릭 정렬(오름차→내림차→해제 순환)과 같은 로직이지만, 이 두 탭은 필터가
    // 바뀔 때마다 표 전체가 innerHTML로 새로 그려져서 th에 리스너를 한 번만 붙여둘
    // 수 없다 — document 위임 클릭으로 매번 새로 그려진 th도 잡히게 한다.
    const sortTh = e.target.closest(".reservations-table thead th[data-key]");
    if (sortTh) {
        const key = sortTh.dataset.key;
        const isSalesTh = !!sortTh.closest(".sales-container");
        const cols = isSalesTh ? state.salesSortColumns : state.reservationsSortColumns;
        const idx = cols.findIndex(s => s.key === key);
        if (idx === -1) cols.push({ key, dir: 1 });
        else if (cols[idx].dir === 1) cols[idx].dir = 2;
        else cols.splice(idx, 1);
        if (isSalesTh) renderSalesTab(); else renderReservationsTab();
        return;
    }

    // 예약 수량 클릭 — 팝업으로 거래처별 예약/출고 목록 표시(조회 전용, 취소
    // 버튼 없음 — 여러 군데서 가능하면 혼란스러워질 수 있어 2026-08-06 결정,
    // 2026-08-20 아코디언에서 모달로 변경).
    if (e.target.classList.contains("view-reservations-btn")) {
        const pk = e.target.dataset.pk;
        const reservations = await getReservationsByPk(pk);
        await showReservationDetailModal(reservations);
        return;
    }

    // 예약현황 행 클릭 → 같은 재고(pk)에 걸린 다른 직원 예약/출고까지 상세 팝업
    // (2026-11-27, 일반 권한은 본인 예약만 보여서 누가 같이 잡았는지 확인용).
    // mouseup 핸들러라 왼쪽 클릭만, 글자 드래그 선택 중이면 무시.
    if (e.button === 0 && !window.getSelection()?.toString() && !e.target.closest("button, input, select, textarea, a, label, .reservation-row-actions-cell")) {
        const row = e.target.closest(".reservations-container [data-reservation-id][data-pk]");
        if (row) {
            const reservations = await getReservationsByPk(row.dataset.pk);
            await showReservationDetailModal(reservations);
            return;
        }
    }

    // 행 복사(2026-09-18 사용자 요청) — 상품명~창고(7칸)를 탭 구분 텍스트로
    // 클립보드에 복사해 엑셀 등에 그대로 붙여넣을 수 있게. state 조회 대신
    // 화면에 실제로 찍힌 셀 값을 그대로 읽어서(whTag 등 표시용 가공과 항상
    // 일치하게) 복사한다.
    if (e.target.classList.contains("row-copy-btn")) {
        const tr = e.target.closest("tr");
        if (tr) {
            // 열 순서(2026-09-18, 선택 열을 맨 뒤로 옮기며 재조정):
            // 0=상품명, 1=브랜드, 2=등급, 3=ESTNO, 4=재고, 5=BL, 6=창고.
            // "중량 포함" 체크 시 10=평균(평중) 칸을 빈 칸 6개 뒤에 붙임 — 엑셀 양식에서
            // 중량 열이 N열(14번째)이라(2026-12-04 M열 → 2026-12-09 한 칸 뒤로, 사용자 지정).
            const cells = [0, 1, 2, 3, 4, 5, 6].map(i => (tr.children[i]?.textContent || "").trim());
            if (document.getElementById("copyWeightChk")?.checked) {
                cells.push("", "", "", "", "", "", (tr.children[10]?.textContent || "").trim());
            }
            try {
                await navigator.clipboard.writeText(cells.join("\t"));
                showToast("✓ 복사됨");
            } catch (err) {
                showError("복사에 실패했습니다.");
            }
        }
        return;
    }

    // 재고장 행 선택(2026-09-18 사용자 요청) — 체크박스를 없애면서 더블클릭
    // 대신 행 한 번 클릭으로 선택/해제. 입력창·버튼·링크를 클릭한 거면 그
    // 자체 동작이 우선이니 건너뛰고(수정중인 행에서 입력칸 클릭했는데 선택이
    // 풀려 편집이 취소되는 걸 막기 위함), 수정/예약 입력행(update-row-edit/
    // holding-insert-row) 자체도 이미 선택된 행이 편집 중인 거라 행 클릭으로
    // 또 토글하지 않는다(취소는 그 행의 ✕ 버튼으로).
    const selRow = e.target.closest("#list tr");
    if (selRow && !e.target.closest("input, select, textarea, button, a, option, .select-copy-cell, .inventory-memo-cell")
        && !selRow.classList.contains("update-row-edit")
        && !selRow.classList.contains("holding-insert-row")) {
        const id = selRow.dataset.id;
        const item = state.allData.find(d => d.id === id);
        if (item && !item._isMoving) {
            const nowChecked = !state.selectedItems.has(id);
            if (nowChecked) {
                addSelectedItem(state, id, item);
            } else {
                state.selectedItems.delete(id);
                if (state.selectedItems.size === 0) state.crudData = null;
            }
            selRow.classList.toggle("selected-row", nowChecked);

            if (state.selectedItems.size === 0) {
                dom.container?.classList.remove("active");
                if (dom.sideBox) dom.sideBox.innerHTML = "";
            } else {
                switch (state.crudData) {
                    case "update":
                    case "holding":
                        renderTable();
                        break;
                    default:
                        renderSelectData();
                }
            }
            window.getSelection()?.removeAllRanges();
            return;
        }
    }

    // 전체 선택 (현재 필터된 행만)
    if (e.target.classList.contains("select-all")) {
        const visible = state.filteredData.length > 0 ? state.filteredData : state.allData;
        const allChecked = visible.every(item => state.selectedItems.has(item.id));
        state.selectedItems.clear();
        if (!allChecked) {
            visible.forEach(item => addSelectedItem(state, item.id, item));
        }
        renderAll();
        renderSelectData();
        return;
    }

    // 필터 셀렉트 클릭 (change 이벤트 보완용)
    if (
        e.target.classList.contains("show-warehouse") ||
        e.target.classList.contains("show-product-name") ||
        e.target.classList.contains("show-brand") ||
        e.target.classList.contains("show-state")
    ) {
        setTimeout(() => renderTable(), 0);
        return;
    }

    // 추가 버튼 — 전략단가 탭에서는 표 맨 위에 입력행을 띄운다(2026-08-19).
    if (e.target.classList.contains("insert-btn") && document.querySelector(".price-container")?.style.display === "") {
        const body = document.getElementById("price-insert-rows");
        if (!body) return;
        body.innerHTML = body.children.length > 0 ? "" : priceInsertRowHtml();
        return;
    }

    // 추가 버튼 — 타창고매출현황 탭에서는 팝업으로 재고 매칭 없이 바로 추가한다
    // (2026-09-04 재설계 — 표 안에 입력행을 띄우던 방식 대신 팝업 + "+ 행 추가"
    // 버튼으로 여러 건을 한 번에 입력). 여러 건 중 일부만 실패해도 나머진 계속
    // 등록하고 마지막에 성공/실패 건수를 같이 보여준다.
    if (e.target.classList.contains("insert-btn") && document.querySelector(".sales-container")?.style.display === "") {
        const rows = await showOutboundManualInsertModal();
        if (!rows) return;
        let ok = 0, fail = 0;
        for (const fields of rows) {
            try {
                const res = await createOutboundManual(fields);
                if (res?.id) {
                    pushUndo({ type: "outbound-created", id: res.id });
                    _logActivity("outbound", res.id, "삽입", null, fields, `${fields.상품명} ${fields.수량}개 출고 추가`);
                    ok++;
                }
            } catch (err) { fail++; }
        }
        showToast(fail ? `✓ ${ok}건 추가됨, ${fail}건 실패` : `✓ ${ok}건 추가됨`, fail && !ok ? "error" : "success");
        renderSalesTab();
        return;
    }

    // 추가 버튼 — 창고이동 탭도 타창고매출현황과 동일하게 팝업 + "+ 행 추가"로
    // 재고 매칭/예약 생성 없이 바로 추가한다(2026-09-04).
    if (e.target.classList.contains("insert-btn") && document.querySelector(".moves-container")?.style.display === "") {
        const rows = await showMoveManualInsertModal();
        if (!rows) return;
        let ok = 0, fail = 0;
        const 이동일자 = state.movesDateFilter || todayISOStr();
        const 등록자 = getStoredUser()?.이름 || "";
        for (const fields of rows) {
            try {
                const res = await createWarehouseMoveManual({ ...fields, 이동일자, 등록자 });
                if (res?.id) {
                    pushUndo({ type: "warehouse-move-created", id: res.id });
                    _logActivity("warehouse_move", res.id, "삽입", null, fields, `${fields.상품명} ${fields.수량}개 창고이동 추가`);
                    ok++;
                }
            } catch (err) { fail++; }
        }
        showToast(fail ? `✓ ${ok}건 추가됨, ${fail}건 실패` : `✓ ${ok}건 추가됨`, fail && !ok ? "error" : "success");
        renderMovesTab();
        return;
    }

    // 추가 버튼 — 발주장 탭도 기존 공용 "추가" 버튼(.insert-btn) 재활용
    // (2026-09-08, outbound와 분리된 독립 sales 테이블) — 팝업 + "+ 행 추가"로
    // 재고 매칭 없이 sales 테이블에 바로 추가.
    if (e.target.classList.contains("insert-btn") && document.querySelector(".order-sheet-container")?.style.display === "") {
        const rows = await showOrderSheetInsertModal();
        if (!rows) return;
        let ok = 0, fail = 0;
        for (const fields of rows) {
            try {
                const res = await createOrderSheetRow({ 출고일: state.orderSheetDateFilter, ...fields });
                if (res?.id) {
                    pushUndo({ type: "order-sheet-insert", id: res.id });
                    ok++;
                }
            } catch (err) { fail++; }
        }
        showToast(fail ? `✓ ${ok}건 추가됨, ${fail}건 실패` : `✓ ${ok}건 추가됨`, fail && !ok ? "error" : "success");
        renderOrderSheetTab();
        return;
    }

    // 발주장 행 삭제(2026-09-08)
    if (e.target.classList.contains("order-sheet-delete-btn")) {
        const id = e.target.dataset.id;
        const ok = await showConfirm("이 발주 항목을 삭제할까요?");
        if (!ok) return;
        try {
            const res = await deleteOrderSheetRow(id);
            pushUndo({ type: "order-sheet-delete", restoreData: res.deleted });
            showToast("✓ 삭제됨");
            renderOrderSheetTab();
        } catch (err) {
            showError(err.message || "삭제에 실패했습니다.");
        }
        return;
    }

    // 발주장 행 여러 개 일괄 삭제(2026-09-09) — 손잡이 클릭으로 선택한 행들.
    if (e.target.classList.contains("order-sheet-bulk-delete-btn")) {
        const ids = [...state.orderSheetSelectedRows];
        const ok = await showConfirm(`선택한 ${ids.length}개 행을 삭제할까요?`);
        if (!ok) return;
        let count = 0;
        for (const id of ids) {
            try {
                const res = await deleteOrderSheetRow(id);
                if (res?.deleted) {
                    pushUndo({ type: "order-sheet-delete", restoreData: res.deleted });
                    count++;
                }
            } catch (err) { /* 일부 실패해도 나머지는 계속 삭제 */ }
        }
        state.orderSheetSelectedRows.clear();
        showToast(`✓ ${count}건 삭제됨`);
        renderOrderSheetTab();
        return;
    }

    // 전략단가 입력행 — 저장
    if (e.target.classList.contains("save-price-insert-btn")) {
        const row = e.target.closest("tr");
        const fields = {};
        PRICE_FIELDS.forEach(f => {
            const el = row.querySelector(`.${priceFieldClass(f.key)}`);
            const raw = el?.value ?? "";
            fields[f.key] = f.type === "number" ? (raw === "" ? null : Number(raw)) : (raw || null);
        });
        // 품목을 포함해 모든 칸이 비어 있어도 추가 가능(2026-08-26 요청) — 나머지는
        // 나중에 채워도 되게. id는 create_price가 자동 생성하므로 필수 입력 없음.
        try {
            const res = await createPrice(fields);
            showToast("✓ 추가됨");
            if (res?.id) {
                _logActivity("price", res.id, "삽입", null, fields, `${fields.품목 || "품목 미입력"} 단가표 추가`);
                pushUndo({ type: "price-insert", newId: res.id });
            }
            renderPriceTab();
        } catch (err) {
            showError(err.message || "추가에 실패했습니다.");
        }
        return;
    }

    // 전략단가 입력행 — 취소
    if (e.target.classList.contains("cancel-price-insert-btn")) {
        document.getElementById("price-insert-rows").innerHTML = "";
        return;
    }

    // 추가 버튼 — 재고장 메인(2026-09-04 재설계: 표 안 인라인 행 대신 다른 "추가"들과
    // 동일한 팝업 + "+ 행 추가" 방식). 여러 건 저장은 all-insert-btn이 하던 방식 그대로
    // (noUndo=true로 개별 저장 후 한 번에 bulk-insert로 되돌리기 등록) 재사용.
    if (e.target.classList.contains("insert-btn")) {
        const rows = await showInventoryInsertModal();
        if (!rows) return;
        const ids = [];
        for (const r of rows) {
            const newId = await insertData(
                r.name, r.brand, r.grade, r.estNo, r.qty, r.bl, r.warehouse,
                r.dueDate, r.weight, "", "", r.dataState, r.memo,
                true // noUndo — 전체 undo는 아래 pushUndo(bulk-insert)로 한 번에 처리
            );
            if (newId) ids.push(newId);
        }
        if (ids.length === 0) return;
        pushUndo({ type: "bulk-insert", ids });
        showToast(`✓ ${ids.length}건 추가 완료`);
        await fetchAllData();
        ids.forEach(id => state.flashIds.add(id));
        renderTable();
        setTimeout(() => { ids.forEach(id => state.flashIds.delete(id)); renderTable(); }, 1500);
        return;
    }

    // 수정 버튼 — 선택한 행을 팝업 모달로 편집(2026-08-24 전체 공개, 여러 행 선택해도
    // 모달 하나에 전부 들어감). 기존 표 안 인라인 편집 방식은 대체됨.
    if (e.target.classList.contains("update-btn")) {
        if (state.selectedItems.size === 0) { showError("수정할 상품을 선택하세요."); return; }
        // createUpdateRow/updateData 둘 다 state.allData의 원본(한글 키) 형태를
        // 기대함 — state.selectedItems는 정규화된(영문 키) 형태라 여기 쓰면 안 됨
        // (addSelectedItem이 normalizeItem을 거쳐서 저장하기 때문).
        const ids = [...state.selectedItems.keys()];
        const items = ids.map(id => state.allData.find(v => v.id === id)).filter(Boolean);
        const rowsHtml = items.map(createUpdateCard).join("");
        showBulkEditModal(`선택 상품 수정 (${items.length}건)`, rowsHtml, {
                onSave: async (overlay) => {
                    const rows = overlay.querySelectorAll(".bulk-edit-card[data-id]");
                    const backups = [];
                    let failCount = 0;
                    for (const row of rows) {
                        const id = row.dataset.id;
                        const item = state.allData.find(v => v.id === id);
                        const result = await updateData(
                            item, id,
                            row.querySelector(".update-name")?.value,
                            row.querySelector(".update-brand")?.value,
                            row.querySelector(".update-grade")?.value,
                            row.querySelector(".update-estNo")?.value,
                            row.querySelector(".update-qty")?.value,
                            row.querySelector(".update-bl")?.value,
                            row.querySelector(".update-warehouse")?.value,
                            toDotDate(row.querySelector(".update-dueDate")?.value),
                            row.querySelector(".update-weight")?.value,
                            row.querySelector(".update-releaseDate")?.value,
                            row.querySelector(".update-holding")?.value,
                            row.querySelector(".update-state")?.value,
                            row.querySelector(".update-memo")?.value || "",
                            true
                        );
                        if (result) backups.push(result); else failCount++;
                    }
                    if (backups.length > 0) {
                        pushUndo({ type: "bulk-update", backups: backups.map(b => ({ id: b.rawId, prevData: b.prevData, azy: b.azy })) });
                    }
                    state.selectedItems.clear();
                    state.crudData = null;
                    reportBulkResult("수정", backups.length, failCount);
                    await fetchAllData();
                },
            });
            return;
    }

    // 부족 알림(2026-12-16) — 고른 행들의 값을 조건으로 알림 설정 창을 연다. 행 자체가 아니라 값을 저장해서
    // 0재고 정리·크롤링으로 행이 바뀌어도 알림이 계속 맞는다. 여러 행이면 모두 같은 값만 조건으로, 창고는 모두.
    if (e.target.classList.contains("shortage-alert-btn")) {
        const rows = [...state.selectedItems.keys()].map(id => state.allData.find(d => d.id === id)).filter(Boolean);
        if (!rows.length) { showError("부족 알림을 걸 상품 행을 선택하세요."); return; }
        const same = k => { const v = String(rows[0][k] ?? "").trim(); return rows.every(r => String(r[k] ?? "").trim() === v) ? v : ""; };
        const exp = same("유통기한");
        openShortageForm({
            종류: "부족", 창고: [...new Set(rows.map(r => r.창고).filter(Boolean))],
            상품명: same("상품명"), 브랜드: same("브랜드"), 등급: same("등급"), ESTNO: same("ESTNO"), BL: same("BL"),
            유통기한_from: exp, 유통기한_to: exp,
        });
        switchTab("notify-bell-btn", ".notify-container", renderNotifyTab);
        return;
    }

    // 홀딩 버튼 — 선택한 행을 팝업 모달로 예약(2026-08-24 전체 공개). 위 update-btn과
    // 동일한 원리.
    if (e.target.classList.contains("holding-btn")) {
        if (state.selectedItems.size === 0) { showError("예약할 상품을 선택하세요."); return; }
        // createHoldingInsertRow는 원본(한글 키, state.allData) 형태를 기대하지만
        // holdingData는 정규화된(영문 키, state.selectedItems — addSelectedItem이
        // normalizeItem을 거쳐서 저장) 형태를 기대함 — 화면 생성과 저장에 서로
        // 다른 소스를 써야 함(기존 개별/전체 홀딩 처리 로직과 동일한 이유).
        const ids = [...state.selectedItems.keys()];
        const items = ids.map(id => state.allData.find(v => v.id === id)).filter(Boolean);
        const rowsHtml = items.map(createHoldingCard).join("");
        showBulkEditModal(`선택 상품 예약 (${items.length}건)`, rowsHtml, {
                onSave: async (overlay) => {
                    const rows = overlay.querySelectorAll(".bulk-edit-card[data-id]");
                    const backups = [];
                    let failCount = 0;
                    for (const row of rows) {
                        const id = row.dataset.id;
                        const item = state.selectedItems.get(id);
                        // 거래처/단가를 입력 시점에 따로 받아서(2026-08-24) "거래처명 단가원"
                        // 형태로 합쳐 저장 — 예약현황/타창고매출현황 둘 다 이 문자열을
                        // clientPrefix/parseUnitPrice로 다시 갈라 거래처·단가 열에 보여준다.
                        const client = row.querySelector(".hold-client")?.value || "";
                        const price = row.querySelector(".hold-price")?.value;
                        const combinedClient = buildClientWithDetails(client, price !== "" ? price : null, null);
                        // 담당자 안 고르면 "소매" 처리(2026-08-24) — 미지정으로 남기지 않고
                        // 담당자 없는 소매 판매라는 뜻으로 명시적인 값을 넣는다.
                        const note = row.querySelector(".hold-note")?.value?.trim() || "소매";
                        const result = await holdingData(
                            item,
                            Number(row.querySelector(".hold-qty")?.value),
                            row.querySelector(".hold-releaseDate")?.value,
                            note,
                            combinedClient,
                            true
                        );
                        if (result) backups.push(result); else failCount++;
                    }
                    if (backups.length > 0) {
                        pushUndo({ type: "bulk-reservation", ids: backups.map(b => b.reservationId) });
                    }
                    state.selectedItems.clear();
                    state.crudData = null;
                    reportBulkResult("예약", backups.length, failCount);
                    await fetchAllData();
                },
            });
            return;
    }

    // 이동 버튼(2026-09-04, 관리자+8001 테스트 기능) — 선택한 행을 수량/배차자/
    // 이동창고/담당자/매출처만 입력받아 warehouse_moves에 기록한다(2026-09-04
    // 사용자 지정: 이 5개 외 나머지는 창고이동 탭에서 직접 수정). 평중만 예외로
    // 재고장의 item.평중을 그대로 자동 반영(사용자 입력 아님). 실재고 차감/예약과는
    // 무관 — 창고이동 탭에서 조회용으로만 쌓인다(시트 연동/자동예약은 나중 이야기).
    if (e.target.classList.contains("move-btn")) {
        if (!hasWarehouseMovesAccess()) return;
        if (state.selectedItems.size === 0) { showError("이동할 상품을 선택하세요."); return; }
        const ids = [...state.selectedItems.keys()];
        const items = ids.map(id => state.allData.find(v => v.id === id)).filter(Boolean);
        const rowsHtml = items.map(createMoveCard).join("");
        showBulkEditModal(`선택 상품 창고이동 (${items.length}건)`, rowsHtml, {
            onSave: async (overlay) => {
                const rows = overlay.querySelectorAll(".bulk-edit-card[data-id]");
                const user = getStoredUser();
                let successCount = 0, failCount = 0;
                for (const row of rows) {
                    const id = row.dataset.id;
                    const item = items.find(v => v.id === id);
                    const qty = Number(row.querySelector(".move-qty")?.value);
                    if (!item || !qty || qty <= 0) { failCount++; continue; }
                    const dispatcher = row.querySelector(".move-dispatcher")?.value || "";
                    // 배차자="새벽"은 무조건 다음날 이동이라 화면에 이동일자 선택란이
                    // 숨겨져 있음 — 그 경우 입력값 대신 다음날짜를 직접 계산해서 쓴다
                    // (2026-09-04 사용자 지정). 그 외엔 선택란에 입력된 값(기본 내일) 그대로.
                    const moveDate = dispatcher === "새벽"
                        ? new Date(Date.now() + 86400000).toISOString().slice(0, 10)
                        : row.querySelector(".move-date")?.value || "";
                    try {
                        const res = await createWarehouseMove({
                            pk: item.id,
                            상품명: item.상품명, 브랜드: item.브랜드, 등급: item.등급, ESTNO: item.ESTNO,
                            BL: item.BL, 창고: item.창고,
                            // 이동 수량만큼 예약도 같이 잡을 때(2026-09-04) 재고 매칭에
                            // 필요한 나머지 2개 — create_reservation이 상품명~창고까지 6개에
                            // 이 둘까지 정확히 일치해야 재고 행을 정확히 1건 찾는다.
                            상태: item.상태 || "", 유통기한: item.유통기한 || "",
                            수량: qty,
                            배차자: dispatcher,
                            이동일자: moveDate,
                            이동창고: row.querySelector(".move-warehouse")?.value || "",
                            담당자: row.querySelector(".move-manager")?.value || "",
                            매출처: row.querySelector(".move-client")?.value?.trim() || "",
                            평중: item.평중 || null,
                            등록자: user?.이름 || "",
                        });
                        // 되돌리기(Ctrl+Z) 기록 누락 버그 수정(2026-09-16) — 창고이동
                        // "추가"(수동, createWarehouseMoveManual)만 pushUndo를 남기고
                        // 이 일반 등록 경로는 빠져있어서 등록 직후 되돌리기가 안 먹혔음.
                        // deleteWarehouseMove가 연동 예약까지 같이 취소해주므로 같은
                        // "warehouse-move-created" 타입을 그대로 재사용.
                        if (res?.id) pushUndo({ type: "warehouse-move-created", id: res.id });
                        successCount++;
                    } catch (err) {
                        failCount++;
                    }
                }
                state.selectedItems.clear();
                state.crudData = null;
                reportBulkResult("창고이동 등록", successCount, failCount);
                renderTable();
                renderSelectData();
                renderMovesTab();
            },
        });
        return;
    }

    // 업데이트/예약현황/타창고매출현황/전략단가 탭 — 재고장 표와 서로 배타적으로
    // 토글(2026-08-18, sales.html·price.html을 별도 페이지 대신 탭으로 통합하면서
    // 탭 개수가 2→4로 늘어 페어별 토글 대신 공용 switchTab으로 정리).
    if (e.target.classList.contains("changes-tab-btn")) { switchTab("changes-tab-btn", ".changes-container", renderChangesTab); return; }
    if (e.target.classList.contains("reservations-tab-btn")) { switchTab("reservations-tab-btn", ".reservations-container", renderReservationsTab); return; }
    if (e.target.classList.contains("sales-tab-btn")) { switchTab("sales-tab-btn", ".sales-container", renderSalesTab); return; }
    if (e.target.classList.contains("moves-tab-btn")) { switchTab("moves-tab-btn", ".moves-container", renderMovesTab); return; }
    if (e.target.classList.contains("price-tab-btn")) { switchTab("price-tab-btn", ".price-container", renderPriceTab); return; }
    if (e.target.classList.contains("order-sheet-tab-btn")) { switchTab("order-sheet-tab-btn", ".order-sheet-container", renderOrderSheetTab); return; }
    if (e.target.classList.contains("crawling-tab-btn")) { switchTab("crawling-tab-btn", ".crawling-container", renderCrawlingTab); return; }
    if (e.target.classList.contains("manual-tab-btn")) { switchTab("manual-tab-btn", ".manual-container", renderManualTab); return; }
    if (e.target.classList.contains("notify-bell-btn")) {
        document.querySelector(".login-popover")?.classList.remove("open");
        document.querySelector(".login-btn")?.classList.remove("active");
        switchTab("notify-bell-btn", ".notify-container", renderNotifyTab);
        return;
    }
    // 크롤링 탭 — 유령 데이터(수기 입력, 수집일 없음) 행 직접 삭제(2026-09-16)
    if (e.target.classList.contains("ghost-delete-btn")) {
        (async () => {
            const { id, table } = e.target.dataset;
            if (!await showConfirm("이 유령 데이터를 삭제할까요?\n크롤에도 안 잡히고 되돌릴 수 없습니다.")) return;
            try {
                await deleteGhostInventoryRow(id, table);
                showToast("✓ 삭제 완료");
                renderCrawlingTab();
            } catch (err) {
                showError(err.message || "삭제에 실패했습니다.");
            }
        })();
        return;
    }

    // 예약 현황 탭 — 출고일 필터 해제
    if (e.target.classList.contains("reservations-date-filter-clear")) {
        state.reservationsDateFilter = "";
        renderReservationsTab();
        return;
    }

    // 발주장 탭 — 출고일 해제(오늘로 복귀, 2026-12-08)
    if (e.target.classList.contains("order-sheet-date-filter-clear")) {
        state.orderSheetDateFilter = "";
        renderOrderSheetTab();
        return;
    }

    // 타창고매출현황 탭 — 출고일 필터 해제(오늘로 복귀)
    if (e.target.classList.contains("sales-date-filter-clear")) {
        state.salesDateFilter = "";
        renderSalesTab();
        return;
    }

    // 창고이동 탭 — 등록일 필터 해제(2026-09-04)
    if (e.target.classList.contains("moves-date-filter-clear")) {
        state.movesDateFilter = "";
        renderMovesTab(true);
        return;
    }

    // 예약 현황 탭 — 예약변경(수량/출고일/거래처를 한 모달에서 같이 수정, 2026-08-14).
    // sales.html(data-sales="1")에서는 거래처 대신 거래처명+단가+중량으로 나눠 받고,
    // 저장 시 "거래처명 단가원 중량kg" 형태로 다시 합쳐서 거래처 필드에 저장한다.
    if (e.target.classList.contains("edit-reservation-btn")) {
        const id = e.target.dataset.id;
        const showPrice = e.target.dataset.sales === "1";
        const canRemark = e.target.dataset.canRemark === "1";
        const rawClient = e.target.dataset.client || "";

        const current = {
            수량: Number(e.target.dataset.qty || 0),
            출고일: e.target.dataset.release || "",
            거래처: rawClient,
            거래처명: clientPrefix(rawClient),
            단가: parseUnitPrice(rawClient) ?? "",
            중량: parseWeight(rawClient) ?? "",
            비고: e.target.dataset.remark || "",
        };
        const result = await showEditReservationModal(current, { showPrice, canRemark });
        if (!result) return;
        if (!Number.isInteger(result.수량) || result.수량 <= 0) { showError("올바른 수량을 입력하세요."); return; }

        const newClient = showPrice ? buildClientWithDetails(result.거래처명, result.단가, result.중량) : result.거래처;

        const fields = {};
        const prev = {};
        if (result.수량 !== current.수량) { fields.수량 = result.수량; prev.수량 = current.수량; }
        if (result.출고일 !== current.출고일) { fields.출고일 = result.출고일; prev.출고일 = current.출고일; }
        if (newClient !== rawClient) { fields.거래처 = newClient; prev.거래처 = rawClient; }
        if (showPrice && canRemark && result.비고 !== current.비고) { fields.비고 = result.비고; prev.비고 = current.비고; }
        if (Object.keys(fields).length === 0) return;

        // showPrice(=sales.html)면 outbound 항목 — 출고일을 오늘이 아닌 날짜로
        // 바꾸면 서버가 자동으로 예약 테이블로 다시 옮긴다(update_outbound 안에서 처리).
        try {
            if (showPrice) await updateOutbound(id, fields); else await updateReservation(id, fields);
            pushUndo({ type: showPrice ? "outbound-fields" : "reservation-fields", id, prev });
            _logActivity(showPrice ? "outbound" : "reservation", id, "수정", prev, fields, `${Object.keys(fields).join(", ")} 변경`);
            showToast("✓ 변경됨");
            refreshReservationViews();
            fetchAllData();
        } catch (err) {
            const msg = err.message || "변경에 실패했습니다.";
            // 예약 수량 초과 등 놓치면 안 되는 안내는 토스트(자동으로 사라짐) 대신
            // 팝업으로(2026-08-18, "예약보다 많이 출고 늘리면 알려달라"는 요청).
            if (showPrice && msg.includes("예약 수량")) await showAlertModal(msg); else showError(msg);
        }
        return;
    }

    // 전략단가 모바일 카드 — 수정/삭제(2026-08-19). 데스크톱은 더블클릭으로 행을
    // 통째로 입력창으로 바꾸지만 카드는 탭이 더블클릭 인식이 안 좋아 모달로 대신.
    if (e.target.classList.contains("price-card-edit-btn")) {
        if (!hasPriceEditAccess()) return;
        const id = e.target.dataset.id;
        const original = state.filteredPrices.find(r => String(r.id) === id);
        if (!original) return;
        const result = await showEditPriceModal(original);
        if (!result) return;
        const changed = Object.keys(result).some(k => String(result[k] ?? "") !== String(original[k] ?? ""));
        if (!changed) return;
        try {
            await updatePrice(id, result);
            _logActivity("price", id, "수정", original, result, "단가표 수정");
            pushUndo({ type: "price-update", id, prevData: original });
            showToast("✓ 저장됨");
        } catch (err) {
            showError(err.message || "저장에 실패했습니다.");
        }
        renderPriceTab();
        return;
    }
    if (e.target.classList.contains("price-card-delete-btn")) {
        if (!hasPriceEditAccess()) return;
        const id = e.target.dataset.id;
        const original = state.filteredPrices.find(r => String(r.id) === id);
        if (!await showConfirm(`"${original?.품목 || "이 항목"}"을(를) 삭제합니다.\n계속하시겠습니까?`)) return;
        try {
            await deletePrice(id);
            _logActivity("price", id, "삭제", original, null, "단가표 삭제");
            pushUndo({ type: "price-delete", restoreData: original });
            showToast("✓ 삭제됨");
        } catch (err) {
            showError(err.message || "삭제에 실패했습니다.");
        }
        renderPriceTab();
        return;
    }

    // 예약 현황 탭 — 사용완료(입력한 수량만큼 수량 차감, 전량이면 종료 처리).
    // sales.html(data-sales="1")의 "출고완료"는 다른 동작 — outbound.status를
    // ACTIVE↔COMPLETED로 토글만 한다(수량 변경 없음). COMPLETED면 회색 배경 +
    // 맨 뒤 정렬 + 출고변경/출고취소 버튼 숨김, 다시 누르면 원상복구(2026-08-14).
    if (e.target.classList.contains("use-reservation-btn")) {
        const id = e.target.dataset.id;
        const isOutbound = e.target.dataset.sales === "1";
        if (isOutbound) {
            try {
                await toggleOutboundComplete(id);
                pushUndo({ type: "outbound-toggle-complete", id });
                _logActivity("outbound", id, "출고완료토글", null, null, "출고완료 상태 토글");
                renderSalesTab();
            } catch (err) {
                showError(err.message || "처리에 실패했습니다.");
            }
            return;
        }
        const maxQty = Number(e.target.dataset.qty || 0);
        const input = prompt(`사용 완료 수량을 입력하세요 (수량: ${maxQty})`, String(maxQty));
        if (input === null) return;
        const qty = Number(input);
        if (!Number.isInteger(qty) || qty <= 0) { showError("올바른 수량을 입력하세요."); return; }
        try {
            await useReservation(id, qty);
            pushUndo({ type: "reservation-used", id, prevQty: maxQty, wasFullUse: qty === maxQty });
            _logActivity("reservation", id, "사용완료", { 수량: maxQty }, { 사용수량: qty, 전량: qty === maxQty }, `${qty}개 사용완료`);
            showToast("✓ 사용 완료 처리됨");
            renderReservationsTab();
            fetchAllData();
        } catch (err) {
            showError(err.message || "처리에 실패했습니다.");
        }
        return;
    }

    // 예약 현황 탭 — 홀딩취소(수량 전체 취소). sales.html은 outbound 취소 —
    // 예약으로 되돌릴지 아예 삭제할지 선택 팝업을 띄운다(2026-08-18).
    if (e.target.classList.contains("cancel-reservation-btn")) {
        const id = e.target.dataset.id;
        const isOutbound = e.target.dataset.sales === "1";
        let deleteIt = false;
        if (isOutbound) {
            const choice = await showCancelOutboundModal();
            if (!choice) return;
            deleteIt = choice === "delete";
        } else {
            if (!await showConfirm("이 항목을 취소합니다.\n계속하시겠습니까?")) return;
        }
        // 되돌리기용 스냅샷 — 취소 직전에 미리 떠 있는 행 데이터에서 떼어둔다
        // (취소 후엔 목록에서 사라져서 다시 조회해도 못 찾음).
        const snap = state.filteredReservations.find(row => row.id === id);
        // 상태/유통기한도 같이 챙겨야 되돌리기(createReservation 재호출)의 재고
        // 매칭이 성공한다(2026-09-04) — 둘 중 하나라도 실재고와 다르면 매칭
        // 0건/여러 건으로 되돌리기가 조용히 실패했었다.
        const product = snap ? {
            상품명: snap.상품명, 브랜드: snap.브랜드, 등급: snap.등급, ESTNO: snap.ESTNO,
            BL: snap.BL, 창고: snap.창고, 수량: snap.수량, 거래처: snap.거래처,
            담당자: snap.담당자, 출고일: snap.출고일,
            상태: snap.상태 ?? "", 유통기한: snap.유통기한 ?? "", 평중: snap.평중 ?? 0,
        } : null;
        try {
            if (isOutbound) await cancelOutbound(id, deleteIt); else await cancelReservation(id);
            if (product) pushUndo({ type: isOutbound ? "outbound-cancelled" : "reservation-cancelled", product });
            _logActivity(
                isOutbound ? "outbound" : "reservation", id,
                isOutbound ? (deleteIt ? "출고삭제" : "출고취소") : "예약취소",
                product, null,
                isOutbound ? (deleteIt ? "삭제로 취소" : "예약으로 되돌림") : "예약 취소",
            );
            showToast("✓ 취소됨");
            refreshReservationViews();
            fetchAllData();
        } catch (err) {
            showError(err.message || "취소에 실패했습니다.");
        }
        return;
    }

    // 타창고매출현황 "취소 해제"(2026-09-07 사용자 요청 — 창고이동 탭 취소
    // 체크 해제와 동일한 개념). 되돌리기용 undo는 다시 취소(삭제 방식)로.
    if (e.target.classList.contains("reactivate-outbound-btn")) {
        const id = e.target.dataset.id;
        try {
            await reactivateOutbound(id);
            pushUndo({ type: "outbound-reactivated", id });
            _logActivity("outbound", id, "취소해제", null, null, "출고취소 되돌림");
            showToast("✓ 취소 해제됨");
            refreshReservationViews();
            fetchAllData();
        } catch (err) {
            showError(err.message || "취소 해제에 실패했습니다.");
        }
        return;
    }

    // 예약 현황 탭 — 출고등록(2026-08-24 재설계: outbound로 안 옮기고 예약
    // 수량 중 일부/전체의 출고일자만 지정 — 실제 이동은 출고일이 오늘이 됐을 때
    // migrate_due_reservations_to_outbound가 자동으로 처리).
    if (e.target.classList.contains("register-outbound-btn")) {
        const id = e.target.dataset.id;
        const maxQty = Number(e.target.dataset.qty || 0);
        const result = await showRegisterOutboundModal({ 수량: maxQty });
        if (!result) return;
        const prev = state.filteredReservations.find(row => row.id === id);
        try {
            const res = await registerOutboundFromReservation(id, result);
            if (res?.id === id) {
                // 전체 등록 — 그 행의 출고일(+거래처)만 바뀜, 그대로 되돌리기 가능.
                pushUndo({ type: "reservation-fields", id, prev: { 출고일: prev?.출고일 ?? "", 거래처: prev?.거래처 ?? "" } });
            } else if (res?.id) {
                // 부분 등록 — 새 예약 행이 갈라져 나옴, 되돌리려면 그 행을 취소하고
                // 원래 행 수량을 복구해야 함.
                pushUndo({ type: "outbound-register-split", newId: res.id, originalId: id, splitQty: result.수량, prevQty: maxQty });
            }
            _logActivity("reservation", id, "출고등록", { 수량: maxQty }, { ...result, newId: res?.id }, `${result.수량}개 출고등록`);
            showToast("✓ 출고등록됨");
            renderReservationsTab();
            fetchAllData();
        } catch (err) {
            showError(err.message || "출고등록에 실패했습니다.");
        }
        return;
    }

    // 예약현황 "이동" 버튼(2026-09-04, 관리자+8001 테스트 기능) — 예약 수량 중
    // 일부/전체를 창고이동으로 등록. 담당자/거래처는 예약 값 그대로 서버가
    // 채우므로 여기선 수량/배차자/이동일자/이동창고만 받는다.
    if (e.target.classList.contains("move-from-reservation-btn")) {
        const id = e.target.dataset.id;
        const maxQty = Number(e.target.dataset.qty || 0);
        const result = await showMoveToWarehouseModal({ 수량: maxQty });
        if (!result) return;
        // 배차자="새벽"은 무조건 다음날 이동(2026-09-04 사용자 재확인) — 모달은
        // 이동일자를 빈 값으로 넘기므로(선택란 자체가 숨겨짐) 여기서 계산해서 채운다.
        // 재고장 "이동" 버튼(move-btn) 핸들러와 동일한 계산.
        if (result.배차자 === "새벽") {
            result.이동일자 = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        }
        try {
            await createWarehouseMoveFromReservation(id, { ...result, 등록자: getStoredUser()?.이름 || "" });
            showToast("✓ 창고이동 등록됨");
            renderReservationsTab();
            renderMovesTab();
        } catch (err) {
            showError(err.message || "창고이동 등록에 실패했습니다.");
        }
        return;
    }

    // 예약/출고 현황 — 전달사항 보기/수정(2026-08-14, "!" 버튼).
    if (e.target.classList.contains("reservation-note-btn")) {
        const id = e.target.dataset.id;
        const isOutbound = e.target.dataset.sales === "1";
        const current = e.target.dataset.note || "";
        const canEditNote = e.target.dataset.canEditNote === "1";
        const result = await showNoteModal(current, canEditNote);
        if (result === null || result === current) return;
        try {
            if (isOutbound) await updateOutbound(id, { 전달사항: result }); else await updateReservation(id, { 전달사항: result });
            pushUndo({ type: isOutbound ? "outbound-note" : "reservation-note", id, prevNote: current });
            _logActivity(isOutbound ? "outbound" : "reservation", id, "전달사항수정", { 전달사항: current }, { 전달사항: result });
            showToast("✓ 전달사항 저장됨");
            refreshReservationViews();
        } catch (err) {
            showError(err.message || "저장에 실패했습니다.");
        }
        return;
    }

    // 다운로드 — 예약현황/타창고매출현황/전략단가/업데이트 탭이 열려 있으면 그
    // 탭의(검색/필터 적용된) 데이터를 내려받고, 아니면 기존대로 재고장 표
    // (state.filteredData)를 내려받는다(2026-08-18, 페이지 구분 대신 컨테이너
    // 표시 여부로 판단 — 업데이트 탭은 2026-08-20에 자체 다운로드 버튼을 없애고
    // 이 헤더 버튼 하나로 통합). 모바일에서는 exportTable이 같은 헤더/행 데이터를
    // CSV 대신 표 이미지로 내려받는다(양식은 엑셀과 동일, 파일 형식만 이미지).
    if (e.target.classList.contains("main-download-btn")) {
        // 창고명 화면 표시 축약(WH_DISPLAY_NAME, table.js)이 엑셀/이미지 다운로드엔
        // 반영 안 돼서 CH 같은 원본 코드가 그대로 나가던 문제(2026-09-08 사용자
        // 리포트) — 다운로드용 행을 만들 때도 동일하게 치환.
        const whName = (w) => WH_DISPLAY_NAME[w] ?? w;
        const reservationsOpen = document.querySelector(".reservations-container")?.style.display === "";
        const salesOpen = document.querySelector(".sales-container")?.style.display === "";
        const priceOpen = document.querySelector(".price-container")?.style.display === "";
        const changesOpen = document.querySelector(".changes-container")?.style.display === "";
        const movesOpen = document.querySelector(".moves-container")?.style.display === "";

        if (movesOpen) {
            const headers = ["재고", "비고", "배차자", "품목", "브랜드", "등급", "EST", "수량", "BL/매입처", "출고창고", "이동창고", "실중량", "담당자", "매출처", "수정사항", "평중", "총중량", "처리", "취소"];
            const rows = state.filteredMoves.map(r => {
                const 평중 = Number(r.평중) || 0;
                const 총중량 = 평중 ? Math.round((Number(r.수량) || 0) * 평중 * 100) / 100 : "";
                const qty = r.수량내림 && r.원수량 ? r.원수량 : r.수량;
                const remark = r.수량내림 && r.비고 ? r.비고 : (r.비고 || "");
                return [
                    r.재고 ? "✓" : "", remark, r.배차자, r.상품명, r.브랜드, r.등급, r.ESTNO,
                    qty, r.BL || r.매입처, whName(r.창고), whName(r.이동창고), r.실중량, r.담당자,
                    r.매출처, r.수정사항, r.평중, 총중량, r.처리 ? "✓" : "", r.취소 ? "✓" : "",
                ];
            });
            await exportTable("창고이동", headers, rows);
            return;
        }

        if (changesOpen) {
            const headers = ["구분", "상품명", "브랜드", "등급", "ESTNO", "어제재고", "오늘재고", "BL", "창고", "업데이트 시각"];
            const rows = getChangesTabRows().map(item => [
                item.changed_fields === "__NEW__" ? "신규" : "변경",
                item.상품명, item.브랜드, item.등급, item.ESTNO,
                item._prevQty, item.재고, item.BL, whName(item.창고), String(item.updated_at ?? "").replace("T", " ").slice(0, 16),
            ]);
            await exportTable("업데이트", headers, rows);
            return;
        }

        if (priceOpen) {
            const choice = await showPriceExportModal();
            if (!choice) return;
            const headers = ["분류", "브랜드", "품목", "등급/포장", "EST", "창고/비고", "평중"];
            if (choice.도매가) headers.push("도매가");
            if (choice.전략가) headers.push("전략가");
            const rows = state.filteredPrices.map(r => {
                const row = [r.분류, r.브랜드, r.품목, r["등급/포장"], r.EST, r["창고/비고"], r.평중 ?? ""];
                if (choice.도매가) row.push(r.도매가 ?? "");
                if (choice.전략가) row.push(r.전략가 ?? "");
                return row;
            });
            await exportTable("단가표", headers, rows);
            return;
        }

        if (reservationsOpen || salesOpen) {
            if (salesOpen) {
                const headers = ["담당자", "상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "수량", "거래처", "비고", "단가", "중량", "총금액", "출고일", "상태"];
                const rows = state.filteredReservations.map(r => {
                    const unitPrice = parseUnitPrice(r.거래처);
                    const weight = parseWeight(r.거래처);
                    const total = (unitPrice !== null && weight !== null) ? Math.round(unitPrice * weight) : "";
                    // 내림(수량내림)된 행은 실제 DB 수량이 0이라 그대로 내려받으면 0으로
                    // 찍힘 — 화면 표시(qtyDisplay)와 동일하게 원수량으로 대체(2026-08-25).
                    const qty = r.수량내림 && r.원수량 ? r.원수량 : r.수량;
                    return [
                        r.담당자 || "", r.상품명, r.브랜드, r.등급, r.ESTNO, r.BL, whName(r.창고), qty,
                        clientPrefix(r.거래처), r.비고 || "", unitPrice ?? "", weight ?? "",
                        total, r.출고일, r.status === "COMPLETED" ? "출고완료" : "",
                    ];
                });
                await exportTable("타창고매출현황", headers, rows);
            } else {
                const headers = ["담당자", "상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "수량", "실재고", "가용재고", "거래처", "단가", "예약일", "출고일"];
                const rows = state.filteredReservations.map(r => [
                    r.담당자 || "", r.상품명, r.브랜드, r.등급, r.ESTNO, r.BL, whName(r.창고), r.수량,
                    r.재고, r.가용재고 ?? "", clientPrefix(r.거래처), parseUnitPrice(r.거래처) ?? "", r.홀딩일자, r.출고일,
                ]);
                await exportTable("예약현황", headers, rows);
            }
            return;
        }

        const headers = ["상품명", "브랜드", "등급", "ESTNO", "재고", "예약", "가용", "BL", "창고", "유통기한", "평중", "비고"];
        const rows = state.filteredData.map(item => [
            item.상품명, item.브랜드, item.등급, item.ESTNO, item.재고,
            item.예약수량 || "", item.가용재고 ?? "", item.BL, whName(item.창고),
            item.유통기한, item.평중, item.메모,
        ]);
        await exportTable("재고", headers, rows);
        return;
    }

    // 전체 취소
    if (e.target.classList.contains("clear-btn")) {
        state.selectedItems.clear();
        state.crudData = null;
        dom.container?.classList.remove("active");
        if (dom.sideBox) dom.sideBox.innerHTML = "";
        renderTable();
        renderSelectData();
        return;
    }

    // 개별 취소 (인라인 수정행 / 홀딩 입력행 닫기)
    if (e.target.classList.contains("cancel-btn")) {
        const id = e.target.dataset.id;
        state.selectedItems.delete(id);

        if (state.selectedItems.size === 0) {
            state.crudData = null;
            dom.container?.classList.remove("active");
            if (dom.sideBox) dom.sideBox.innerHTML = "";
        }

        renderTable();
        renderSelectData();
        return;
    }

    // 개별 수정
    if (e.target.classList.contains("select-update-btn")) {
        const id = e.target.dataset.id;
        const item = state.selectedItems.get(id);
        const name     = document.querySelector(`.update-name[data-id="${id}"]`)?.value;
        const brand    = document.querySelector(`.update-brand[data-id="${id}"]`)?.value;
        const grade    = document.querySelector(`.update-grade[data-id="${id}"]`)?.value;
        const estNo    = document.querySelector(`.update-estNo[data-id="${id}"]`)?.value;
        const qty      = document.querySelector(`.update-qty[data-id="${id}"]`)?.value;
        const bl       = document.querySelector(`.update-bl[data-id="${id}"]`)?.value;
        const warehouse = document.querySelector(`.update-warehouse[data-id="${id}"]`)?.value;
        const dueDate  = toDotDate(document.querySelector(`.update-dueDate[data-id="${id}"]`)?.value);
        const weight   = document.querySelector(`.update-weight[data-id="${id}"]`)?.value;
        const releaseDate = document.querySelector(`.update-releaseDate[data-id="${id}"]`)?.value;
        const holding  = document.querySelector(`.update-holding[data-id="${id}"]`)?.value;
        const dataState = document.querySelector(`.update-state[data-id="${id}"]`)?.value;
        const memo     = document.querySelector(`.update-memo[data-id="${id}"]`)?.value || "";

        // fetchAllData가 updateData 내부에서 실행되기 전에 선택 해제 → 체크박스 즉시 해제
        state.selectedItems.delete(id);

        const result = await updateData(item, null, name, brand, grade, estNo, qty, bl, warehouse, dueDate, weight, releaseDate, holding, dataState, memo);
        if (!result) { state.selectedItems.set(id, item); return; }

        state.flashIds.add(result.id);
        if (state.selectedItems.size === 0) state.crudData = null;
        renderTable();
        renderSelectData();

        showToast("✓ 수정 완료");
        setTimeout(() => { state.flashIds.delete(result.id); renderTable(); }, 1500);
        return;
    }

    // 개별 홀딩
    if (e.target.classList.contains("select-holding-btn")) {
        const id = e.target.dataset.id;
        const item = state.selectedItems.get(id);
        const qty    = document.querySelector(`.hold-qty[data-id="${id}"]`)?.value;
        const date   = document.querySelector(`.hold-releaseDate[data-id="${id}"]`)?.value;
        const note   = document.querySelector(`.hold-note[data-id="${id}"]`)?.value;
        const memo   = document.querySelector(`.hold-memo[data-id="${id}"]`)?.value || "";

        // fetchAllData가 holdingData 내부에서 실행되기 전에 선택 해제 → 체크박스 즉시 해제
        state.selectedItems.delete(id);

        const result = await holdingData(item, Number(qty), date, note, memo);
        if (!result) { state.selectedItems.set(id, item); return; }

        // 예약은 새 행을 안 만들고 원본 행의 예약/가용 숫자만 바뀌므로, 원본 행 자체를 깜빡인다
        state.flashIds.add(id);
        if (state.selectedItems.size === 0) state.crudData = null;
        renderTable();
        renderSelectData();

        showToast("✓ 예약 완료");
        setTimeout(() => { state.flashIds.delete(id); renderTable(); }, 1500);
        return;
    }

    // 개별 삭제
    if (e.target.classList.contains("select-delete-btn")) {
        const id = e.target.dataset.id;
        const item = state.allData.find(v => v.id === id);
        if (!item) { showError("데이터를 찾을 수 없습니다."); return; }
        if (!await showConfirm("해당 항목을 삭제합니다.\n계속하시겠습니까?")) return;

        await deleteItem(item);

        state.selectedItems.delete(id);
        showToast("✓ 삭제 완료");
        renderAll();
        return;
    }

    // 전체 수정
    if (e.target.classList.contains("all-update-btn")) {
        const rows = document.querySelectorAll("tr.update-row-edit[data-id]");
        const backups = [];
        for (const row of rows) {
            const id = row.dataset.id;
            const item = state.allData.find(v => v.id === id);
            const result = await updateData(
                item, id,
                row.querySelector(".update-name")?.value,
                row.querySelector(".update-brand")?.value,
                row.querySelector(".update-grade")?.value,
                row.querySelector(".update-estNo")?.value,
                row.querySelector(".update-qty")?.value,
                row.querySelector(".update-bl")?.value,
                row.querySelector(".update-warehouse")?.value,
                toDotDate(row.querySelector(".update-dueDate")?.value),
                row.querySelector(".update-weight")?.value,
                row.querySelector(".update-releaseDate")?.value,
                row.querySelector(".update-holding")?.value,
                row.querySelector(".update-state")?.value,
                row.querySelector(".update-memo")?.value || "",
                true  // noUndo — 전체 undo는 아래 pushUndo(bulk-update)로 처리
            );
            if (result) backups.push(result);
        }
        if (backups.length > 0) {
            pushUndo({ type: "bulk-update", backups: backups.map(b => ({ id: b.rawId, prevData: b.prevData, azy: b.azy })) });
        }
        state.selectedItems.clear();
        state.crudData = null;
        showToast("✓ 수정 완료");
        await fetchAllData();
        return;
    }

    // 전체 홀딩
    if (e.target.classList.contains("all-holding-btn")) {
        const rows = document.querySelectorAll("tr.holding-insert-row[data-id]");
        const backups = [];
        for (const row of rows) {
            const id = row.dataset.id;
            const item = state.selectedItems.get(id);
            const result = await holdingData(
                item,
                Number(row.querySelector(".hold-qty")?.value),
                row.querySelector(".hold-releaseDate")?.value,
                row.querySelector(".hold-note")?.value,
                row.querySelector(".hold-memo")?.value || "",
                true  // noUndo — 전체 undo는 아래 pushUndo(bulk-holding)로 처리
            );
            if (result) backups.push(result);
        }
        if (backups.length > 0) {
            pushUndo({ type: "bulk-reservation", ids: backups.map(b => b.reservationId) });
        }
        state.selectedItems.clear();
        state.crudData = null;
        showToast("✓ 예약 완료");
        await fetchAllData();
        return;
    }

    // 전체 삭제
    if (e.target.classList.contains("all-delete-btn")) {
        const count = state.selectedItems.size;
        if (!await showConfirm(`선택한 ${count}건을 삭제합니다.\n계속하시겠습니까?`)) return;
        try {
            const backups = [];
            for (const [, item] of state.selectedItems) {
                backups.push({ ...item });
                await deleteItem(item, true, true);  // noUndo=true, noFetch=true (마지막에 한 번만)
            }
            pushUndo({ type: "bulk-delete", items: backups.map(b => ({
                azy: b.raw?._source === "azy",
                data: {
                    상품명: b.name || "",
                    브랜드: b.brand || "",
                    등급: b.grade || "",
                    ESTNO: b.estNo || "",
                    재고: b.qty || 0,
                    BL: b.bl || "",
                    창고: b.warehouse || "",
                    유통기한: b.dueDate || "",
                    평중: b.weight || 0,
                    출고일: b.releaseDate || "",
                    홀딩: b.holding || "",
                    상태: b.dataState || "",
                    메모: b.memo || "",
                },
            })) });
            state.selectedItems.clear();
            await fetchAllData();
            showToast("✓ 삭제 완료");
            renderAll();
        } catch (err) {
            console.error("전체 삭제 실패:", err);
            showError("삭제 중 오류가 발생했습니다: " + err.message);
        }
        return;
    }

    // 되돌리기 — 예약/출고 현황 탭 관련 작업(2026-08-18)도 되돌릴 수 있게 되면서,
    // 메인 테이블뿐 아니라 예약/출고 탭도 같이 새로고침해야 결과가 바로 보인다.
    if (e.target.classList.contains("rollback-btn")) {
        await undoLastAction();
        state.selectedItems.clear();
        state.crudData = null;
        await fetchAllData();
        renderChangesTab();
        await refreshReservationViews();
        await renderPriceTab();
        await renderOrderSheetTab();
        await renderMovesTab();
        return;
    }

}
