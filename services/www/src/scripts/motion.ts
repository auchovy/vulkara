const reveals = document.querySelectorAll<HTMLElement>("[data-reveal]")
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches

if (reduce) {
  for (const element of reveals) element.classList.add("is-in")
} else {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add("is-in")
        observer.unobserve(entry.target)
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  )
  for (const element of reveals) observer.observe(element)
}

const head = document.querySelector<HTMLElement>(".site-head")
const syncHead = () => head?.classList.toggle("is-stuck", window.scrollY > 8)

syncHead()
addEventListener("scroll", syncHead, { passive: true })

// 哈希文件名不会变内容，交给 Service Worker 做缓存优先；HTML 始终保持联网更新。
if ("serviceWorker" in navigator) {
  const register = () => navigator.serviceWorker.register("/sw.js").catch(() => undefined)
  if (document.readyState === "complete") register()
  else addEventListener("load", register, { once: true })
}
