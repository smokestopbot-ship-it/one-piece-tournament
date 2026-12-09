// Shop name, event name, and site live here.
// Another card shop can change this file. The pairing rules stay the same.
window.GRAND_LINE_API = "";
window.GRAND_LINE = {
  shopName: "Toxic Slabs",
  shopUrl: "https://toxicslabstcg.com",
  eventName: "Toxic Gauntlet",
  kicker: "Wednesday locals"
};

(function applyShopChrome() {
  var shop = window.GRAND_LINE || {};
  var eventName = shop.eventName || "Locals";
  var kicker = shop.kicker || "Organized play";
  var shopUrl = shop.shopUrl || "";
  var host = "";
  try {
    host = shopUrl ? new URL(shopUrl).host.replace(/^www\./, "") : "";
  } catch (err) {
    host = "";
  }
  var title = document.getElementById("brandTitle");
  var kick = document.getElementById("brandKicker");
  var link = document.getElementById("brandShop");
  if (title) title.textContent = eventName;
  if (kick) kick.textContent = kicker;
  if (link) {
    link.textContent = host || shop.shopName || "";
    if (shopUrl) {
      link.href = shopUrl;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }
  var page = document.body && document.body.dataset.page;
  if (page === "desk") document.title = eventName + " · " + (shop.shopName || "Tournament desk");
  if (page === "signup") document.title = "Join " + eventName;
  var apple = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (apple) apple.setAttribute("content", eventName);
})();
