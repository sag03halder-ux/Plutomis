// Asks for the microphone once, from a normal extension page (an offscreen document cannot show a permission prompt).
const result = document.getElementById("result");
document.getElementById("allow").addEventListener("click", async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    stream.getTracks().forEach((t) => t.stop());
    await chrome.storage.local.set({ gp_mic_allowed: true });
    result.textContent = "Done. The microphone is allowed. You can close this tab and go back to your meeting.";
  } catch {
    await chrome.storage.local.set({ gp_mic_allowed: false });
    result.textContent = "The microphone was not allowed. You can still record the other people on the call.";
  }
});
