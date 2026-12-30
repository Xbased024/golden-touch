(() => {
  const cfg = window.GOLDEN_TOUCH;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // Fill in the phone number, city and review link from config.js
  const digits = cfg.phone.replace(/\D/g, "");
  $$("[data-phone]").forEach((el) => (el.textContent = cfg.phone));
  $$("[data-city]").forEach((el) => (el.textContent = cfg.city));
  $$("[data-call]").forEach((el) => (el.href = "tel:" + digits));
  $$("[data-text]").forEach((el) => (el.href = "sms:" + digits));
  if (cfg.googleReviewUrl) $("#review-link").href = cfg.googleReviewUrl;

  // The room: anything you touch turns gold, in both the desktop and phone drawings
  $$(".obj").forEach((obj) => {
    const turnGold = () => $$(`.obj[data-obj="${obj.dataset.obj}"]`).forEach((o) => o.classList.add("gold"));
    obj.addEventListener("pointerenter", turnGold);
    obj.addEventListener("click", turnGold);
  });

  // On phones, hide the bottom button while the request form is on screen
  new IntersectionObserver(([entry]) => $(".bar").classList.toggle("away", entry.isIntersecting), { rootMargin: "0px 0px -45% 0px" })
    .observe($("#request"));

  // Calendar
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const longDate = (d) => d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  // Booked days come from the Google Sheet. Without a requestUrl, the demo shows sample ones.
  let bookedDays = [];
  const isBooked = (d) => cfg.requestUrl
    ? bookedDays.includes(iso(d))
    : cfg.sampleBookedWeekdays.includes(d.getDay()) && d.getDate() % 7 !== 5;

  let monthOffset = 0;
  let picked = null;

  function drawCalendar() {
    const first = new Date(today.getFullYear(), today.getMonth() + monthOffset, 1);
    const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    $("#cal-title").textContent = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    $("#cal-prev").disabled = monthOffset === 0;
    $("#cal-next").disabled = monthOffset >= cfg.monthsAhead;

    const grid = $("#cal-grid");
    $$(".day, .blank", grid).forEach((el) => el.remove());
    for (let i = 0; i < first.getDay(); i++) {
      const blank = document.createElement("div");
      blank.className = "blank";
      grid.append(blank);
    }
    for (let n = 1; n <= count; n++) {
      const d = new Date(first.getFullYear(), first.getMonth(), n);
      const past = d <= today;
      const booked = !past && isBooked(d);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "day" + (past ? " past" : "") + (booked ? " booked" : "");
      btn.textContent = n;
      btn.disabled = past || booked;
      btn.setAttribute("aria-label", longDate(d) + (booked ? ", booked" : past ? ", not available" : ", open"));
      btn.setAttribute("aria-pressed", String(picked !== null && iso(picked) === iso(d)));
      btn.addEventListener("click", () => {
        picked = d;
        $$(".day", grid).forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        $("#picked").textContent = longDate(d);
        $("#day-error").hidden = true;
        $("#send-error").hidden = true;
        showForm();
      });
      grid.append(btn);
    }
  }
  $("#cal-prev").addEventListener("click", () => { monthOffset--; drawCalendar(); });
  $("#cal-next").addEventListener("click", () => { monthOffset++; drawCalendar(); });
  // Late in the month, open on the next one so there are plenty of days to pick
  drawCalendar();
  if ($$(".day:not(:disabled)").length < 5) { monthOffset = 1; drawCalendar(); }

  function dayTaken() {
    picked = null;
    $("#picked").textContent = "Pick another day on the calendar";
    $("#day-error").textContent = "That day was just booked. Pick another open day.";
    $("#day-error").hidden = false;
  }
  async function loadBookedDays() {
    if (!cfg.requestUrl) return;
    try {
      const answer = await (await fetch(cfg.requestUrl)).json();
      if (!answer.ok) return;
      bookedDays = answer.booked;
      if (picked && isBooked(picked)) dayTaken();
      drawCalendar();
    } catch {
      // The calendar still works. The Sheet checks the day again when a request is sent.
    }
  }
  loadBookedDays();

  // Form
  const form = $("#request-form");
  const done = $("#done");
  // Lets the Sheet update the same request if someone sends it, then changes it
  const requestKey = Date.now().toString(36) + "-" + Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join("");
  function showForm() { form.hidden = false; done.hidden = true; }

  $$('input[name="place"]').forEach((r) =>
    r.addEventListener("change", () => ($("#business-fields").hidden = form.place.value !== "Business")));

  function setError(input, message) {
    const slot = $("#" + input.id + "-error");
    slot.textContent = message;
    slot.hidden = !message;
    input.setAttribute("aria-invalid", String(Boolean(message)));
  }
  const checks = {
    business: (v) => (form.place.value === "Business" && !v ? "Enter the business name." : ""),
    name: (v) => (v ? "" : "Enter your name."),
    phone: (v) => {
      const n = v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
      return n.length === 10 ? "" : "Enter a 10-digit phone number.";
    },
    email: (v) => (/^[^\s@,;:<>()"\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v) ? "" : "Enter your email, like name@example.com."),
    address: (v) => (v ? "" : "Enter your address or ZIP code."),
  };
  Object.keys(checks).forEach((key) => {
    const input = form.elements[key];
    input.addEventListener("input", () => {
      if (input.getAttribute("aria-invalid") === "true") setError(input, checks[key](input.value.trim()));
    });
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    let firstBad = null;
    if (!picked) {
      $("#day-error").textContent = "Pick an open day first.";
      $("#day-error").hidden = false;
      firstBad = $(".day:not(:disabled)");
    }
    Object.keys(checks).forEach((key) => {
      const input = form.elements[key];
      const message = checks[key](input.value.trim());
      setError(input, message);
      if (message && !firstBad) firstBad = input;
    });
    if (firstBad) { firstBad.focus(); return; }
    if (form.website.value) return; // spam trap: people never see this field

    const data = Object.fromEntries(new FormData(form));
    delete data.website;
    data.day = iso(picked);
    data.key = requestKey;

    let emailed = false;
    const button = $("#send");
    const sendError = $("#send-error");
    sendError.hidden = true;
    if (cfg.requestUrl) {
      button.disabled = true;
      button.textContent = "Sending";
      try {
        const res = await fetch(cfg.requestUrl, { method: "POST", body: JSON.stringify(data) });
        const answer = await res.json();
        if (answer.error === "booked") {
          bookedDays.push(data.day);
          dayTaken();
          drawCalendar();
          $("#day-error").scrollIntoView({ block: "center" });
          return;
        }
        if (!answer.ok) throw new Error("not saved");
        emailed = Boolean(answer.emailed);
      } catch {
        sendError.hidden = false;
        return;
      } finally {
        button.disabled = false;
        button.textContent = "Request this day";
      }
    }
    $("#done-text").textContent = `You asked for ${longDate(picked)}. We'll ${data.reach === "Text" ? "text" : "call"} you to confirm the details.`;
    $("#done-email").textContent = `We sent a confirmation to ${data.email.trim()}. If you don't see it, check your spam folder.`;
    $("#done-email").hidden = !emailed;
    $("#done-demo").hidden = Boolean(cfg.requestUrl);
    form.hidden = true;
    done.hidden = false;
    done.focus();
  });
  $("#change").addEventListener("click", showForm);
})();
