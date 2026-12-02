// 크리스마스 이스터에그(2026-12-02) — 검색창에 "산타"/"santa"/"메리크리스마스" 입력 시
// 산타 썰매가 화면을 가로지르며 선물을 떨어뜨림. 테마 끝나면 <script> 한 줄만 지우면 됨.
const TRIGGERS = ["산타", "santa", "메리크리스마스", "merrychristmas"];
let flying = false;

function fly() {
    if (flying) return;
    flying = true;
    const sled = document.createElement("div");
    sled.className = "xmas-sled";
    sled.textContent = "🦌🦌🛷🎅";
    document.body.appendChild(sled);

    const msg = document.createElement("div");
    msg.className = "xmas-msg";
    msg.textContent = "🎄 Merry Christmas! 🎁";
    document.body.appendChild(msg);

    // 썰매 지나가는 동안 선물·별 떨어뜨리기
    const drops = ["🎁", "⭐", "🍬", "❄️", "🧦", "🍪"];
    const timer = setInterval(() => {
        const r = sled.getBoundingClientRect();
        const d = document.createElement("div");
        d.className = "xmas-drop";
        d.textContent = drops[Math.floor(Math.random() * drops.length)];
        d.style.left = (r.left + r.width * 0.6) + "px";
        d.style.top = (r.bottom - 10) + "px";
        document.body.appendChild(d);
        setTimeout(() => d.remove(), 2200);
    }, 180);

    setTimeout(() => {
        clearInterval(timer);
        sled.remove();
        msg.remove();
        flying = false;
    }, 5000);
}

document.getElementById("searchInput")?.addEventListener("input", (e) => {
    const v = e.target.value.replace(/\s/g, "").toLowerCase();
    if (TRIGGERS.some((t) => v.includes(t))) fly();
});
