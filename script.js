// Keep the footer year current. Everything else works without JavaScript.
const year = document.getElementById("year");
if (year) year.textContent = String(new Date().getFullYear());
