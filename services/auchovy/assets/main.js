const nav = document.getElementById("nav");
const year = document.getElementById("year");
const reveals = [...document.querySelectorAll("[data-reveal]")];

if (year) year.textContent = String(new Date().getFullYear());

const setScrolled = () => {
  nav.dataset.scrolled = String(window.scrollY > 8);
};

setScrolled();
window.addEventListener("scroll", setScrolled, { passive: true });

// 安装包的文件名随版本变化，构建时写不死，所以运行时向分发服务要一份列表。
// 取不到就不显示下载格，不留点不动的按钮。
const downloads = document.getElementById("downloads");
const dlNote = document.getElementById("dl-note");
const store = "https://store.auchovy.com";

function formatSize(bytes) {
  return bytes ? `${Math.round(bytes / 1024 / 1024)} MB` : "";
}

function newerVersion(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const x = a[index] || 0;
    const y = b[index] || 0;
    if (x !== y) return x > y ? left : right;
  }
  return left;
}

async function loadDownloads() {
  if (!downloads) return;

  const response = await fetch(`${store}/api/v1/apps/latest`, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) return;

  const releases = await response.json();
  if (!Array.isArray(releases)) return;

  for (const cell of downloads.querySelectorAll("[data-download]")) {
    const release = releases.find((item) => item.platform === cell.dataset.download);
    if (!release) continue;
    cell.href = release.url;
    cell.querySelector(".dl-size").textContent = formatSize(release.size);
    cell.hidden = false;
  }

  if (!downloads.querySelector(".dl:not([hidden])")) return;

  downloads.hidden = false;

  if (dlNote) {
    dlNote.textContent = `最新版本 ${releases.reduce((best, item) => newerVersion(best, item.version), releases[0].version)}`;
    dlNote.hidden = false;
  }
}

loadDownloads().catch(() => {});

// 卡片按行错开一点，reveal 看起来像被"扫"出来，而不是整块弹出来。
reveals.forEach((el, index) => {
  el.style.setProperty("--delay", `${Math.min(index % 3, 2) * 70}ms`);
});

if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches && "IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in");
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -12% 0px", threshold: 0.15 },
  );

  reveals.forEach((el) => observer.observe(el));
} else {
  reveals.forEach((el) => el.classList.add("is-in"));
}
