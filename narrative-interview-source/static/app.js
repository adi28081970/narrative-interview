"use strict";
const el = id => document.getElementById(id);
const titles = ["החצנה והדהוד", "נקודות אור", "מכתב נרטיבי"];
const parts = ["א׳", "ב׳", "ג׳"];
let state = {};
let stage = 1;
let busy = false;
let hint = "";
let codes = "";
let inviteGroup = null;
let invites = [];
let draft = null;

function status(text = "") {
  el("status").textContent = text;
  el("status").hidden = !text;
}
async function api(path, data) {
  const options = data === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)
  };
  const response = await fetch("/api/" + path, options);
  const body = await response.json();
  if (!response.ok) throw Error(body.error);
  return body;
}
async function refresh() {
  state = await api("state");
  if (!state.role) { stage = 1; hint = ""; draft = null; codes = ""; inviteGroup = null; invites = []; }
  render();
}
async function run(work) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("main button, #logout").forEach(button => button.disabled = true);
  status();
  try {
    await work();
  } catch (error) {
    try { await refresh(); } catch { /* Keep the current screen when offline. */ }
    status(error.message);
  } finally {
    busy = false;
    document.querySelectorAll("main button, #logout").forEach(button => button.disabled = false);
  }
}
function button(text, click, className = "quiet") {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = text;
  node.addEventListener("click", click);
  return node;
}
function item(tag, text, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function download(name, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff", text], {type: "text/plain;charset=utf-8"}));
  link.download = name + ".txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function render() {
  el("mode").textContent = state.live
    ? "תרגול עם מודל שפה. השתמשו במידע בדיוני בלבד."
    : "מצב הדגמה מקומי · אתם כותבים את הפניות לנועה. תשובותיה מוכנות מראש ואינן משתנות לפי הניסוח.";
  el("login").hidden = !!state.role;
  el("logout").hidden = !state.role;
  el("teacher").hidden = state.role !== "teacher";
  el("student").hidden = state.role !== "student";
  if (state.role === "teacher") renderTeacher();
  if (state.role === "student") renderStudent();
}
function admin(mode, values, emails = []) {
  return run(async () => {
    const result = await api("admin", {mode, ...values});
    if (mode === "delete_group" && values.group === inviteGroup) {
      codes = "";
      invites = [];
      inviteGroup = null;
    }
    if (result.codes) {
      inviteGroup = result.group;
      invites = result.codes.map((entry, index) => ({...entry, email: emails[index]}));
      codes = invites.map(({ordinal, code, name}) => [ordinal + ".", name, code].filter(Boolean).join(" ")).join("\n");
    }
    await refresh();
    if (result.codes) el("codesPanel").scrollIntoView({block: "nearest"});
    status(result.codes ? "הקוד או הקודים מוכנים לשליחה." :
      mode === "delete_group" ? "הקבוצה נמחקה." : "הגדרות הקבוצה נשמרו.");
  });
}
function formValues(form) {
  const fields = new FormData(form);
  return {name: fields.get("name"), count: Number(fields.get("count")), quota: Number(fields.get("quota")), budget: Number(fields.get("budget"))};
}
function field(label, name, initial, limits) {
  const wrapper = item("label", label);
  const input = document.createElement("input");
  input.name = name;
  input.value = initial;
  input.required = true;
  if (limits) {
    input.type = "number";
    [input.min, input.max] = limits;
  } else input.maxLength = 80;
  wrapper.append(input);
  return wrapper;
}
function shekels(micro) {
  return new Intl.NumberFormat("he-IL", {
    style: "currency", currency: "ILS", minimumFractionDigits: 2, maximumFractionDigits: 3
  }).format(micro / 1e6);
}
function inviteLink(group) {
  const link = document.createElement("a");
  link.href = new URL("/?group=" + group, window.location.origin).href;
  link.textContent = "קישור כניסה לסטודנטים";
  return link;
}
function renderTeacher() {
  el("codesPanel").hidden = !codes;
  el("codes").textContent = codes;
  el("mailDrafts").replaceChildren(...invites.map(invite => {
    const link = document.createElement("a");
    const body = "שלום " + invite.name + ",\n\nקישור לתרגול ראיון נרטיבי: " +
      inviteLink(inviteGroup).href + "\nקוד הכניסה האישי שלך: " + invite.code;
    link.href = "mailto:" + encodeURIComponent(invite.email || "") + "?subject=" +
      encodeURIComponent("הזמנה לתרגול ראיון נרטיבי") + "&body=" + encodeURIComponent(body);
    link.textContent = invite.name ? "פתיחת טיוטת מייל עבור " + invite.name : "פתיחת טיוטת מייל למשתתף " + invite.ordinal;
    return link;
  }));
  el("invite").replaceChildren(...(inviteGroup ? [inviteLink(inviteGroup)] : []));
  el("groups").replaceChildren(...state.groups.map(group => {
    const panel = item("section", "", "panel group");
    panel.append(item("h2", group.name), item("p",
      group.students + " קודים מתוך " + group.capacity + " מקומות · " + group.calls + " בקשות מודל", "muted"));
    panel.append(item("p", group.archived ? "בארכיון" : group.enabled ? "פתוחה לתרגול" : "סגורה לתרגול", "muted"), inviteLink(group.id));
    const progress = group.completed.map((total, index) => "חלק " + parts[index] + " " + total);
    progress.push("משוב מכתב " + group.letters_completed);
    panel.append(item("p", "מספר משתתפים שהשלימו · " + progress.join(" · "), "muted"));
    const roster = document.createElement("section");
    roster.append(item("h3", "משתתפים, קודי כניסה והתקדמות"));
    roster.append(item("p", "בחלקים א׳ וב׳ נמדד זמן השיחה. בחלק ג׳ נמדד הזמן מפתיחת המכתב עד קבלת המשוב הראשון.", "muted"));
    const table = document.createElement("table");
    const head = table.createTHead().insertRow();
    for (const label of ["משתתף", "קוד כניסה", ...parts, "מכתב", "משובים"]) head.append(item("th", label));
    const body = table.createTBody();
    const descriptions = {complete: "הושלם", started: "בתהליך", new: "טרם התחיל"};
    for (const entry of group.roster) {
      const row = body.insertRow();
      const nameCell = item("th", entry.name || "משתתף " + entry.ordinal);
      const codeCell = item("td", "");
      const updateParticipant = (name, replace_code = false) =>
        admin("participant", {group: group.id, ordinal: entry.ordinal, name, replace_code});
      if (!group.archived) nameCell.append(button("עריכת שם", () => {
        const name = prompt("שם המשתתף", entry.name);
        if (name !== null) updateParticipant(name);
      }));
      if (entry.code) {
        const code = item("code", entry.code);
        code.dir = "ltr";
        codeCell.append(code);
      } else {
        codeCell.append(item("span", "קוד קודם", "muted"));
      }
      if (!group.archived) {
        const replace = document.createElement("details");
        replace.append(item("summary", "החלפת קוד"),
          item("p", "הקוד הקודם יבוטל והתרגול של המשתתף יישמר.", "muted"),
          button("הפקת קוד חדש", () => updateParticipant(entry.name, true)));
        codeCell.append(replace);
      }
      row.append(nameCell, codeCell);
      entry.stages.forEach((stage, index) => {
        const seconds = entry.seconds[index];
        const time = seconds === null ? "" : " · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
        row.append(item("td", descriptions[stage] + time));
      });
      row.append(item("td", entry.letter ? "הושלם" : "טרם הושלם"));
      const feedback = entry.shared_feedback;
      const shared = item("td", "פרטי");
      if (feedback) {
        const reports = [
          ...feedback.stages.map((text, index) => ({title: "משוב חלק " + parts[index], text})),
          ...feedback.letters.map((text, index) => ({title: "משוב מכתב · גרסה " + (index + 1), text}))
        ].filter(report => report.text);
        shared.textContent = reports.length ? "" : "אין משובים עדיין";
        if (reports.length) {
          const details = document.createElement("details");
          details.append(item("summary", "משובים משותפים"));
          for (const report of reports) {
            details.append(item("h4", report.title), item("div", report.text, "prose shared-feedback"));
          }
          details.append(button("הורדת משובים", () => download(
            "משובים-" + (entry.name || entry.ordinal),
            reports.map(report => report.title + "\n" + report.text).join("\n\n"))));
          shared.append(details);
        }
      }
      row.append(shared);
    }
    const scroll = item("div", "", "roster-scroll");
    scroll.append(table);
    roster.append(scroll, button("הורדת קודי הקבוצה", () => {
      const lines = group.roster.filter(entry => entry.code)
        .map(entry => [entry.ordinal, entry.name || "משתתף " + entry.ordinal, entry.code].join(" · "));
      download("קודי-הקבוצה", inviteLink(group.id).href + "\n\n" + lines.join("\n"));
    }));
    panel.append(roster);
    const spending = item("dl", "", "spending");
    const metrics = [
      ["עלות לפי שימוש שדווח", group.spent],
      ["שריון לבקשות פתוחות או ללא נתון שימוש", group.reserved - group.spent],
      ["יתרה זמינה מתוך " + shekels(group.budget), Math.max(0, group.budget - group.reserved)]
    ];
    for (const [label, amount] of metrics) {
      const metric = document.createElement("div");
      metric.append(item("dt", label), item("dd", shekels(amount)));
      spending.append(metric);
    }
    panel.append(spending, item("p",
      group.input_tokens + " טוקני קלט, מהם " + group.cached_tokens + " מהמטמון · " +
      group.output_tokens + " טוקני פלט", "muted"));
    const form = document.createElement("form");
    const fields = item("div", "", "fields");
    fields.append(field("שם הקבוצה", "name", group.name),
      field("מספר משתתפים", "capacity", group.capacity, [group.students, 300]));
    const limits = document.createElement("details");
    const limitFields = item("div", "", "fields");
    limits.append(item("summary", "תקציב ומכסות מתקדמים"), limitFields);
    limitFields.append(field("מכסת בקשות לאדם", "quota", group.quota, [1, 1000]),
      field("תקציב בש״ח", "budget", group.budget / 1e6, [0, 10000]),
      field("מקסימום פניות בכל שיחה חיה", "turn_cap", group.turn_cap, [150, 300]));
    limits.append(item("p",
      "כל פנייה שהסטודנט שולח לנועה נספרת פעם אחת. ברירת המחדל מאפשרת עד 150 שאלות או תגובות בחלק א׳ ועוד 150 בחלק ב׳. פתיחה, רמזים ומשובים נספרים במכסת בקשות המודל הכללית לפי השימוש.", "muted"));
    form.append(fields, limits, item("button", "שמירת הגדרות"));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const values = new FormData(form);
      admin("update", {...formValues(form), group: group.id,
        capacity: Number(values.get("capacity")), turn_cap: Number(values.get("turn_cap"))});
    });
    const issue = item("form", "", "checks");
    issue.append(field("מספר קודים נוספים", "count", 1, [1, 300]), item("button", "הפקת קודים"));
    issue.addEventListener("submit", event => {
      event.preventDefault();
      admin("issue", {group: group.id, count: formValues(issue).count});
    });
    const named = document.createElement("form");
    const namesLabel = item("label", "הפקת קודים מרשימת שמות");
    const names = document.createElement("textarea");
    names.rows = 4;
    names.required = true;
    names.placeholder = "שם בכל שורה, או שם וכתובת מייל מופרדים בפסיק";
    namesLabel.append(names);
    named.append(namesLabel, item("button", "הפקת קודים מהרשימה"));
    named.addEventListener("submit", event => {
      event.preventDefault();
      const entries = names.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const rows = entries.map(line => line.split(",").map(part => part.trim()));
      if (rows.some(row => row.length > 2 || !row[0] || (row[1] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row[1])))) {
        status("יש להזין שם בכל שורה, וכתובת מייל תקינה אם מוסיפים כתובת.");
        return;
      }
      admin("issue", {group: group.id, count: rows.length, names: rows.map(row => row[0])},
        rows.map(row => row[1]));
    });
    if (!group.archived) {
      panel.append(form);
      if (group.students < group.capacity) panel.append(issue, named);
    }
    const archive = button(group.archived ? "החזרה מהארכיון" : "העברה לארכיון", () => {
      if (group.archived || confirm("להעביר את הקבוצה לארכיון ולסגור אותה לתרגול?"))
        admin(group.archived ? "restore" : "archive", {group: group.id});
    });
    panel.append(archive);
    if (group.archived) {
      const deletion = document.createElement("details");
      const confirmForm = document.createElement("form");
      const label = item("label", "לאישור המחיקה הקלד את שם הקבוצה " + group.name);
      const input = document.createElement("input");
      input.required = true;
      label.append(input);
      const submit = item("button", "אישור מחיקה לצמיתות", "danger");
      confirmForm.append(label, submit);
      confirmForm.addEventListener("submit", event => {
        event.preventDefault();
        const confirmation = input.value.trim();
        if (confirmation !== group.name) {
          status("שם הקבוצה שהוקלד אינו תואם.");
          return;
        }
        admin("delete_group", {group: group.id, confirmation});
      });
      deletion.append(item("summary", "מחיקת קבוצה לצמיתות"),
        item("p", "המחיקה מסירה את הקבוצה, הקודים, התמלילים והמשובים.", "muted"), confirmForm);
      panel.append(deletion);
    } else if (!group.enabled || group.stages !== 7) {
      panel.append(button("פתיחת הקבוצה וכל החלקים לתרגול",
        () => admin("open", {group: group.id})));
    }
    return panel;
  }));
}
function current() { return state.record.stages[stage - 1]; }
function gate(index) {
  if (!state.enabled) return "הקבוצה סגורה לתרגול";
  if (!(state.stages & (1 << index))) return "ממתין לפתיחת המרצה";
  if (state.record.stages.slice(0, index).some(part => !part.feedback)) return "ממתין להשלמת השלב הקודם";
  return "";
}
function renderStudent() {
  el("shareFeedback").checked = !!state.record.share_feedback;
  const session = current();
  if (!el("question").value && session.pending) el("question").value = session.pending;
  const restriction = gate(stage - 1);
  const turns = Math.floor(session.messages.length / 2);
  const working = stage !== 3 && !restriction && !session.feedback && session.messages.length > 0;
  el("groupName").textContent = state.group;
  el("stages").replaceChildren(...titles.map((title, index) => {
    const entry = button("חלק " + parts[index] + " · " + title, () => {
      if (recognition) recognition.abort();
      stage = index + 1;
      hint = "";
      el("question").value = "";
      status();
      renderStudent();
    });
    if (stage === index + 1) entry.setAttribute("aria-current", "step");
    entry.append(item("span", (index === 2 ? state.record.letters.length : state.record.stages[index].feedback) ? "המשוב זמין" : gate(index) || "פתוח לתרגול"));
    return entry;
  }));
  el("stepLabel").textContent = "חלק " + parts[stage - 1];
  el("title").textContent = titles[stage - 1];
  const duration = el("sessionDuration");
  duration.hidden = !session.feedback || !session.started_at || !session.last_reply_at;
  if (!duration.hidden) {
    const seconds = Math.max(0, session.last_reply_at - session.started_at);
    const minutes = Math.floor(seconds / 60);
    duration.textContent = "משך השיחה מהפתיחה עד התשובה האחרונה של נועה · " +
      (minutes ? minutes + " דקות ו־" : "") + (seconds % 60) + " שניות";
  }
  el("stageState").textContent = stage === 3 && state.record.letters.length ? "מכתב הושלם" :
    stage !== 3 && session.feedback ? "שיחה הושלמה" : restriction ? "סגור" : "פתוח";
  el("gate").textContent = restriction || (stage !== 3 && !session.messages.length ? "פתחו את השיחה כדי לקרוא את דברי נועה." : "");
  el("start").hidden = !!restriction || (stage === 3 ? !!state.record.letter_started_at || !!state.record.letters.length : !!session.messages.length);
  el("start").textContent = stage === 3 ? "פתיחת עורך המכתב" : "פתיחת השיחה";
  el("protocol").replaceChildren(...state.protocols[stage - 1].map(text => item("li", text)));
  el("conversation").hidden = !session.messages.length;
  const chat = el("chat");
  chat.replaceChildren(...session.messages.map(({role, text}) => {
    const message = item("div", "", "message " + role);
    message.append(item("strong", role === "assistant" ? "נועה" : "מראיינ/ת"), document.createTextNode(text));
    return message;
  }));
  chat.scrollTop = chat.scrollHeight;
  el("questionForm").hidden = !working || turns >= state.turnLimits[stage - 1];
  el("hint").hidden = !working;
  el("finish").hidden = !working || !turns || (!state.live && turns < state.turnLimits[stage - 1]);
  el("hintBox").hidden = !hint || !working;
  el("hintText").textContent = hint;
  el("feedbackBox").hidden = !session.feedback;
  el("feedback").textContent = session.feedback;
  el("letterBox").hidden = stage !== 3 || !(state.record.letters.length || (!restriction && state.record.letter_started_at));
  el("letter").value = draft ?? state.record.draft;
  for (const id of ["saveDraft", "letterFeedback"]) el(id).hidden = !!restriction;
  el("versions").replaceChildren(...state.record.letters.map((version, i) => {
    const box = document.createElement("details");
    box.open = i === state.record.letters.length - 1;
    box.append(item("summary", "משוב על המכתב · גרסה " + (i + 1)),
      item("div", version.feedback, "prose"),
      button("הורדת משוב", () => download("משוב-מכתב-" + (i + 1), version.feedback)),
      button("הורדת גרסת המכתב", () => download("מכתב-גרסה-" + (i + 1), version.draft)));
    return box;
  }));
  el("privacyText").textContent = state.live
    ? "השיחות נשמרות במאגר המקומי. תוכן רלוונטי נשלח לספק המודל לקבלת תשובה. המרצה רואה נתוני שימוש מצטברים."
    : "התרגול נשמר במאגר המקומי. המרצה רואה נתוני שימוש מצטברים.";
}
function action(mode, text, after) {
  return run(async () => {
    const result = await api("action", {mode, stage, revision: state.revision, text});
    if (mode === "hint") hint = result.text;
    if (mode === "delete" || mode === "draft" || mode === "letter") draft = null;
    if (after) after();
    await refresh();
    if (mode === "draft") status("הטיוטה נשמרה.");
  });
}
el("loginForm").addEventListener("submit", event => {
  event.preventDefault();
  run(async () => {
    const group = new URLSearchParams(window.location.search).get("group");
    await api("login", {code: el("code").value, group: group ? Number(group) : null});
    el("code").value = "";
    await refresh();
  });
});
el("create").addEventListener("submit", event => {
  event.preventDefault();
  const fields = new FormData(event.currentTarget);
  const values = {name: fields.get("name"), count: Number(fields.get("count"))};
  const names = el("createNames").value.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  if (names.length) Object.assign(values, {count: names.length, names});
  admin("create", values);
});
el("logout").onclick = () => {
  if (draft !== null && !confirm("לצאת בלי לשמור את השינויים בטיוטה?")) return;
  if (recognition) recognition.abort();
  run(async () => { await api("logout", {}); el("question").value = ""; await refresh(); });
};
el("refreshCosts").onclick = () => run(refresh);
el("downloadCodes").onclick = () => download("קודי-כניסה-אישיים", inviteLink(inviteGroup).href + "\n\n" + codes);
el("start").onclick = () => action("start");
el("hint").onclick = () => action("hint");
el("finish").onclick = () => {
  if (confirm("לסיים את השיחה ולקבל משוב? לאחר הסיום אפשר לקרוא ולהוריד את התמליל.")) action("feedback");
};
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
if (Recognition) {
  const dictate = el("dictate");
  const notice = el("dictationStatus");
  dictate.hidden = false;
  dictate.onclick = () => {
    if (recognition) { recognition.stop(); return; }
    if (!confirm("הדפדפן עשוי לשלוח את הקול לשירות הזיהוי שלו. התמלול ייכנס לשדה העריכה ויישלח לנועה רק כשתלחצו על שליחה. להתחיל?")) return;
    const startedStage = stage;
    const action = new Recognition();
    recognition = action;
    action.lang = "he-IL";
    action.onresult = event => {
      if (state.role !== "student" || stage !== startedStage || el("questionForm").hidden) return;
      const field = el("question");
      const text = event.results[0][0].transcript.trim();
      field.value = [field.value.trimEnd(), text].filter(Boolean).join(" ").slice(0, field.maxLength);
    };
    action.onerror = () => { notice.textContent = "ההכתבה לא הצליחה. אפשר לכתוב בשדה או לנסות שוב."; };
    action.onend = () => {
      recognition = null;
      dictate.textContent = "הכתבה בעברית";
      if (notice.textContent === "מקשיב…") notice.textContent = "אפשר לערוך את הטקסט לפני השליחה.";
    };
    notice.hidden = false;
    try {
      action.start();
      dictate.textContent = "סיום הכתבה";
      notice.textContent = "מקשיב…";
    } catch {
      recognition = null;
      notice.textContent = "הדפדפן לא הצליח להפעיל הכתבה.";
    }
  };
}
el("questionForm").addEventListener("submit", event => {
  event.preventDefault();
  const text = el("question").value.trim();
  if (recognition) recognition.abort();
  if (text) action("chat", text, () => { el("question").value = ""; });
});
el("transcript").onclick = () => download("תמליל-חלק-" + parts[stage - 1], current().messages
  .map(m => (m.role === "user" ? "מראיינ/ת: " : "נועה: ") + m.text).join("\n\n"));
el("exportFeedback").onclick = () => download("משוב-חלק-" + parts[stage - 1], current().feedback);
el("letter").addEventListener("input", event => { draft = event.target.value; });
el("shareFeedback").onchange = event => action("share_feedback", event.target.checked);
el("saveDraft").onclick = () => action("draft", el("letter").value);
el("letterFeedback").onclick = () => action("letter", el("letter").value);
el("exportLetter").onclick = () => download("מכתב-נרטיבי", el("letter").value);
el("delete").onclick = () => {
  if (confirm("למחוק לצמיתות את התמלילים, המשובים והמכתב ולבטל את קוד הכניסה?"))
    action("delete", undefined, () => { el("question").value = ""; });
};
window.addEventListener("beforeunload", event => {
  if (draft !== null && draft !== state.record?.draft) event.preventDefault();
});
refresh().catch(() => status("לא ניתן להתחבר לשרת המקומי."));



