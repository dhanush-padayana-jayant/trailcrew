(function () {
  const $ = (id) => document.getElementById(id), msg = $("msg");
  $("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!$("ok").checked) { msg.textContent = "Tick the box to confirm."; return; }
    msg.textContent = "Working…";
    try {
      const l = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: $("u").value, password: $("p").value }) });
      const ld = await l.json();
      if (!l.ok) { msg.textContent = ld.error || "Could not sign in."; return; }
      const d = await fetch("/api/account/delete", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + ld.token }, body: JSON.stringify({ password: $("p").value }) });
      const dd = await d.json();
      if (!d.ok) { msg.textContent = dd.error || "Could not delete."; return; }
      try { localStorage.removeItem("rc_token"); } catch { /* ignore */ }
      $("f").style.display = "none"; msg.textContent = "Your account and its data have been deleted.";
    } catch { msg.textContent = "Network problem. Try again."; }
  });
})();
