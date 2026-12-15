// 에러 접수(2026-12-15) — 오른쪽 위 버튼. 재현 순서(2단계 이상)·실제 결과·기대 결과 필수,
// 화면·계정·시각·브라우저·최근 오류·화면 캡처는 자동 첨부. 접수 목록은 관리자만.
import { getStoredUser, hasAdminAccess } from "./login.js";
import { showToast, showError } from "./ui.js";

// 최근 오류 — JS 예외 + 화면에 뜬 빨간 오류 토스트(ui.js가 window.__azyErrors에 넣음)
window.__azyErrors = window.__azyErrors || [];
const pushErr = (msg) => { window.__azyErrors.push(`${new Date().toLocaleTimeString("ko-KR")} ${msg}`); window.__azyErrors.splice(0, window.__azyErrors.length - 20); };
window.addEventListener("error", e => pushErr(`[JS] ${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`));
window.addEventListener("unhandledrejection", e => pushErr(`[Promise] ${e.reason?.message || e.reason}`));

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const css = document.createElement("style");
css.textContent = `
.err-report-btn{position:fixed;top:6px;right:10px;z-index:9000;padding:4px 12px;border:1.5px solid #fecaca;border-radius:16px;background:#fef2f2;color:#b91c1c;font-weight:700;font-size:13px;cursor:pointer}
.err-report-btn:hover{background:#fee2e2}
body.logged-out .err-report-btn{display:none}
.err-overlay{position:fixed;inset:0;z-index:9500;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px}
.err-modal{background:#fff;color:#1f2937;border-radius:14px;width:min(640px,100%);max-height:90vh;overflow:auto;padding:20px;box-shadow:0 14px 34px rgba(15,23,42,.25)}
.err-modal h3{margin:0 0 12px}
.err-modal label{display:block;font-weight:700;font-size:13px;margin:10px 0 4px}
.err-modal label small{font-weight:400;color:#6b7280}
.err-modal textarea,.err-modal input,.err-modal select{width:100%;box-sizing:border-box;padding:8px;border:1px solid #d1d5db;border-radius:8px;font:inherit;font-size:14px}
.err-modal textarea{min-height:70px}
.err-auto{font-size:12px;color:#6b7280;background:#f9fafb;border-radius:8px;padding:8px;margin-top:10px;white-space:pre-wrap}
.err-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
.err-actions button,.err-tabs button{padding:7px 14px;border-radius:8px;border:1px solid #d1d5db;background:#fff;cursor:pointer;font-weight:700}
.err-actions .primary{background:#b91c1c;border-color:#b91c1c;color:#fff}
.err-tabs{display:flex;gap:6px;margin-bottom:12px}
.err-tabs .on{background:#1f2937;color:#fff;border-color:#1f2937}
.err-item{border:1px solid #e5e7eb;border-radius:10px;padding:10px;margin-bottom:8px}
.err-item.done{opacity:.55}
.err-item pre{white-space:pre-wrap;margin:4px 0;font:inherit;font-size:13px}
.err-item img{max-width:100%;border:1px solid #e5e7eb;border-radius:6px;margin-top:6px}
`;
document.head.appendChild(css);

const btn = document.createElement("button");
btn.className = "err-report-btn";
btn.type = "button";
btn.textContent = "🐞 에러 접수";
document.body.appendChild(btn);

btn.addEventListener("click", async () => {
    let shot = "";
    try {
        if (window.html2canvas) shot = (await window.html2canvas(document.body, { scale: 0.6, logging: false })).toDataURL("image/jpeg", 0.6);
    } catch { /* 캡처 실패해도 접수는 가능 */ }
    openModal(shot);
});

