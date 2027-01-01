/* Marks a features-page visit into the app so the first-visit redirect stays off. */
(function () {
  function mark() {
    try {
      localStorage.setItem("gather-visited-v1", "1");
    } catch (error) {
      /* private mode */
    }
  }

  function isAppLink(href) {
    if (!href) return false;
    if (href === "/" || href === "/index.html" || href === "/?app=1" || href === "/index.html?app=1") return true;
    return href.indexOf("/?app=1") === 0 || href.indexOf("/index.html?app=1") === 0;
  }

  document.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!link) return;
    var href = link.getAttribute("href") || "";
    if (isAppLink(href)) mark();
  }, true);
})();
