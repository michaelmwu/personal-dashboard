const consentKey = "moo-dashboard-diagnostics-v1";

function hasConsent() {
  try {
    return navigator.globalPrivacyControl !== true && localStorage.getItem(consentKey) === "allow";
  } catch {
    return false;
  }
}

async function setUpDiagnostics() {
  if (navigator.globalPrivacyControl === true) return;
  const response = await fetch("/config.json", { referrerPolicy: "no-referrer" });
  if (!response.ok || (await response.json()).browserDiagnostics !== true) return;

  const panel = document.createElement("details");
  panel.className = "diagnostics-settings";
  panel.innerHTML = `
    <summary>Diagnostics</summary>
    <p id="diagnostics-description">Share the category of unexpected browser errors with Moo Sentry. This setting applies to this browser and can be turned off at any time.</p>
    <label><input type="checkbox" aria-describedby="diagnostics-description"> Share browser error reports</label>
  `;
  const checkbox = panel.querySelector("input");
  let controller;

  function capture(category) {
    if (!hasConsent() || !controller || controller.signal.aborted) return;
    void fetch("/diagnostics/error", {
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "X-Dashboard-Diagnostic": category },
      signal: controller.signal
    }).catch(() => {});
  }

  const onError = (event) => {
    if (event instanceof ErrorEvent) capture("browserError");
  };
  const onRejection = () => capture("browserRejection");

  function syncConsent() {
    checkbox.checked = hasConsent();
    if (checkbox.checked) {
      controller ??= new AbortController();
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onRejection);
    } else {
      controller?.abort();
      controller = undefined;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    }
  }

  checkbox.addEventListener("change", () => {
    try {
      if (checkbox.checked) {
        localStorage.setItem(consentKey, "allow");
      } else {
        localStorage.removeItem(consentKey);
      }
    } catch {
      // Storage can be unavailable in privacy-restricted browsing contexts.
    }
    syncConsent();
  });
  window.addEventListener("storage", syncConsent);
  window.addEventListener("pageshow", syncConsent);
  syncConsent();
  document.body.append(panel);
}

void setUpDiagnostics().catch(() => {});
