let stream = null;
const startBtn = document.getElementById("start-btn");
const stopBtn = document.getElementById("stop-btn");
const statusEl = document.getElementById("status");
const video = document.getElementById("preview");

async function start() {
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    video.srcObject = stream;
    video.hidden = false;
    await video.play().catch(() => {});
    startBtn.hidden = true;
    stopBtn.hidden = false;
    statusEl.textContent = "Screen sharing active. You can switch back to the AI Side Panel.";
    chrome.runtime?.sendMessage?.({ type: "screen_share_status", active: true }).catch?.(() => {});

    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener("ended", () => stop());
    }
  } catch (err) {
    statusEl.textContent = `Sharing cancelled or failed: ${err.message || err}`;
    chrome.runtime?.sendMessage?.({ type: "screen_share_status", active: false, error: err.message || String(err) }).catch?.(() => {});
  }
}

function stop() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  video.srcObject = null;
  video.hidden = true;
  startBtn.hidden = false;
  stopBtn.hidden = true;
  statusEl.textContent = "Screen sharing stopped.";
  chrome.runtime?.sendMessage?.({ type: "screen_share_status", active: false }).catch?.(() => {});
}

startBtn.addEventListener("click", start);
stopBtn.addEventListener("click", stop);

// Attempt immediate prompt on open
start();

if (globalThis.chrome?.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "capture_frame") {
      if (!stream || video.videoWidth === 0) {
        sendResponse({ ok: false, error: "No video frame available" });
        return;
      }
      const longest = Math.max(video.videoWidth, video.videoHeight);
      const scale = longest > 1280 ? 1280 / longest : 1;
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
      const comma = dataUrl.indexOf(",");
      const data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      sendResponse({ ok: true, data });
      return true;
    }
    if (msg.type === "stop_share") {
      stop();
      sendResponse({ ok: true });
    }
  });
}

window.addEventListener("unload", stop);
