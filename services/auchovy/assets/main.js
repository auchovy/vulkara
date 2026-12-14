const nav = document.getElementById("nav");
const year = document.getElementById("year");
const reveals = [...document.querySelectorAll("[data-reveal]")];

if (year) year.textContent = String(new Date().getFullYear());

const setScrolled = () => {
  nav.dataset.scrolled = String(window.scrollY > 8);
};

setScrolled();
window.addEventListener("scroll", setScrolled, { passive: true });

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
