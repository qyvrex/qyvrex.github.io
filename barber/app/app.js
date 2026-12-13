// Запись в барбершоп. Три режима:
//  • Mini App в Telegram: данные бот передаёт в ссылке ?d=..., выбор уходит обратно через sendData;
//  • сайт (?site=1): свободное время и запись идут через API бота, клиенту Telegram не нужен;
//  • демо: если данных нет или API недоступен, всё работает на выдуманном расписании.
(() => {
  "use strict";

  const tg = window.Telegram && window.Telegram.WebApp;
  const inTelegram = Boolean(tg && tg.platform && tg.platform !== "unknown");
  const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  const params = new URLSearchParams(location.search);
  const API = location.hostname === "127.0.0.1"
    ? "http://127.0.0.1:8080/api"                 // локальная проверка
    : "https://104-245-245-147.sslip.io:8443/api"; // бот на VPS, HTTPS через Caddy
  const siteMode = !inTelegram && params.get("site") === "1";
  const PHONE_RE = /^\+?[\d\s\-()]{7,20}$/;
  const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

  // ---------- данные ----------
  function decode(raw) {
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((raw.length + 3) % 4);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function demoData() {
    const tz = 180; // Москва
    const today = shopNow(tz).date;
    const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));
    const masters = [["artem", "Артём", "топ-барбер", null], ["ilya", "Илья", "барбер", null],
                     ["mark", "Марк", "барбер", ["cut", "fade", "beard", "combo", "kids"]]];
    const busy = {};
    masters.forEach(([id], mi) => {
      busy[id] = {};
      days.forEach((d, di) => { // «случайные», но одинаковые при каждом открытии
        const taken = [];
        for (let s = 600; s < 1260; s += 60) if ((s / 30 + di * 7 + mi * 3) % 5 < 2) taken.push([s, s + 60]);
        busy[id][d] = taken;
      });
    });
    return {
      demo: true, shop: "Лезвие", user: "",
      services: [["cut", "Мужская стрижка", 1500, 60], ["fade", "Фейд", 1800, 60], ["beard", "Оформление бороды", 900, 30],
                 ["combo", "Стрижка + борода", 2300, 90], ["shave", "Королевское бритьё", 1200, 45], ["kids", "Детская стрижка", 1100, 45]],
      masters, hours: [600, 1260, 30, 30], days, busy, tz,
    };
  }

  async function fetchSlots() {
    const resp = await fetch(`${API}/slots`, { cache: "no-store" });
    const body = await resp.json();
    if (!body.ok) throw new Error(body.error);
    return { ...body.data, live: true };
  }

  async function load() {
    const raw = params.get("d");
    if (raw) {
      try { return decode(raw); } catch (e) { console.error("Bad payload", e); }
    }
    if (siteMode) {
      try { return await fetchSlots(); } catch (e) { console.warn("API недоступен, показываю демо", e); }
    }
    return demoData();
  }

  // ---------- время ----------
  function shopNow(tz) {
    const t = new Date(Date.now() + tz * 60000);
    const date = t.toISOString().slice(0, 10);
    return { date, minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
  }
  function addDays(iso, n) {
    const t = new Date(iso + "T00:00:00Z");
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  }
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const dayParts = (iso) => { const t = new Date(iso + "T00:00:00Z"); return { d: t.getUTCDate(), wd: WD[t.getUTCDay()], m: MONTHS[t.getUTCMonth()] }; };
  function dayLabel(iso, today) {
    const p = dayParts(iso);
    const base = `${p.d} ${p.m}, ${p.wd}`;
    if (iso === today) return `сегодня, ${base}`;
    if (iso === addDays(today, 1)) return `завтра, ${base}`;
    return base;
  }

  // Та же логика, что bot/slots.py: окна по сетке, без пересечений с занятым, не раньше lead.
  function freeStarts(masterId, day, duration) {
    const [open, close, step, lead] = D.hours;
    const busy = (D.busy[masterId] || {})[day] || [];
    const now = shopNow(D.tz);
    const earliest = day === now.date ? now.minute + lead : -1;
    const out = [];
    for (let s = open; s + duration <= close; s += step) {
      if (s < earliest) continue;
      if (busy.some(([b0, b1]) => s < b1 && b0 < s + duration)) continue;
      out.push(s);
    }
    return out;
  }

  // ---------- состояние ----------
  let D = null;
  const service = (id) => D.services.find((s) => s[0] === id);
  const master = (id) => D.masters.find((m) => m[0] === id);
  const mastersFor = (sid) => D.masters.filter((m) => !m[3] || m[3].includes(sid));
  const state = { step: 1, service: null, master: null, anyMaster: false, day: null, time: null, name: "", phone: "",
                  sending: false, error: "", result: null };
  const live = () => Boolean(D && D.live); // запись по-настоящему уходит в бота через API

  function startsFor(day) {
    const dur = service(state.service)[3];
    if (!state.anyMaster) return freeStarts(state.master, day, dur);
    const all = new Set();
    mastersFor(state.service).forEach((m) => freeStarts(m[0], day, dur).forEach((s) => all.add(s)));
    return [...all].sort((a, b) => a - b);
  }
  function resolveMaster() { // «любой мастер»: первый, у кого это время свободно
    if (!state.anyMaster) return state.master;
    const dur = service(state.service)[3];
    const m = mastersFor(state.service).find((x) => freeStarts(x[0], state.day, dur).includes(state.time));
    return m ? m[0] : null;
  }

  // ---------- отрисовка ----------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const screen = $("screen");

  function render() {
    $("shop").textContent = `Барбершоп «${D.shop}»` + (D.demo ? " · демо" : live() ? " · онлайн-запись" : "");
    $("step").textContent = state.step <= 4 ? `Шаг ${state.step} из 4` : "Готово";
    $("progress").style.width = `${Math.min(state.step, 4) * 25}%`;
    [null, renderServices, renderMasters, renderTime, renderConfirm, renderDone][state.step]();
    syncButtons();
    window.scrollTo(0, 0);
  }

  function renderServices() {
    screen.innerHTML = `<h2>Выберите услугу</h2><div class="list">${D.services.map(([id, title, price, min]) =>
      `<button class="row${state.service === id ? " is-on" : ""}" data-id="${esc(id)}">
        <span class="row__main"><span class="row__title">${esc(title)}</span><span class="row__sub">${min} мин</span></span>
        <span class="row__price">${price} ₽</span></button>`).join("")}</div>`;
    screen.querySelectorAll(".row").forEach((b) => b.onclick = () => {
      if (state.service !== b.dataset.id) Object.assign(state, { master: null, anyMaster: false, day: null, time: null });
      state.service = b.dataset.id; go(2);
    });
  }

  function renderMasters() {
    const list = mastersFor(state.service);
    const rows = [`<button class="row${state.anyMaster ? " is-on" : ""}" data-id="*">
        <span class="ava">★</span><span class="row__main"><span class="row__title">Любой мастер</span>
        <span class="row__sub">Покажем всё свободное время</span></span></button>`]
      .concat(list.map(([id, name, role]) => `<button class="row${state.master === id && !state.anyMaster ? " is-on" : ""}" data-id="${esc(id)}">
        <span class="ava">${esc(name[0])}</span><span class="row__main"><span class="row__title">${esc(name)}</span>
        <span class="row__sub">${esc(role)}</span></span></button>`));
    screen.innerHTML = `<h2>К кому записаться?</h2><div class="list">${rows.join("")}</div>`;
    screen.querySelectorAll(".row").forEach((b) => b.onclick = () => {
      state.anyMaster = b.dataset.id === "*";
      state.master = state.anyMaster ? null : b.dataset.id;
      state.day = null; state.time = null; go(3);
    });
  }

  function renderTime() {
    const now = shopNow(D.tz);
    if (!state.day) state.day = D.days.find((d) => startsFor(d).length) || D.days[0];
    const days = D.days.map((d) => {
      const p = dayParts(d), free = startsFor(d).length > 0;
      return `<button class="day${d === state.day ? " is-on" : ""}" data-day="${d}" ${free ? "" : "disabled"}>
        <small>${d === now.date ? "сег" : p.wd}</small><b>${p.d}</b></button>`;
    }).join("");
    const starts = startsFor(state.day);
    const times = starts.length
      ? `<div class="times">${starts.map((s) => `<button class="time${state.time === s ? " is-on" : ""}" data-t="${s}">${hhmm(s)}</button>`).join("")}</div>`
      : `<p class="empty">На этот день свободного времени нет</p>`;
    screen.innerHTML = `<h2>Когда удобно?</h2><div class="days">${days}</div>
      <p class="row__sub" style="margin:0 0 10px 4px">${esc(dayLabel(state.day, now.date))}</p>${times}`;
    const on = screen.querySelector(".day.is-on");
    if (on) on.scrollIntoView({ inline: "center", block: "nearest" });
    screen.querySelectorAll(".day").forEach((b) => b.onclick = () => { state.day = b.dataset.day; state.time = null; render(); });
    screen.querySelectorAll(".time").forEach((b) => b.onclick = () => { state.time = Number(b.dataset.t); go(4); });
  }

  function renderConfirm() {
    const [, title, price, min] = service(state.service);
    const m = master(resolveMaster() || state.master);
    screen.innerHTML = `<h2>Проверьте запись</h2>
      <div class="card"><dl>
        <dt>Услуга</dt><dd>${esc(title)}</dd>
        <dt>Мастер</dt><dd>${esc(m ? m[1] : "—")}</dd>
        <dt>Когда</dt><dd>${esc(dayLabel(state.day, shopNow(D.tz).date))}, ${hhmm(state.time)}</dd>
        <dt>Длительность</dt><dd>${min} мин</dd>
        <dt>Стоимость</dt><dd>${price} ₽</dd>
      </dl></div>
      <label for="name">Как к вам обращаться</label>
      <input id="name" autocomplete="given-name" maxlength="64" value="${esc(state.name)}" placeholder="Имя">
      <label for="phone">${live() ? "Телефон" : "Телефон, если удобно созвониться"}</label>
      <input id="phone" type="tel" autocomplete="tel" maxlength="20" value="${esc(state.phone)}" placeholder="+375 29 000-00-00">
      <p class="note">${live() ? "Позвоним, только если что-то изменится." : "Необязательно. Напоминание всё равно придёт в Telegram."}</p>
      <input id="website" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
      ${state.error ? `<p class="err" role="alert">${esc(state.error)}</p>` : ""}`;
    $("name").oninput = (e) => { state.name = e.target.value; syncButtons(); };
    $("phone").oninput = (e) => { state.phone = e.target.value; syncButtons(); };
  }

  function renderDone() {
    const r = state.result;
    const [, title] = service(state.service);
    const what = r ? `${esc(r.service)}, ${esc(r.when)}. Мастер: ${esc(r.master)}.`
                   : `${esc(title)}, ${esc(dayLabel(state.day, shopNow(D.tz).date))} в ${hhmm(state.time)}.`;
    const extra = r
      ? `<p>Запись #${r.id} уже у мастера. Хотите напоминание за день и за 2 часа?</p>
         <a class="cta cta--tg" href="${esc(r.telegram)}" target="_blank" rel="noopener">🔔 Напоминать в Telegram</a>`
      : `<p>Это демо. В Telegram запись придёт в бота, а мастеру — уведомление.</p>`;
    screen.innerHTML = `<div class="done"><div class="done__icon">✅</div><h2>Вы записаны!</h2>
      <p>${what}</p>${extra}
      <button class="cta cta--ghost" id="again" type="button">${r ? "Записаться ещё" : "Пройти ещё раз"}</button></div>`;
    $("again").onclick = async () => {
      Object.assign(state, { service: null, master: null, anyMaster: false, day: null, time: null, result: null, error: "" });
      if (live()) await refresh();
      go(1);
    };
  }

  // ---------- кнопки ----------
  function ctaText() {
    if (state.step !== 4) return null;
    return state.sending ? "Записываю…" : `Записаться · ${service(state.service)[2]} ₽`;
  }
  function canSubmit() {
    if (state.sending || !state.name.trim()) return false;
    return !live() || PHONE_RE.test(state.phone.trim());
  }
  function syncButtons() {
    const text = ctaText(), ok = canSubmit();
    if (inTelegram) {
      state.step > 1 && state.step < 5 ? tg.BackButton.show() : tg.BackButton.hide();
      if (text) { tg.MainButton.setText(text); tg.MainButton.show(); ok ? tg.MainButton.enable() : tg.MainButton.disable(); }
      else tg.MainButton.hide();
      return;
    }
    $("back").hidden = !(state.step > 1 && state.step < 5);
    $("foot").hidden = !text;
    if (text) { $("cta").textContent = text; $("cta").disabled = !ok; }
  }

  async function refresh() {
    try { D = await fetchSlots(); } catch (e) { console.warn("Не удалось обновить расписание", e); }
  }

  async function submit() {
    if (!canSubmit()) return;
    const masterId = resolveMaster();
    if (!masterId) { alert("Это время только что заняли, выберите другое"); go(3); return; }
    const data = { s: state.service, m: masterId, d: state.day, t: hhmm(state.time), n: state.name.trim(), p: state.phone.trim() };
    if (inTelegram && !D.demo) { tg.sendData(JSON.stringify(data)); return; } // Telegram закроет окно и передаст данные боту
    if (!live()) { go(5); return; }

    state.sending = true; state.error = ""; syncButtons();
    try {
      const resp = await fetch(`${API}/book`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, w: ($("website") || {}).value || "" }),
      });
      const body = await resp.json();
      if (body.ok) { state.result = body.data; go(5); return; }
      state.error = body.error || "Не получилось записаться. Попробуйте ещё раз.";
      if (resp.status === 409) { await refresh(); state.time = null; alert(state.error); state.error = ""; go(3); return; }
    } catch (e) {
      state.error = "Нет связи с барбершопом. Проверьте интернет и попробуйте ещё раз.";
    } finally {
      state.sending = false;
    }
    render();
  }

  function go(step) { state.step = step; render(); }
  function back() { if (state.step > 1 && state.step < 5) go(state.step - 1); }

  $("back").onclick = back;
  $("cta").onclick = submit;
  if (inTelegram) {
    tg.ready(); tg.expand();
    tg.BackButton.onClick(back);
    tg.MainButton.onClick(submit);
  }
  load().then((data) => { D = data; state.name = D.user || ""; render(); });
})();
