// Keep the footer year current. Everything else works without JavaScript.
const year = document.getElementById("year");
if (year) year.textContent = String(new Date().getFullYear());

// Order form: sends the request to the portfolio bot's API, the bot forwards it to Telegram.
const ORDER_API = location.hostname === "127.0.0.1"
  ? "http://127.0.0.1:8081/api/order"
  : "https://104-245-245-147.sslip.io:8443/portfolio/api/order";
const FIELD_ERRORS = {
  name: "Напишите, как к вам обращаться.",
  contact: "Оставьте контакт: Telegram (@username), телефон или e-mail.",
  message: "Опишите задачу хотя бы парой фраз.",
};
const form = document.getElementById("order-form");

function showError(text) {
  const box = document.getElementById("order-error");
  box.textContent = text;
  box.hidden = !text;
}

function invalidField(data) {
  for (const [name, limits] of Object.entries({ name: [2, 60], contact: [3, 100], message: [10, 2000] })) {
    const value = data[name].trim();
    if (value.length < limits[0] || value.length > limits[1]) return name;
  }
  return null;
}

if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    const bad = invalidField(data);
    if (bad) {
      form.elements[bad].setAttribute("aria-invalid", "true");
      form.elements[bad].focus();
      showError(FIELD_ERRORS[bad]);
      return;
    }
    showError("");
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    button.textContent = "Отправляю…";
    try {
      const response = await fetch(ORDER_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "Не получилось отправить заявку.");
      form.hidden = true;
      document.getElementById("order-done").hidden = false;
    } catch (error) {
      const text = error instanceof TypeError
        ? "Нет связи с сервером. Попробуйте ещё раз или напишите мне в Telegram."
        : error.message;
      showError(text);
    } finally {
      button.disabled = false;
      button.textContent = "Отправить заявку";
    }
  });
}
