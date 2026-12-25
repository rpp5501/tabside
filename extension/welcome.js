// First run: what the panel does with the user's data, their agreement, then the helper setup.
// Opens in a tab after the install (background.js), and in the side panel until they agree (panel.js).
const $ = (id) => document.getElementById(id);
const tab = await chrome.tabs.getCurrent(); // undefined in the side panel
const show = (id) => { for (const main of document.querySelectorAll("main")) main.hidden = main.id !== id; };

async function checkHelper() {
  const reply = await chrome.runtime.sendMessage({ type: "get_providers" }).catch(() => null);
  if (reply?.providers) return tab ? show("ready") : location.replace("panel.html");
  show("setup");
  $("setup-status").textContent = "Waiting for the helper…";
  setTimeout(checkHelper, 3000);
}

$("agree").onclick = () => { localStorage.setItem("dataConsent", new Date().toISOString()); $("agree").disabled = true; void checkHelper(); };
$("open").onclick = () => chrome.sidePanel.open({ windowId: tab.windowId });
$("settings").onclick = () => chrome.runtime.openOptionsPage();
if (localStorage.getItem("dataConsent")) void checkHelper(); // opened from the panel's Set up button