function openModal(shot) {
    const user = getStoredUser() || {};
    const isAdmin = hasAdminAccess(user.권한);
    const screen = decodeURIComponent(location.pathname.replace(/^\//, "")) || "warehouse";
    const env = `${navigator.userAgent}\n화면 크기 ${innerWidth}×${innerHeight}\n주소 ${location.href}`;
    const recent = window.__azyErrors.slice(-10).join("\n");

    const ov = document.createElement("div");
    ov.className = "err-overlay";
    ov.innerHTML = `<div class="err-modal">
        ${isAdmin ? `<div class="err-tabs"><button type="button" class="on" data-t="new">접수하기</button><button type="button" data-t="list">접수 목록</button></div>` : ""}
        <div class="err-new">
            <h3>🐞 에러 접수</h3>
            <label>재현 순서 <small>— 똑같이 따라 하면 에러가 나도록, 한 줄에 한 단계씩(2단계 이상)</small></label>
            <textarea class="er-steps" placeholder="1. 재고장에서 '알목심' 검색&#10;2. 오로라CS 행 체크&#10;3. 예약 버튼 → 수량 5 입력 → 저장"></textarea>
            <label>실제 결과 <small>— 무슨 일이 일어났나(에러 문구 그대로)</small></label>
            <textarea class="er-actual" placeholder="'가용재고 부족' 빨간 알림이 뜨고 예약이 안 됨"></textarea>
            <label>기대 결과 <small>— 원래 어떻게 돼야 하나</small></label>
            <textarea class="er-expected" placeholder="가용 10개라 5개 예약이 걸려야 함"></textarea>
            <label>대상 <small>— 품목·BL·거래처 등(선택)</small></label>
            <input class="er-target" placeholder="알목심 ONEYRICGU5192400 오로라CS">
            <label>빈도</label>
            <select class="er-freq"><option value="">선택</option><option>매번</option><option>가끔</option><option>한 번</option></select>
            <div class="err-auto">자동 첨부: ${esc(user.이름 || "비로그인")} · 화면 ${esc(screen)} · ${new Date().toLocaleString("ko-KR")}${shot ? " · 화면 캡처" : ""}${recent ? `\n최근 오류:\n${esc(recent)}` : ""}</div>
            <div class="err-actions"><button type="button" class="er-cancel">닫기</button><button type="button" class="primary er-submit">접수</button></div>
        </div>
        <div class="err-list" style="display:none"></div>
    </div>`;
    document.body.appendChild(ov);
    const $ = s => ov.querySelector(s);
    const close = () => ov.remove();
    $(".er-cancel").onclick = close;
    ov.addEventListener("mousedown", e => { if (e.target === ov) close(); });

    $(".er-submit").onclick = async () => {
        const steps = $(".er-steps").value.trim(), actual = $(".er-actual").value.trim(), expected = $(".er-expected").value.trim();
        const freq = $(".er-freq").value;
        if (steps.split("\n").filter(s => s.trim()).length < 2) return showError("재현 순서를 한 줄에 한 단계씩 2단계 이상 적어 주세요");
        if (!actual) return showError("실제 결과를 적어 주세요");
        if (!expected) return showError("기대 결과를 적어 주세요");
        if (!freq) return showError("빈도를 골라 주세요");
        $(".er-submit").disabled = true;
        try {
            const res = await fetch("/api/error_reports", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ user_id: user.id || "", user_name: user.이름 || "", 화면: screen, 빈도: freq, 대상: $(".er-target").value.trim(),
                    재현순서: steps, 실제결과: actual, 기대결과: expected, 최근오류: recent, 환경: env, 캡처: shot }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.detail || `접수 실패(${res.status})`);
            showToast("✓ 에러 접수됨");
            close();
        } catch (e) {
            showError(e.message);
            $(".er-submit").disabled = false;
        }
    };

    if (!isAdmin) return;
    ov.querySelectorAll(".err-tabs button").forEach(b => b.onclick = () => {
        ov.querySelectorAll(".err-tabs button").forEach(x => x.classList.toggle("on", x === b));
        $(".err-new").style.display = b.dataset.t === "new" ? "" : "none";
        $(".err-list").style.display = b.dataset.t === "list" ? "" : "none";
        if (b.dataset.t === "list") loadList($(".err-list"), user.id);
    });
}

async function loadList(el, uid) {
    el.innerHTML = "불러오는 중…";
    try {
        const res = await fetch(`/api/error_reports?user_id=${encodeURIComponent(uid)}`);
        if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.detail || `조회 실패(${res.status})`);
        const rows = (await res.json()).data;
        el.innerHTML = rows.length ? rows.map(r => `<div class="err-item ${r.status === "완료" ? "done" : ""}">
            <b>#${r.id}</b> ${esc(r.created_at)} · ${esc(r.user_name)} · ${esc(r.화면)} · ${esc(r.빈도)} ${r.대상 ? `· ${esc(r.대상)}` : ""}
            <label><input type="checkbox" class="er-done" data-id="${r.id}" ${r.status === "완료" ? "checked" : ""}> 처리 완료</label>
            <details><summary>${esc(r.실제결과).slice(0, 80)}</summary>
                <b>재현 순서</b><pre>${esc(r.재현순서)}</pre>
                <b>실제 결과</b><pre>${esc(r.실제결과)}</pre>
                <b>기대 결과</b><pre>${esc(r.기대결과)}</pre>
                ${r.최근오류 ? `<b>최근 오류</b><pre>${esc(r.최근오류)}</pre>` : ""}
                <b>환경</b><pre>${esc(r.환경)}</pre>
                ${r.캡처 ? `<img src="${esc(r.캡처)}" alt="접수 당시 화면">` : ""}
            </details></div>`).join("") : "접수된 에러가 없습니다.";
        el.querySelectorAll(".er-done").forEach(cb => cb.onchange = async () => {
            await fetch(`/api/error_reports/${cb.dataset.id}`, { method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ user_id: uid, status: cb.checked ? "완료" : "접수" }) });
            cb.closest(".err-item").classList.toggle("done", cb.checked);
        });
    } catch (e) {
        el.textContent = e.message;
    }
}
