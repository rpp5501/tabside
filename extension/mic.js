const grantBtn = document.getElementById("grant-btn");
const statusEl = document.getElementById("status");

async function requestMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = "Microphone capture is not available in this browser.";
    return;
  }
  grantBtn.hidden = true;
  statusEl.textContent = "Requesting microphone permission…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    statusEl.textContent = "Microphone access granted. You can return to the AI Side Panel.";
    chrome.runtime?.sendMessage?.({ type: "mic_permission", granted: true }).catch?.(() => {});
    window.close();
  } catch (err) {
    grantBtn.hidden = false;
    statusEl.textContent = `Microphone permission was not granted: ${err?.message || err}`;
    chrome.runtime?.sendMessage?.({ type: "mic_permission", granted: false, error: err?.message || String(err) }).catch?.(() => {});
  }
}

grantBtn.addEventListener("click", requestMic);
void requestMic();
